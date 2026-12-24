import { randomUUID } from 'node:crypto'
import { Schedule } from '@stacksjs/scheduler'
import { emitInfraEvent } from './Listeners/InfraEventListener'
import { evaluatePolicyRunbooks } from './Services/AdvancedOpsService'
import { runDueBackups } from './Services/Compat/Forge/backups'
import { purgeExpiredPasskeyChallenges } from './Services/PasskeyService'
import { purgeExpiredPasswordResets } from './Services/PasswordResetService'
import { purgeExpiredSsoRecords } from './Services/SsoService'
import { getFleetSnapshot } from './Services/InfraInventoryService'
import { sendOwnStatusHeartbeat, shipOwnStructuredLog } from './Services/SelfTelemetryService'
import { enforceBudgetCircuitBreaker } from './Services/ServerlessAndAiService'
import { broadcastTeamWebhookEvent } from './Services/WebhookService'
import { newAlerts } from './Support/alert-state'
import { publishRealtimeEvent } from './Support/realtime-bus'
import { pruneExpiredRecords } from './Support/retention'
import { recordDailySpend } from './Support/spend-history'
import { appendMetricSamples, listAlertRules, listAllTeamIds, listCronJobs, purgeExpiredCliConnectSessions, reapExpiredDemoSandboxes, runSqliteMaintenanceCheckpoint } from './Support/state-store'

/**
 * InfraHQ scheduled background tasks.
 * Polls AWS, Google Cloud, and Hetzner APIs, persists time-series metrics,
 * evaluates alert rules, enforces FinOps hard spend caps (auto-hibernation),
 * and broadcasts critical drifts to configured encrypted webhooks.
 */
export async function runFleetPollCycle(teamId = 'team-default') {
  const snap = await getFleetSnapshot({ teamId })
  const now = new Date().toISOString()

  // Alerts, webhooks and the budget guardrail act on what is true now. An old
  // reading, a failed one or no fleet at all is not a reason to do anything.
  const observed = snap.source === 'live' || snap.source === 'baseline'
  const resources = observed ? snap.resources : []
  if (snap.source === 'live') {
    recordDailySpend(teamId, {
      aws: snap.byProvider.aws.grossMtdSpendCents,
      gcp: snap.byProvider.gcp.grossMtdSpendCents,
      hetzner: snap.byProvider.hetzner.grossMtdSpendCents,
    })
  }

  // 1. Persist time-series CPU/RAM samples
  // A resource without telemetry reads as 0%, which is an absence and not a value.
  const readings = resources.flatMap(r => [
    ...(r.cpuHistory.length ? [{ resource: r, metric: 'cpu_pct', value: r.cpuPct }] : []),
    ...(r.memPct > 0 ? [{ resource: r, metric: 'mem_pct', value: r.memPct }] : []),
  ])
  const samples = readings.map(({ resource, metric, value }) => (
    { id: `ms-${randomUUID()}`, teamId, resourceId: resource.id, metric, value, sampledAt: now }
  ))
  appendMetricSamples(samples)

  // 2. Evaluate alert rules
  const rules = listAlertRules(teamId).filter(r => r.enabled)
  const triggeredAlerts: Array<{ ruleId: string, resourceId: string, resourceName: string, metric: string, value: number }> = []
  for (const rule of rules) {
    for (const { resource: res, metric, value: val } of readings) {
      if (metric !== rule.metric || (rule.provider !== 'all' && rule.provider !== res.provider))
        continue
      const hit = rule.operator === 'gt'
        ? val > rule.threshold
        : rule.operator === 'gte'
          ? val >= rule.threshold
          : rule.operator === 'lt'
            ? val < rule.threshold
            : val <= rule.threshold
      if (hit) {
        triggeredAlerts.push({ ruleId: rule.id, resourceId: res.id, resourceName: res.name, metric: rule.metric, value: val })
      }
    }
  }

  // 3. Enforce FinOps budget guardrail / auto-hibernate circuit breaker
  const breaker = enforceBudgetCircuitBreaker(observed ? snap.totals.projectedSpendCents : 0, teamId)

  // 4. Purge expired CLI connect sessions, passkey challenges, reap expired demo sandboxes, run auto-healing runbooks, and check missed cron heartbeats
  const purgedCliSessions = purgeExpiredCliConnectSessions(now)
  const purgedPasskeyChallenges = purgeExpiredPasskeyChallenges()
  const reapedSandboxes = reapExpiredDemoSandboxes(now)
  const maxCpu = resources.reduce((m, r) => Math.max(m, r.cpuPct), 0)
  const maxMem = resources.reduce((m, r) => Math.max(m, r.memPct), 0)
  const runbookTriggers = evaluatePolicyRunbooks(teamId, { cpu_pct: maxCpu, mem_pct: maxMem })
  const staleCrons = listCronJobs(teamId).filter((c) => {
    if (!c.enabled || !c.lastRunAt)
      return false
    return Date.now() - Date.parse(c.lastRunAt) > 2 * 3_600_000
  })

  // Without a reading nothing is known to have started or ended.
  const keyOf = (alert: { ruleId: string, resourceId: string }) => `${alert.ruleId}:${alert.resourceId}`
  const started = observed ? newAlerts(teamId, 'threshold', triggeredAlerts.map(keyOf)) : new Set<string>()
  const startedAlerts = triggeredAlerts.filter(alert => started.has(keyOf(alert)))
  const budgetReached = observed && newAlerts(teamId, 'budget', breaker.triggered ? [now.slice(0, 7)] : []).size > 0

  if (startedAlerts.length > 0) {
    await broadcastTeamWebhookEvent(teamId, 'alert.critical', {
      summary: `${startedAlerts.length} threshold alert(s) triggered (top: ${startedAlerts[0]!.resourceName} ${startedAlerts[0]!.metric}=${startedAlerts[0]!.value}%)`,
      alerts: startedAlerts,
    })
  }
  if (budgetReached) {
    await emitInfraEvent('budget:threshold_crossed', teamId, { usagePct: breaker.usagePct, hibernated: breaker.hibernatedEnvironmentIds })
    await broadcastTeamWebhookEvent(teamId, 'budget.80pct', {
      summary: breaker.message,
      usagePct: breaker.usagePct,
      hibernatedEnvironmentIds: breaker.hibernatedEnvironmentIds,
    })
  }
  publishRealtimeEvent(`private-team.${teamId}.fleet`, 'fleet.updated', {
    resources: snap.resources.length,
    projectedSpendCents: snap.totals.projectedSpendCents,
    openAlerts: triggeredAlerts.length,
  })

  // 5. Self-dogfooding: emit 60s StatusHQ heartbeat & LogHQ poll cycle telemetry
  const selfHeartbeat = await sendOwnStatusHeartbeat()
  await shipOwnStructuredLog('info', 'fleet.poll.completed', {
    teamId,
    sampledCount: samples.length,
    triggeredAlerts: triggeredAlerts.length,
    staleCrons: staleCrons.length,
  })

  return {
    sampledCount: samples.length,
    triggeredAlerts,
    startedAlerts,
    budgetReached,
    breaker,
    purgedCliSessions,
    purgedPasskeyChallenges,
    reapedSandboxes,
    runbookTriggers,
    selfHeartbeat,
    staleCronIds: staleCrons.map(c => c.id),
    source: snap.source,
  }
}

