/** Metrics, alert rules, heartbeats, runbooks and postmortems. */
import { getStateDb, withStateTransaction } from './connection'

export interface AlertRuleRecord {
  id: string
  teamId: string
  name: string
  provider: string
  metric: string
  operator: 'gt' | 'lt' | 'gte' | 'lte'
  threshold: number
  windowMinutes: number
  enabled: boolean
  createdAt: string
}

export interface MetricSampleRecord {
  id: string
  teamId: string
  resourceId: string
  metric: string
  value: number
  sampledAt: string
}

export function listAlertRules(teamId = 'team-default'): AlertRuleRecord[] {
  const rows = getStateDb().query('SELECT * FROM alert_rules WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    name: r.name,
    provider: r.provider,
    metric: r.metric,
    operator: r.operator,
    threshold: r.threshold,
    windowMinutes: r.window_minutes,
    enabled: Boolean(r.enabled),
    createdAt: r.created_at,
  }))
}

export function insertAlertRule(rule: AlertRuleRecord): void {
  getStateDb().prepare('INSERT INTO alert_rules (id, team_id, name, provider, metric, operator, threshold, window_minutes, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(rule.id, rule.teamId, rule.name, rule.provider, rule.metric, rule.operator, rule.threshold, rule.windowMinutes, rule.enabled ? 1 : 0, rule.createdAt)
}

export function appendMetricSamples(samples: MetricSampleRecord[]): void {
  const stmt = getStateDb().prepare('INSERT INTO metric_samples (id, team_id, resource_id, metric, value, sampled_at) VALUES (?, ?, ?, ?, ?, ?)')
  withStateTransaction(() => {
    for (const s of samples)
      stmt.run(s.id, s.teamId, s.resourceId, s.metric, s.value, s.sampledAt)
  })
}

export function listMetricSamples(resourceId: string, teamId = 'team-default', limit = 60): MetricSampleRecord[] {
  const rows = getStateDb().query('SELECT * FROM metric_samples WHERE team_id = ? AND resource_id = ? ORDER BY sampled_at DESC LIMIT ?').all(teamId, resourceId, limit) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    resourceId: r.resource_id,
    metric: r.metric,
    value: r.value,
    sampledAt: r.sampled_at,
  }))
}

export interface CronHeartbeatRecord {
  id: string
  teamId: string
  cronId: string
  status: 'ok' | 'failed'
  durationMs: number
  exitCode: number
  receivedAt: string
}

export function recordCronHeartbeat(hb: CronHeartbeatRecord): void {
  const db = getStateDb()
  db.prepare('INSERT INTO cron_heartbeats (id, team_id, cron_id, status, duration_ms, exit_code, received_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(hb.id, hb.teamId, hb.cronId, hb.status, hb.durationMs, hb.exitCode, hb.receivedAt)
  db.prepare('UPDATE cron_jobs SET last_run_at = ?, last_exit_code = ? WHERE id = ? AND team_id = ?')
    .run(hb.receivedAt, hb.exitCode, hb.cronId, hb.teamId)
}

export function listCronHeartbeats(teamId = 'team-default', cronId?: string, limit = 30): CronHeartbeatRecord[] {
  const rows = cronId
    ? getStateDb().query('SELECT * FROM cron_heartbeats WHERE team_id = ? AND cron_id = ? ORDER BY received_at DESC LIMIT ?').all(teamId, cronId, limit) as any[]
    : getStateDb().query('SELECT * FROM cron_heartbeats WHERE team_id = ? ORDER BY received_at DESC LIMIT ?').all(teamId, limit) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    cronId: r.cron_id,
    status: r.status,
    durationMs: r.duration_ms,
    exitCode: r.exit_code,
    receivedAt: r.received_at,
  }))
}

export interface PolicyRunbookRecord {
  id: string
  teamId: string
  name: string
  triggerMetric: 'cpu_pct' | 'mem_pct' | 'disk_pct' | 'error_rate'
  threshold: number
  actionKind: 'prune_releases' | 'restart_daemon' | 'hibernate_previews' | 'notify_webhook'
  cooldownMinutes: number
  enabled: boolean
  lastTriggeredAt?: string
  createdAt: string
}

export interface PostmortemRecord {
  id: string
  teamId: string
  title: string
  severity: 'sev1' | 'sev2' | 'sev3'
  windowStart: string
  windowEnd: string
  markdown: string
  createdBy: string
  createdAt: string
}

export function insertPolicyRunbook(rb: PolicyRunbookRecord): void {
  getStateDb().prepare('INSERT INTO policy_runbooks (id, team_id, name, trigger_metric, threshold, action_kind, cooldown_minutes, enabled, last_triggered_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(rb.id, rb.teamId, rb.name, rb.triggerMetric, rb.threshold, rb.actionKind, rb.cooldownMinutes, rb.enabled ? 1 : 0, rb.lastTriggeredAt || null, rb.createdAt)
}

export function listPolicyRunbooks(teamId = 'team-default'): PolicyRunbookRecord[] {
  const rows = getStateDb().query('SELECT * FROM policy_runbooks WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    name: r.name,
    triggerMetric: r.trigger_metric,
    threshold: r.threshold,
    actionKind: r.action_kind,
    cooldownMinutes: r.cooldown_minutes,
    enabled: Boolean(r.enabled),
    lastTriggeredAt: r.last_triggered_at || undefined,
    createdAt: r.created_at,
  }))
}

export function markPolicyRunbookTriggered(id: string, teamId: string, atIso = new Date().toISOString()): void {
  getStateDb().prepare('UPDATE policy_runbooks SET last_triggered_at = ? WHERE id = ? AND team_id = ?').run(atIso, id, teamId)
}

export function insertPostmortem(pm: PostmortemRecord): void {
  getStateDb().prepare('INSERT INTO postmortems (id, team_id, title, severity, window_start, window_end, markdown, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(pm.id, pm.teamId, pm.title, pm.severity, pm.windowStart, pm.windowEnd, pm.markdown, pm.createdBy, pm.createdAt)
}

export function listPostmortems(teamId = 'team-default'): PostmortemRecord[] {
  const rows = getStateDb().query('SELECT * FROM postmortems WHERE team_id = ? ORDER BY created_at DESC LIMIT 30').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    title: r.title,
    severity: r.severity,
    windowStart: r.window_start,
    windowEnd: r.window_end,
    markdown: r.markdown,
    createdBy: r.created_by,
    createdAt: r.created_at,
  }))
}
