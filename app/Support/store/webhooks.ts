/** Webhook channels and what was delivered to them. */
import { getStateDb } from './connection'

export interface WebhookChannelRecord {
  id: string
  teamId: string
  channel: 'slack' | 'discord' | 'pagerduty' | 'webhook'
  label: string
  targetMasked: string
  urlEncrypted?: string
  signingSecretEncrypted?: string
  events: string[]
  lastTestedAt?: string
  lastStatus?: number
}

export interface WebhookDeliveryRecord {
  id: string
  teamId: string
  webhookId: string
  event: string
  statusCode: number
  ok: boolean
  latencyMs: number
  error?: string
  deliveredAt: string
}

export function listWebhooks(teamId = 'team-default'): WebhookChannelRecord[] {
  const rows = getStateDb().query('SELECT * FROM webhook_channels WHERE team_id = ? ORDER BY id DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    channel: r.channel,
    label: r.label,
    targetMasked: r.target_masked,
    urlEncrypted: r.url_encrypted || undefined,
    signingSecretEncrypted: r.signing_secret_encrypted || undefined,
    events: JSON.parse(r.events_json || '[]'),
    lastTestedAt: r.last_tested_at || undefined,
    lastStatus: r.last_status ?? undefined,
  }))
}

export function getWebhook(id: string, teamId = 'team-default'): WebhookChannelRecord | null {
  const r = getStateDb().query('SELECT * FROM webhook_channels WHERE id = ? AND team_id = ?').get(id, teamId) as any
  if (!r)
    return null
  return {
    id: r.id,
    teamId: r.team_id,
    channel: r.channel,
    label: r.label,
    targetMasked: r.target_masked,
    urlEncrypted: r.url_encrypted || undefined,
    signingSecretEncrypted: r.signing_secret_encrypted || undefined,
    events: JSON.parse(r.events_json || '[]'),
    lastTestedAt: r.last_tested_at || undefined,
    lastStatus: r.last_status ?? undefined,
  }
}

export function insertWebhook(wh: Omit<WebhookChannelRecord, 'teamId'> & { teamId?: string }): void {
  const teamId = wh.teamId || 'team-default'
  getStateDb().prepare('INSERT INTO webhook_channels (id, team_id, channel, label, target_masked, url_encrypted, signing_secret_encrypted, events_json, last_tested_at, last_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(wh.id, teamId, wh.channel, wh.label, wh.targetMasked, wh.urlEncrypted || null, wh.signingSecretEncrypted || null, JSON.stringify(wh.events), wh.lastTestedAt || null, wh.lastStatus ?? null)
}

export function markWebhookTested(id: string, iso: string, statusCode = 200, teamId = 'team-default'): boolean {
  const res = getStateDb().prepare('UPDATE webhook_channels SET last_tested_at = ?, last_status = ? WHERE id = ? AND team_id = ?').run(iso, statusCode, id, teamId)
  return res.changes > 0
}

export function recordWebhookDelivery(delivery: WebhookDeliveryRecord): void {
  getStateDb().prepare('INSERT INTO webhook_deliveries (id, team_id, webhook_id, event, status_code, ok, latency_ms, error, delivered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(delivery.id, delivery.teamId, delivery.webhookId, delivery.event, delivery.statusCode, delivery.ok ? 1 : 0, delivery.latencyMs, delivery.error || null, delivery.deliveredAt)
}

export function listWebhookDeliveries(teamId = 'team-default', limit = 25): WebhookDeliveryRecord[] {
  const rows = getStateDb().query('SELECT * FROM webhook_deliveries WHERE team_id = ? ORDER BY delivered_at DESC LIMIT ?').all(teamId, limit) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    webhookId: r.webhook_id,
    event: r.event,
    statusCode: r.status_code,
    ok: Boolean(r.ok),
    latencyMs: r.latency_ms,
    error: r.error || undefined,
    deliveredAt: r.delivered_at,
  }))
}
