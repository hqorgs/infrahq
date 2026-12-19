/**
 * Real outbound HQ Suite Federation Client with per-service Circuit Breaker,
 * HMAC payload signing, SSRF checks, and inbound regression webhook handler
 * (BugHQ error spike -> InfraHQ instant canary rollback).
 */
import type { FetchLike } from '../Support/crypto'
import type { HqServiceSlug } from '../Support/state-store'
import {
  decryptString,
  safeExternalFetch,
  signWebhookPayload,
  verifyWebhookSignature,
} from '../Support/crypto'
import { listHqConnections, recordAuditLog } from '../Support/state-store'

interface CircuitState {
  failures: number
  openUntil: number
}

const circuits = new Map<string, CircuitState>()
const FAILURE_THRESHOLD = 3
const COOLDOWN_MS = 60_000

function isCircuitOpen(key: string): boolean {
  const st = circuits.get(key)
  if (!st || st.openUntil === 0)
    return false
  if (st.openUntil > Date.now())
    return true
  circuits.delete(key)
  return false
}

function recordCircuitFailure(key: string): void {
  const st = circuits.get(key) ?? { failures: 0, openUntil: 0 }
  st.failures++
  if (st.failures >= FAILURE_THRESHOLD) {
    st.openUntil = Date.now() + COOLDOWN_MS
  }
  circuits.set(key, st)
}

function recordCircuitSuccess(key: string): void {
  circuits.delete(key)
}

export function resetHqFederationCircuits(): void {
  circuits.clear()
}

export interface HqDispatchResult {
  service: HqServiceSlug
  endpoint: string
  ok: boolean
  mode: 'live' | 'circuit-open' | 'no-key'
  statusCode?: number
  error?: string
}

const SERVICE_EVENT_PATHS: Partial<Record<HqServiceSlug, { event: string, path: string }[]>> = {
  bughq: [{ event: 'deploy.live', path: '/api/v1/deploys' }],
  loghq: [{ event: 'server.ready', path: '/api/v1/drains/infrahq' }],
  statushq: [
    { event: 'deploy.started', path: '/api/v1/maintenance/sync' },
    { event: 'deploy.live', path: '/api/v1/maintenance/sync' },
  ],
  commshq: [{ event: 'domain.attached', path: '/api/v1/sending-domain' }],
  storagehq: [{ event: 'deploy.live', path: '/api/v1/cdn/purge' }],
  searchhq: [{ event: 'deploy.live', path: '/api/v1/indexes/sync' }],
  projectshq: [{ event: 'deploy.live', path: '/api/v1/integrations/deployments' }],
}

/**
 * Dispatches a signed, circuit-breaker-protected outbound HTTP event to every
 * connected HQ Suite service subscribed to the given lifecycle event.
 */
export async function dispatchHqSuiteEvent(
  teamId: string,
  event: 'deploy.started' | 'deploy.live' | 'server.ready' | 'domain.attached',
  payload: Record<string, unknown>,
  fetchImpl: FetchLike = fetch,
): Promise<HqDispatchResult[]> {
  const connections = listHqConnections(teamId).filter(c => c.status === 'connected')
  const results: HqDispatchResult[] = []

  for (const conn of connections) {
    const routes = SERVICE_EVENT_PATHS[conn.service]?.filter(r => r.event === event) ?? []
    if (!routes.length)
      continue

    for (const r of routes) {
      const endpoint = `${conn.url.replace(/\/+$/, '')}${r.path}`
      const circuitKey = `${teamId}:${conn.service}`

      if (isCircuitOpen(circuitKey)) {
        results.push({ service: conn.service, endpoint, ok: false, mode: 'circuit-open', error: 'Circuit breaker open after repeated failures' })
        continue
      }

      if (!conn.keyEncrypted) {
        results.push({ service: conn.service, endpoint, ok: true, mode: 'no-key', statusCode: 202 })
        continue
      }

      let apiKey = ''
      try {
        apiKey = decryptString(conn.keyEncrypted)
      }
      catch {
        results.push({ service: conn.service, endpoint, ok: false, mode: 'no-key', error: 'Could not decrypt service key' })
        continue
      }

      const body = JSON.stringify({
        source: 'infrahq',
        event,
        projectSlug: conn.projectSlug,
        teamId,
        timestamp: new Date().toISOString(),
        ...payload,
      })
      const sig = signWebhookPayload(body, apiKey)

      try {
        const res = await safeExternalFetch(endpoint, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${apiKey}`,
            'content-type': 'application/json',
            'x-infrahq-signature': sig,
            'x-infrahq-event': event,
          },
          body,
        }, {
          fetchImpl,
          skipDnsInCustomFetch: fetchImpl !== fetch,
          timeoutMs: 6000,
        })

        if (res.ok) {
          recordCircuitSuccess(circuitKey)
          results.push({ service: conn.service, endpoint, ok: true, mode: 'live', statusCode: res.status })
        }
        else {
          recordCircuitFailure(circuitKey)
          results.push({ service: conn.service, endpoint, ok: false, mode: 'live', statusCode: res.status, error: `HTTP ${res.status}` })
        }
      }
      catch (err) {
        recordCircuitFailure(circuitKey)
        results.push({
          service: conn.service,
          endpoint,
          ok: false,
          mode: 'live',
          error: err instanceof Error ? err.message : 'HQ federation dispatch error',
        })
      }
    }
  }

  return results
}

/**
 * Inbound signed HQ Suite webhook receiver: when BugHQ detects an error spike
 * on a freshly launched deployment (`event === 'deploy.regression'`), verifies
 * HMAC signature and invokes the provided rollback handler automatically.
 */
export function processInboundHqWebhook(input: {
  rawBody: string
  signatureHeader: string
  secret: string
  onRegressionRollback: (deploymentId: string, reason: string, teamId: string) => { ok: boolean, error?: string, rollbackDeploymentId?: string }
}): { ok: boolean, status: number, action?: string, rollbackDeploymentId?: string, error?: string } {
  if (!input.secret) {
    return { ok: false, status: 500, error: 'INFRAHQ_HQ_WEBHOOK_SECRET is not configured' }
  }
  if (!verifyWebhookSignature(input.rawBody, input.signatureHeader, input.secret)) {
    return { ok: false, status: 401, error: 'Invalid HQ Suite webhook HMAC signature' }
  }

  let payload: Record<string, any>
  try {
    payload = JSON.parse(input.rawBody)
  }
  catch {
    return { ok: false, status: 400, error: 'Invalid JSON payload' }
  }

  const event = String(payload.event || '')
  const teamId = String(payload.teamId || 'team-default')

  if (event === 'deploy.regression' && payload.deploymentId) {
    const reason = `Auto-rollback triggered by BugHQ regression alert (${payload.errorRatePct ?? 'spike'}% errors: ${payload.summary || 'unhandled exception surge'})`
    const res = input.onRegressionRollback(String(payload.deploymentId), reason, teamId)
    recordAuditLog({
      teamId,
      actor: 'bughq-regression-bot@hqorgs.com',
      role: 'operator',
      action: 'hq.regression.rollback',
      targetType: 'deployment',
      targetId: String(payload.deploymentId),
      metadata: { ok: res.ok, reason, rollbackDeploymentId: res.rollbackDeploymentId },
    })
    return res.ok
      ? { ok: true, status: 200, action: 'auto_rolled_back', rollbackDeploymentId: res.rollbackDeploymentId }
      : { ok: false, status: 400, error: res.error || 'Rollback failed' }
  }

  return { ok: true, status: 202, action: `acknowledged:${event || 'unknown'}` }
}
