/**
 * Official Zero-Dependency TypeScript SDK for InfraHQ (`@infrahq/sdk`, `#630`).
 */
import { createHmac, timingSafeEqual } from 'node:crypto'

export interface InfraHqClientOptions {
  baseUrl?: string
  apiKey: string
  fetchImpl?: typeof fetch
}

export class InfraHqClient {
  private readonly baseUrl: string
  private readonly apiKey: string
  private readonly fetchImpl: typeof fetch

  constructor(options: InfraHqClientOptions) {
    this.baseUrl = (options.baseUrl || 'https://infrahq.org').replace(/\/+$/, '')
    this.apiKey = options.apiKey
    this.fetchImpl = options.fetchImpl || fetch
  }

  async request<T = any>(
    path: string,
    init: { method?: string, body?: unknown, idempotencyKey?: string } = {},
  ): Promise<T> {
    const res = await this.fetchImpl(`${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`, {
      method: init.method || 'GET',
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        'content-type': 'application/json',
        ...(init.idempotencyKey ? { 'idempotency-key': init.idempotencyKey } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    })
    const data = await res.json()
    if (!res.ok)
      throw new Error((data as any)?.error || `InfraHQ HTTP ${res.status}`)
    return data as T
  }

  getOverview() {
    return this.request('/api/overview')
  }

  triggerDeploy(input: { projectId: string, branch?: string, commitMessage?: string }, idempotencyKey?: string) {
    return this.request('/api/deployments', { method: 'POST', body: input, idempotencyKey })
  }

  rollbackDeploy(deploymentId: string, reason = 'SDK rollback') {
    return this.request(`/api/deployments/${encodeURIComponent(deploymentId)}/rollback`, { method: 'POST', body: { reason } })
  }

  provisionHqStack(input: { projectSlug: string, domain?: string, services?: string[] }) {
    return this.request('/api/hq/provision-stack', { method: 'POST', body: input })
  }

  queryDatabaseStudio(sql: string, maxRows = 50) {
    return this.request('/api/database/studio/query', { method: 'POST', body: { sql, maxRows } })
  }

  listMarketplaceBlueprints() {
    return this.request('/api/marketplace/blueprints')
  }

  getDoraMetrics() {
    return this.request('/api/dora')
  }
}

export function verifyStandardWebhookV2Signature(input: {
  rawBody: string
  webhookId: string
  webhookTimestamp: string
  webhookSignature: string
  secret: string
  toleranceSeconds?: number
  nowSec?: number
}): boolean {
  const ts = Number(input.webhookTimestamp)
  const now = input.nowSec ?? Math.floor(Date.now() / 1000)
  const tol = input.toleranceSeconds ?? 300
  if (!Number.isFinite(ts) || Math.abs(now - ts) > tol)
    return false
  if (!input.webhookSignature.startsWith('v1,'))
    return false
  const expected = createHmac('sha256', input.secret)
    .update(`${input.webhookId}.${input.webhookTimestamp}.${input.rawBody}`)
    .digest('base64')
  const provided = input.webhookSignature.slice(3).trim()
  if (provided.length !== expected.length)
    return false
  return timingSafeEqual(Buffer.from(provided), Buffer.from(expected))
}

/**
 * The Forge-compatible client: Laravel Forge's SDK, method for method, for
 * InfraHQ's /api/forge. `forge` holds everything it exports.
 */
export { Forge } from './forge/index'
export * as forge from './forge/index'