/**
 * Multi-tenant fleet poll sweep (#940): iterates every active team with isolated error handling.
 */
export async function runAllTeamsFleetPollCycle(): Promise<{
  teamsPolled: number
  succeeded: string[]
  failed: Array<{ teamId: string, error: string }>
  maintenance: { ok: boolean, walCheckpointed: boolean, pageCount: number }
}> {
  const teamIds = listAllTeamIds()
  const succeeded: string[] = []
  const failed: Array<{ teamId: string, error: string }> = []
  for (const tid of teamIds) {
    try {
      await runFleetPollCycle(tid)
      succeeded.push(tid)
    }
    catch (err) {
      failed.push({ teamId: tid, error: err instanceof Error ? err.message : String(err) })
    }
  }
  const maintenance = runSqliteMaintenanceCheckpoint()
  return { teamsPolled: teamIds.length, succeeded, failed, maintenance }
}

export const scheduledJobs = [
  {
    name: 'infrahq:poll-fleet-inventory',
    schedule: '*/5 * * * *',
    description: 'Poll AWS, Google Cloud, and Hetzner resources across all teams, persist metrics, evaluate alerts, and enforce FinOps caps',
    handler: async () => {
      await runAllTeamsFleetPollCycle()
    },
  },
  {
    name: 'infrahq:database-backups',
    schedule: '* * * * *',
    description: 'Start the database backups that are due on connected servers',
    // Not waited for: a long backup must not hold up the ones of the next minute.
    handler: async () => {
      runDueBackups()
    },
  },
  {
    name: 'infrahq:posture-drift-audit',
    schedule: '0 * * * *',
    description: 'Run cross-cloud security posture and idle resource waste checks for every workspace',
    handler: async () => {
      for (const tid of listAllTeamIds()) {
        try {
          const snap = await getFleetSnapshot({ teamId: tid })
          if (snap.source !== 'live' && snap.source !== 'baseline')
            continue
          const holding = snap.posture.filter(p => p.severity === 'critical')
          const started = newAlerts(tid, 'posture', holding.map(p => p.id))
          const critical = holding.filter(p => started.has(p.id))
          if (critical.length > 0) {
            await broadcastTeamWebhookEvent(tid, 'alert.critical', {
              summary: `${critical.length} new critical posture finding(s) (e.g. ${critical[0]!.title})`,
              findings: critical.map(c => c.id),
            })
          }
        }
        catch {
          // Isolate per-team errors
        }
      }
    },
  },
  {
    name: 'infrahq:prune-records',
    schedule: '20 3 * * *',
    description: 'Delete expired sessions and metrics, deliveries and job records past their retention',
    handler: async () => {
      pruneExpiredRecords()
      purgeExpiredPasswordResets()
      purgeExpiredSsoRecords()
    },
  },
]

/** Called by `buddy schedule:run`, which runs what is registered here. */
export default function registerInfraSchedule(): void {
  for (const job of scheduledJobs)
    new Schedule(job.handler).cron(job.schedule).withName(job.name).withoutOverlapping(30)
}
