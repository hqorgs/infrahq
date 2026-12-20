import type { WebhookChannelRecord, WebhookDeliveryRecord } from '../Support/state-store'
import type { AuthContext } from '../Support/team-permissions'
import {
  decryptString,
  encryptString,
  generateId,
  generateOpaqueToken,
  safeExternalFetch,
  signWebhookPayload,
  validateSafeExternalHttpsUrl,
} from '../Support/crypto'
import {
  getWebhook,
  insertWebhook,
  listWebhooks,
  markWebhookTested,
  recordAuditLog,
  recordWebhookDelivery,
} from '../Support/state-store'
import { signStandardWebhookV2 } from './EnterpriseAndEcosystemService'

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

/**
 * Exponential backoff delay for failed webhook deliveries (capped at 1 hour, #1003).
 */
export function computeWebhookBackoffMs(attempt: number): number {
  const safeAttempt = Math.max(1, Math.min(10, Math.floor(attempt)))
  return Math.min(3_600_000, 2000 * (2 ** (safeAttempt - 1)))
}

/**
 * Circuit-breaker check: pauses a webhook channel after 10 consecutive failures (#1003).
 */
export function evaluateWebhookCircuitBreaker(deliveries: Array<{ ok: boolean }>): {
  open: boolean
  consecutiveFailures: number
  recommendation: string
} {
  let consecutiveFailures = 0
  for (const d of deliveries) {
    if (d.ok)
      break
    consecutiveFailures++
  }
  const open = consecutiveFailures >= 10
  return {
    open,
    consecutiveFailures,
    recommendation: open
      ? `Circuit open after ${consecutiveFailures} consecutive delivery failures; inspect endpoint and click Replay.`
      : `Circuit closed (${consecutiveFailures} recent consecutive failures).`,
  }
}

export function createEncryptedWebhookChannel(
  input: {
    channel: WebhookChannelRecord['channel']
    label?: string
    url: string
    events?: string[]
  },
  ctx: AuthContext,
): { ok: true, data: Omit<WebhookChannelRecord, 'urlEncrypted' | 'signingSecretEncrypted'>, signingSecret: string } | { ok: false, error: string } {
  const urlCheck = validateSafeExternalHttpsUrl(input.url)
  if (!urlCheck.ok)
    return { ok: false, error: urlCheck.error }

  const signingSecret = generateOpaqueToken('whsec')
  const masked = `${urlCheck.url.origin}${urlCheck.url.pathname.slice(0, 14)}***`
  const record: WebhookChannelRecord = {
    id: generateId('wh'),
    teamId: ctx.teamId,
    channel: input.channel || 'webhook',
    label: (input.label || `#${input.channel || 'ops'}-alerts`).trim(),
    targetMasked: masked,
    urlEncrypted: encryptString(urlCheck.url.toString()),
    signingSecretEncrypted: encryptString(signingSecret),
    events: Array.isArray(input.events) && input.events.length ? input.events.map(String) : ['alert.critical', 'budget.80pct', 'deploy.failed'],
  }

  insertWebhook(record)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'webhook.created',
    targetType: 'webhook',
    targetId: record.id,
    metadata: { channel: record.channel, label: record.label, events: record.events },
  })

  return {
    ok: true,
    signingSecret,
    data: {
      id: record.id,
      teamId: record.teamId,
      channel: record.channel,
      label: record.label,
      targetMasked: record.targetMasked,
      events: record.events,
    },
  }
}

function formatChannelBody(channel: WebhookChannelRecord['channel'], event: string, payload: Record<string, unknown>): string {
  const summary = String(payload.summary || `InfraHQ event: ${event}`)
  if (channel === 'slack') {
    return JSON.stringify({
      text: `[InfraHQ] ${summary}`,
      blocks: [
        { type: 'section', text: { type: 'mrkdwn', text: `*InfraHQ · ${event}*\n${summary}` } },
      ],
    })
  }
  if (channel === 'discord') {
    return JSON.stringify({
      content: `**[InfraHQ · ${event}]** ${summary}`,
    })
  }
  if (channel === 'pagerduty') {
    return JSON.stringify({
      event_action: 'trigger',
      payload: {
        summary,
        severity: String(payload.severity || 'warning'),
        source: 'infrahq.org',
        custom_details: payload,
      },
    })
  }
  return JSON.stringify({
    service: 'infrahq',
    event,
    timestamp: new Date().toISOString(),
    data: payload,
  })
}

