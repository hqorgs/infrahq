/**
 * Platform Security, Idempotency, Tiered Rate Limiting, Body Depth Guards &
 * Graceful Shutdown Middleware (`#420`-`#425`).
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { getStateDb } from '../Support/state-store'

export function generateCspNonce(): string {
  return randomBytes(16).toString('base64')
}

export function buildSecurityHeaders(nonce = generateCspNonce()): Record<string, string> {
  return {
    'content-security-policy': [
      `default-src 'self'`,
      `script-src 'self' 'nonce-${nonce}'`,
      `style-src 'self' 'unsafe-inline'`,
      `img-src 'self' data: https:`,
      `font-src 'self' data:`,
      `connect-src 'self' https: wss:`,
      `frame-ancestors 'none'`,
      `base-uri 'self'`,
      `form-action 'self'`,
    ].join('; '),
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'x-csp-nonce': nonce,
  }
}

export function validateCsrfRequest(input: {
  method: string
  origin?: string | null
  secFetchSite?: string | null
  allowedOrigin: string
  authorization?: string | null
  webhookSignature?: string | null
  cookieToken?: string | null
  headerToken?: string | null
}): { ok: true } | { ok: false, reason: string } {
  const method = input.method.toUpperCase()
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS')
    return { ok: true }
  if (input.authorization?.startsWith('Bearer ') || input.webhookSignature)
    return { ok: true }
  if (input.secFetchSite && input.secFetchSite !== 'same-origin' && input.secFetchSite !== 'none')
    return { ok: false, reason: `Cross-site request blocked (Sec-Fetch-Site: ${input.secFetchSite})` }
  if (input.origin) {
    const cleanAllowed = input.allowedOrigin.replace(/\/+$/, '')
    const cleanOrigin = input.origin.replace(/\/+$/, '')
    if (cleanOrigin !== cleanAllowed)
      return { ok: false, reason: `Cross-origin request blocked (Origin: ${cleanOrigin})` }
  }
  if (input.cookieToken && input.headerToken !== input.cookieToken)
    return { ok: false, reason: 'CSRF double-submit token mismatch' }
  return { ok: true }
}

export type RateLimitTier = 'auth' | 'deploy' | 'public-demo' | 'mcp' | 'webhooks'

const TIER_LIMITS: Record<RateLimitTier, { max: number, windowMs: number }> = {
  auth: { max: 20, windowMs: 60_000 },
  deploy: { max: 30, windowMs: 60_000 },
  'public-demo': { max: 30, windowMs: 60_000 },
  mcp: { max: 60, windowMs: 60_000 },
  webhooks: { max: 120, windowMs: 60_000 },
}

const buckets = new Map<string, { tokens: number, resetAt: number }>()

export function checkTieredRateLimit(tier: RateLimitTier, subjectKey: string, nowMs = Date.now()): {
  ok: boolean
  headers: Record<string, string>
} {
  const cfg = TIER_LIMITS[tier]
  const key = `${tier}:${subjectKey}`
  let entry = buckets.get(key)
  if (!entry || entry.resetAt <= nowMs) {
    entry = { tokens: cfg.max, resetAt: nowMs + cfg.windowMs }
  }
  const ok = entry.tokens > 0
  if (ok)
    entry.tokens--
  buckets.set(key, entry)
  const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000))
  return {
    ok,
    headers: {
      'ratelimit-limit': String(cfg.max),
      'ratelimit-remaining': String(Math.max(0, entry.tokens)),
      'ratelimit-reset': String(retryAfterSec),
      ...(ok ? {} : { 'retry-after': String(retryAfterSec) }),
    },
  }
}

export function resetRateLimitBuckets(): void {
  buckets.clear()
}

export function guardJsonBody(rawBody: string, options?: { maxBytes?: number, maxDepth?: number }): {
  ok: true
  parsed: unknown
} | { ok: false, status: number, error: string } {
  const maxBytes = options?.maxBytes ?? 256 * 1024
  const maxDepth = options?.maxDepth ?? 16
  if (Buffer.byteLength(rawBody, 'utf8') > maxBytes)
    return { ok: false, status: 413, error: `Payload exceeds maximum allowed size (${maxBytes} bytes)` }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawBody)
  }
  catch {
    return { ok: false, status: 400, error: 'Malformed JSON body' }
  }

  const checkDepth = (val: unknown, depth: number): boolean => {
    if (depth > maxDepth)
      return false
    if (val && typeof val === 'object') {
      for (const child of Object.values(val as Record<string, unknown>)) {
        if (!checkDepth(child, depth + 1))
          return false
      }
    }
    return true
  }
  if (!checkDepth(parsed, 0))
    return { ok: false, status: 400, error: `JSON nesting exceeds max depth of ${maxDepth}` }

  return { ok: true, parsed }
}

export function lookupIdempotentResponse(teamId: string, routeKey: string, idempotencyKey: string): {
  hit: boolean
  statusCode?: number
  body?: unknown
} {
  if (!idempotencyKey.trim())
    return { hit: false }
  const db = getStateDb()
  const row = db.query(`
    SELECT status_code, response_json, expires_at
    FROM idempotency_keys
    WHERE team_id = ? AND route_key = ? AND idempotency_key = ?
  `).get(teamId, routeKey, idempotencyKey.trim()) as { status_code: number, response_json: string, expires_at: string } | null
  if (!row || Date.parse(row.expires_at) < Date.now())
    return { hit: false }
  try {
    return { hit: true, statusCode: row.status_code, body: JSON.parse(row.response_json) }
  }
  catch {
    return { hit: false }
  }
}

export function storeIdempotentResponse(input: {
  teamId: string
  routeKey: string
  idempotencyKey: string
  statusCode: number
  body: unknown
  ttlSeconds?: number
}): void {
  const key = input.idempotencyKey.trim()
  if (!key)
    return
  const db = getStateDb()
  const now = Date.now()
  const expiresAt = new Date(now + (input.ttlSeconds ?? 86_400) * 1000).toISOString()
  db.prepare(`
    INSERT INTO idempotency_keys (id, team_id, route_key, idempotency_key, status_code, response_json, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(team_id, route_key, idempotency_key) DO UPDATE SET
      status_code = excluded.status_code,
      response_json = excluded.response_json,
      expires_at = excluded.expires_at
  `).run(
    `idem-${randomBytes(6).toString('hex')}`,
    input.teamId,
    input.routeKey,
    key,
    input.statusCode,
    JSON.stringify(input.body),
    expiresAt,
    new Date(now).toISOString(),
  )
}

export class GracefulShutdownController {
  private draining = false
  private inFlight = 0
  private readonly hooks: Array<() => Promise<void> | void> = []

  isDraining(): boolean {
    return this.draining
  }

  onDrain(hook: () => Promise<void> | void): void {
    this.hooks.push(hook)
  }

  track<T>(work: () => Promise<T>): Promise<T> {
    if (this.draining)
      return Promise.reject(new Error('Server is draining for graceful shutdown'))
    this.inFlight++
    return work().finally(() => {
      this.inFlight = Math.max(0, this.inFlight - 1)
    })
  }

  async drain(timeoutMs = 25_000): Promise<{ drained: boolean, remaining: number }> {
    this.draining = true
    const deadline = Date.now() + timeoutMs
    while (this.inFlight > 0 && Date.now() < deadline) {
      await Bun.sleep(25)
    }
    for (const h of this.hooks) {
      try {
        await h()
      }
      catch {
        // best effort cleanup
      }
    }
    return { drained: this.inFlight === 0, remaining: this.inFlight }
}
}

export const globalShutdownController = new GracefulShutdownController()

export function secureJsonResponse(
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  const sec = buildSecurityHeaders()
  const headers: Record<string, string> = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': sec['content-security-policy'] ?? "default-src 'self'",
    'x-request-id': extraHeaders['x-request-id'] || randomUUID(),
    'x-content-type-options': sec['x-content-type-options'] ?? 'nosniff',
    'x-frame-options': sec['x-frame-options'] ?? 'DENY',
    'referrer-policy': sec['referrer-policy'] ?? 'strict-origin-when-cross-origin',
    'cross-origin-opener-policy': sec['cross-origin-opener-policy'] ?? 'same-origin',
    'cross-origin-resource-policy': sec['cross-origin-resource-policy'] ?? 'same-origin',
    'permissions-policy': sec['permissions-policy'] ?? 'camera=(), microphone=(), geolocation=()',
    ...extraHeaders,
  }
  return new Response(JSON.stringify(data), {
    status,
    headers,
  })
}

export default {
  name: 'platform-security',
  priority: 10,
  async handle(_request: unknown): Promise<void> {
    // Applied globally by Stacks router; JSON responses additionally receive strict headers via secureJsonResponse().
  },
}
