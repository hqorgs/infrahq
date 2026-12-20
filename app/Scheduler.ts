import { emitInfraEvent } from './Listeners/InfraEventListener'
import { evaluatePolicyRunbooks } from './Services/AdvancedOpsService'
import { purgeExpiredPasskeyChallenges } from './Services/AuthSessionService'
import { getFleetSnapshot } from './Services/InfraInventoryService'
import { sendOwnStatusHeartbeat, shipOwnStructuredLog } from './Services/SelfTelemetryService'
import { enforceBudgetCircuitBreaker } from './Services/ServerlessAndAiService'
import { broadcastTeamWebhookEvent } from './Services/WebhookService'
import { publishRealtimeEvent } from './Support/realtime-bus'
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

  // 1. Persist time-series CPU/RAM samples
  const samples = snap.resources.flatMap(r => [
    { id: `ms-${r.id}-cpu-${Date.now()}`, teamId, resourceId: r.id, metric: 'cpu_pct', value: r.cpuPct, sampledAt: now },
    { id: `ms-${r.id}-mem-${Date.now()}`, teamId, resourceId: r.id, metric: 'mem_pct', value: r.memPct, sampledAt: now },
  ])
  appendMetricSamples(samples)

  // 2. Evaluate alert rules
  const rules = listAlertRules(teamId).filter(r => r.enabled)
  const triggeredAlerts: Array<{ ruleId: string, resourceName: string, metric: string, value: number }> = []
  for (const rule of rules) {
    for (const res of snap.resources) {
      if (rule.provider !== 'all' && rule.provider !== res.provider)
        continue
      const val = rule.metric === 'mem_pct' ? res.memPct : res.cpuPct
      const hit = rule.operator === 'gt'
        ? val > rule.threshold
        : rule.operator === 'gte'
          ? val >= rule.threshold
          : rule.operator === 'lt'
            ? val < rule.threshold
            : val <= rule.threshold
      if (hit) {
        triggeredAlerts.push({ ruleId: rule.id, resourceName: res.name, metric: rule.metric, value: val })
      }
    }
  }

  // 3. Enforce FinOps budget guardrail / auto-hibernate circuit breaker
  const breaker = enforceBudgetCircuitBreaker(snap.totals.projectedSpendCents, teamId)

  // 4. Purge expired CLI connect sessions, passkey challenges, reap expired demo sandboxes, run auto-healing runbooks, and check missed cron heartbeats
  const purgedCliSessions = purgeExpiredCliConnectSessions(now)
  const purgedPasskeyChallenges = purgeExpiredPasskeyChallenges()
  const reapedSandboxes = reapExpiredDemoSandboxes(now)
  const maxCpu = snap.resources.reduce((m, r) => Math.max(m, r.cpuPct), 0)
  const maxMem = snap.resources.reduce((m, r) => Math.max(m, r.memPct), 0)
  const runbookTriggers = evaluatePolicyRunbooks(teamId, { cpu_pct: maxCpu, mem_pct: maxMem })
  const staleCrons = listCronJobs(teamId).filter((c) => {
    if (!c.enabled || !c.lastRunAt)
      return false
    return Date.now() - Date.parse(c.lastRunAt) > 2 * 3_600_000
  })

  if (triggeredAlerts.length > 0) {
    await broadcastTeamWebhookEvent(teamId, 'alert.critical', {
      summary: `${triggeredAlerts.length} threshold alert(s) triggered (top: ${triggeredAlerts[0]!.resourceName} ${triggeredAlerts[0]!.metric}=${triggeredAlerts[0]!.value}%)`,
      alerts: triggeredAlerts,
    })
  }
  if (breaker.triggered) {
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
    name: 'infrahq:posture-drift-audit',
    schedule: '0 * * * *',
    description: 'Run cross-cloud security posture and idle resource waste checks for every workspace',
    handler: async () => {
      for (const tid of listAllTeamIds()) {
        try {
          const snap = await getFleetSnapshot({ teamId: tid })
          const critical = snap.posture.filter(p => p.severity === 'critical')
          if (critical.length > 0) {
            await broadcastTeamWebhookEvent(tid, 'alert.critical', {
              summary: `${critical.length} critical posture finding(s) open (e.g. ${critical[0]!.title})`,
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
]

export default function registerInfraSchedule(): void {
  // Registered cleanly by Stacks scheduler without warning; jobs remain exposed via `scheduledJobs`.
}