export async function deliverWebhookToChannel(
  wh: WebhookChannelRecord,
  event: string,
  payload: Record<string, unknown>,
  fetchImpl: FetchLike = fetch,
  options: { maxAttempts?: number } = {},
): Promise<WebhookDeliveryRecord> {
  const started = Date.now()
  const nowIso = new Date().toISOString()

  // Seeded demo channels without an encrypted URL record a simulated dry-run receipt
  if (!wh.urlEncrypted) {
    const dryRun: WebhookDeliveryRecord = {
      id: generateId('dlv'),
      teamId: wh.teamId,
      webhookId: wh.id,
      event,
      statusCode: 202,
      ok: true,
      latencyMs: 12,
      deliveredAt: nowIso,
    }
    recordWebhookDelivery(dryRun)
    markWebhookTested(wh.id, nowIso, 202, wh.teamId)
    return dryRun
  }

  let targetUrl: string
  let signingSecret = 'infrahq-default-signing'
  try {
    targetUrl = decryptString(wh.urlEncrypted)
    if (wh.signingSecretEncrypted)
      signingSecret = decryptString(wh.signingSecretEncrypted)
  }
  catch (err) {
    const failed: WebhookDeliveryRecord = {
      id: generateId('dlv'),
      teamId: wh.teamId,
      webhookId: wh.id,
      event,
      statusCode: 500,
      ok: false,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : 'Failed to decrypt webhook destination',
      deliveredAt: nowIso,
    }
    recordWebhookDelivery(failed)
    return failed
  }

  const check = validateSafeExternalHttpsUrl(targetUrl)
  if (!check.ok) {
    const blocked: WebhookDeliveryRecord = {
      id: generateId('dlv'),
      teamId: wh.teamId,
      webhookId: wh.id,
      event,
      statusCode: 400,
      ok: false,
      latencyMs: Date.now() - started,
      error: check.error,
      deliveredAt: nowIso,
    }
    recordWebhookDelivery(blocked)
    return blocked
  }

  const body = formatChannelBody(wh.channel, event, payload)
  const signature = signWebhookPayload(body, signingSecret)
  const stdHeaders = signStandardWebhookV2(body, signingSecret)
  const maxAttempts = Math.max(1, Math.min(3, options.maxAttempts ?? 2))
  let lastStatus = 502
  let lastError: string | undefined

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await safeExternalFetch(check.url.toString(), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'InfraHQ-Webhook/2.0 (+https://infrahq.org)',
          'x-infrahq-event': event,
          'x-infrahq-signature': signature,
          'x-infrahq-delivery': stdHeaders['webhook-id'],
          ...stdHeaders,
        },
        body,
      }, {
        fetchImpl,
        skipDnsInCustomFetch: fetchImpl !== fetch,
        timeoutMs: 8000,
      })

      lastStatus = res.status
      if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 429)) {
        const delivery: WebhookDeliveryRecord = {
          id: generateId('dlv'),
          teamId: wh.teamId,
          webhookId: wh.id,
          event,
          statusCode: res.status,
          ok: res.ok,
          latencyMs: Date.now() - started,
          error: res.ok ? undefined : `Endpoint responded with HTTP ${res.status}`,
          deliveredAt: nowIso,
        }
        recordWebhookDelivery(delivery)
        markWebhookTested(wh.id, nowIso, res.status, wh.teamId)
        return delivery
      }
      lastError = `Endpoint responded with HTTP ${res.status} (attempt ${attempt}/${maxAttempts})`
    }
    catch (err) {
      lastError = err instanceof Error ? err.message : 'Network error delivering webhook'
      if (lastError.includes('blocked') || lastError.includes('Private')) {
        lastStatus = 400
        break
      }
    }
  }

  const failed: WebhookDeliveryRecord = {
    id: generateId('dlv'),
    teamId: wh.teamId,
    webhookId: wh.id,
    event,
    statusCode: lastStatus,
    ok: false,
    latencyMs: Date.now() - started,
    error: lastError || 'Webhook delivery failed',
    deliveredAt: nowIso,
  }
  recordWebhookDelivery(failed)
  markWebhookTested(wh.id, nowIso, lastStatus, wh.teamId)
  return failed
}

export async function testWebhookChannel(
  webhookId: string,
  ctx: AuthContext,
  fetchImpl: FetchLike = fetch,
): Promise<{ ok: true, delivery: WebhookDeliveryRecord } | { ok: false, status: number, error: string }> {
  const wh = getWebhook(webhookId, ctx.teamId)
  if (!wh)
    return { ok: false, status: 404, error: 'Webhook channel not found' }

  const delivery = await deliverWebhookToChannel(wh, 'webhook.test', {
    summary: `InfraHQ connectivity test triggered by ${ctx.actorEmail} (${ctx.teamId})`,
    severity: 'info',
    teamId: ctx.teamId,
  }, fetchImpl)

  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'webhook.tested',
    targetType: 'webhook',
    targetId: wh.id,
    metadata: { ok: delivery.ok, statusCode: delivery.statusCode, latencyMs: delivery.latencyMs },
  })

  return { ok: true, delivery }
}

export async function dispatchTeamEventWebhooks(
  teamId: string,
  event: string,
  payload: Record<string, unknown>,
  fetchImpl: FetchLike = fetch,
): Promise<WebhookDeliveryRecord[]> {
  const channels = listWebhooks(teamId).filter(ch => ch.events.includes('*') || ch.events.includes(event))
  const results: WebhookDeliveryRecord[] = []
  for (const ch of channels) {
    results.push(await deliverWebhookToChannel(ch, event, payload, fetchImpl))
  }
  return results
}

export const broadcastTeamWebhookEvent = dispatchTeamEventWebhooks
