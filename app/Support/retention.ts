import { INFRA_PLANS } from '../Billing/limits'
import { getStateDb, getTeamSubscription, listAllTeamIds } from './state-store'

const DAY_MS = 86_400_000
/** How long finished work and delivery records stay readable. */
const HISTORY_DAYS = 30

/**
 * Deletes what has expired or is older than it is kept for: metrics as long as
 * the team's plan promises, sessions and idempotency keys until they end,
 * delivery, job, heartbeat and tunnel records for 30 days. The audit log is
 * never touched, since each entry is chained to the one before it.
 */
export function pruneExpiredRecords(now: number = Date.now()): Record<string, number> {
  const db = getStateDb()
  const daysAgo = (days: number) => new Date(now - days * DAY_MS).toISOString()
  const removed: Record<string, number> = {}
  const remove = (table: string, where: string, ...values: string[]) => {
    removed[table] = (removed[table] ?? 0) + db.prepare(`DELETE FROM ${table} WHERE ${where}`).run(...values).changes
  }

  for (const teamId of listAllTeamIds()) {
    const plan = INFRA_PLANS[getTeamSubscription(teamId).plan as keyof typeof INFRA_PLANS] ?? INFRA_PLANS['self-host']
    remove('metric_samples', 'team_id = ? AND sampled_at < ?', teamId, daysAgo(plan.metricRetentionDays))
  }
  remove('app_sessions', 'expires_at < ?', daysAgo(0))
  remove('idempotency_keys', 'expires_at < ?', daysAgo(0))
  remove('webhook_deliveries', 'delivered_at < ?', daysAgo(HISTORY_DAYS))
  remove('cron_heartbeats', 'received_at < ?', daysAgo(HISTORY_DAYS))
  remove('tunnel_requests', 'received_at < ?', daysAgo(HISTORY_DAYS))
  // Work that has not finished stays, however old it is.
  remove('background_jobs', `finished_at < ? AND status IN ('completed', 'failed')`, daysAgo(HISTORY_DAYS))
  return removed
}
