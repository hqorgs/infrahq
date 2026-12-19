/**
 * InfraHQ Self-Dogfooding & Own-Usage Monitoring Service (`#546`-`#565`, `#585`).
 *
 * Ensures InfraHQ itself uses BugHQ, LogHQ, AnalyticsHQ, StatusHQ, CommsHQ,
 * SearchHQ, StorageHQ, and HQ.support to track and monitor its OWN usage,
 * errors, structured logs, uptime heartbeats, transactional emails, and
 * AI/MCP/CLI/Mobile adoption with strict PII and credential redaction.
 */
import type { FetchLike } from '../Support/crypto'
import { createHash } from 'node:crypto'
import { safeExternalFetch } from '../Support/crypto'
import { listHqConnections } from '../Support/state-store'

const REDACT_PATTERN = /(password|secret|token|authorization|credential|private[_-]?key|cookie|api[_-]?key)/i

export function redactSensitiveObject(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(input)) {
    if (REDACT_PATTERN.test(k)) {
      out[k] = '<redacted>'
    }
    else if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = redactSensitiveObject(v as Record<string, unknown>)
    }
    else if (typeof v === 'string' && /^(?:Bearer\s+|sk_|ihq_|bhq_|lhq_)/i.test(v)) {
      out[k] = '<redacted>'
    }
    else {
      out[k] = v
    }
  }
  return out
}

export interface SelfUsageCounter {
  event: string
  source: string
  count: number
  lastSeenAt: string
}

const usageCounters = new Map<string, SelfUsageCounter>()
const recentOwnLogs: Array<{ ts: string, level: string, message: string, fields: Record<string, unknown> }> = []
const recentOwnErrors: Array<{ ts: string, message: string, release: string, context: Record<string, unknown> }> = []
let lastHeartbeatStatus: { ok: boolean, at: string, latencyMs: number, mode: 'live' | 'unconfigured' } | null = null

export function resetSelfTelemetryState(): void {
  usageCounters.clear()
  recentOwnLogs.length = 0
  recentOwnErrors.length = 0
  lastHeartbeatStatus = null
}

function anonymizedTeamHash(teamId?: string): string {
  return createHash('sha256').update(teamId || 'team-default').digest('hex').slice(0, 12)
}

export async function trackOwnUsageEvent(
  event: string,
  meta: Record<string, unknown> = {},
  options: { source?: string, teamId?: string, fetchImpl?: FetchLike } = {},
): Promise<{ ok: boolean, forwarded: boolean }> {
  const source = options.source || 'server'
  const key = `${source}:${event}`
  const existing = usageCounters.get(key)
  const now = new Date().toISOString()
  usageCounters.set(key, {
    event,
    source,
    count: (existing?.count ?? 0) + 1,
    lastSeenAt: now,
  })

  const url = (process.env.ANALYTICSHQ_URL || 'https://analyticshq.org').replace(/\/+$/, '')
  const siteId = process.env.ANALYTICSHQ_SITE_ID || ''
  if (!siteId)
    return { ok: true, forwarded: false }

  try {
    const res = await safeExternalFetch(`${url}/api/v1/events/batch`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(process.env.ANALYTICSHQ_READ_KEY ? { authorization: `Bearer ${process.env.ANALYTICSHQ_READ_KEY}` } : {}),
      },
      body: JSON.stringify({
        siteId,
        events: [{
          name: event,
          source,
          workspaceHash: anonymizedTeamHash(options.teamId),
          timestamp: now,
          meta: redactSensitiveObject(meta),
        }],
      }),
    }, { fetchImpl: options.fetchImpl ?? fetch, skipDnsInCustomFetch: Boolean(options.fetchImpl), timeoutMs: 2500 })
    return { ok: true, forwarded: res.ok }
  }
  catch {
    return { ok: true, forwarded: false }
  }
}

export async function captureOwnError(
  error: unknown,
  context: Record<string, unknown> = {},
  fetchImpl: FetchLike = fetch,
): Promise<{ ok: boolean, forwarded: boolean }> {
  const errObj = error instanceof Error ? error : new Error(String(error))
  const release = process.env.INFRAHQ_RELEASE_SHA || process.env.npm_package_version || '1.0.0'
  const sanitized = redactSensitiveObject(context)
  const now = new Date().toISOString()

  recentOwnErrors.unshift({ ts: now, message: errObj.message, release, context: sanitized })
  if (recentOwnErrors.length > 100)
    recentOwnErrors.length = 100

  const bugKey = process.env.BUGHQ_KEY || ''
  const bugHost = (process.env.BUGHQ_HOST || 'https://bughq.org').replace(/\/+$/, '')
  if (!bugKey)
    return { ok: true, forwarded: false }

  try {
    const res = await safeExternalFetch(`${bugHost}/api/v1/events`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${bugKey}`,
      },
      body: JSON.stringify({
        project: process.env.BUGHQ_PROJECT_ID || 'infrahq',
        release,
        level: 'error',
        errorType: errObj.name || 'Error',
        message: errObj.message,
        stackTrace: errObj.stack || '',
        context: sanitized,
        timestamp: now,
      }),
    }, { fetchImpl, skipDnsInCustomFetch: fetchImpl !== fetch, timeoutMs: 2500 })
    return { ok: true, forwarded: res.ok }
  }
  catch {
    return { ok: true, forwarded: false }
  }
}

export async function shipOwnStructuredLog(
  level: 'debug' | 'info' | 'warn' | 'error',
  message: string,
  fields: Record<string, unknown> = {},
  fetchImpl: FetchLike = fetch,
): Promise<{ ok: boolean, forwarded: boolean }> {
  const sanitized = redactSensitiveObject(fields)
  const now = new Date().toISOString()
  recentOwnLogs.unshift({ ts: now, level, message, fields: sanitized })
  if (recentOwnLogs.length > 200)
    recentOwnLogs.length = 200

  const logKey = process.env.LOGHQ_KEY || ''
  const logBase = (process.env.LOGHQ_BASE_URL || 'https://loghq.org').replace(/\/+$/, '')
  if (!logKey)
    return { ok: true, forwarded: false }

  try {
    const res = await safeExternalFetch(`${logBase}/api/v1/ingest/${process.env.LOGHQ_PROJECT_ID || 'infrahq'}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${logKey}` },
      body: JSON.stringify({ timestamp: now, level, message, service: 'infrahq', ...sanitized }),
    }, { fetchImpl, skipDnsInCustomFetch: fetchImpl !== fetch, timeoutMs: 2500 })
    return { ok: true, forwarded: res.ok }
  }
  catch {
    return { ok: true, forwarded: false }
  }
}

export async function sendOwnStatusHeartbeat(fetchImpl: FetchLike = fetch): Promise<{
  ok: boolean
  mode: 'live' | 'unconfigured'
  latencyMs: number
}> {
  const t0 = Date.now()
  const key = process.env.STATUSHQ_KEY || ''
  const base = (process.env.STATUSHQ_URL || 'https://statushq.org').replace(/\/+$/, '')
  if (!key) {
    lastHeartbeatStatus = { ok: true, at: new Date().toISOString(), latencyMs: 0, mode: 'unconfigured' }
    return { ok: true, mode: 'unconfigured', latencyMs: 0 }
  }
  try {
    const res = await safeExternalFetch(`${base}/api/ping/infrahq-control-plane`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        service: 'infrahq',
        memoryRssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
        uptimeSec: Math.round(process.uptime()),
        timestamp: new Date().toISOString(),
      }),
    }, { fetchImpl, skipDnsInCustomFetch: fetchImpl !== fetch, timeoutMs: 3000 })
    const latencyMs = Date.now() - t0
    lastHeartbeatStatus = { ok: res.ok, at: new Date().toISOString(), latencyMs, mode: 'live' }
    return { ok: res.ok, mode: 'live', latencyMs }
  }
  catch {
    const latencyMs = Date.now() - t0
    lastHeartbeatStatus = { ok: false, at: new Date().toISOString(), latencyMs, mode: 'live' }
    return { ok: false, mode: 'live', latencyMs }
  }
}

export async function sendViaCommsHq(
  input: { to: string, subject: string, html?: string, text: string, template?: string },
  fetchImpl: FetchLike = fetch,
): Promise<{ ok: boolean, mode: 'live' | 'dry-run', statusCode?: number }> {
  const key = process.env.COMMSHQ_KEY || ''
  const base = (process.env.COMMSHQ_URL || 'https://commshq.org').replace(/\/+$/, '')
  if (!key)
    return { ok: true, mode: 'dry-run', statusCode: 202 }
  try {
    const res = await safeExternalFetch(`${base}/api/v1/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        from: process.env.MAIL_FROM_ADDRESS || 'ops@infrahq.org',
        ...input,
      }),
    }, { fetchImpl, skipDnsInCustomFetch: fetchImpl !== fetch, timeoutMs: 4000 })
    return { ok: res.ok, mode: 'live', statusCode: res.status }
  }
  catch {
    return { ok: false, mode: 'live' }
  }
}

export function getSelfUsageSummary(): {
  totalTrackedEvents: number
  counters: SelfUsageCounter[]
  recentErrorCount: number
  recentLogCount: number
  lastHeartbeat: typeof lastHeartbeatStatus
} {
  const counters = [...usageCounters.values()].sort((a, b) => b.count - a.count)
  return {
    totalTrackedEvents: counters.reduce((s, c) => s + c.count, 0),
    counters,
    recentErrorCount: recentOwnErrors.length,
    recentLogCount: recentOwnLogs.length,
    lastHeartbeat: lastHeartbeatStatus,
  }
}

export interface SelfObservabilityRow {
  slug: string
  name: string
  role: string
  configuredByEnv: boolean
  connectedInWorkspace: boolean
  active: boolean
  envVar: string
  metricLabel: string
}

export function getSelfObservabilityMatrix(teamId = 'team-default'): {
  configuredCount: number
  totalCoreServices: number
  rows: SelfObservabilityRow[]
} {
  const conns = new Set(listHqConnections(teamId).filter(c => c.status === 'connected').map(c => c.service))
  const usage = getSelfUsageSummary()

  const defs: Array<{ slug: string, name: string, role: string, envVar: string, configured: boolean, metricLabel: string }> = [
    { slug: 'bughq', name: 'BugHQ', role: 'Own server, web & mobile error capture', envVar: 'BUGHQ_KEY', configured: Boolean(process.env.BUGHQ_KEY), metricLabel: `${usage.recentErrorCount} captured errors` },
    { slug: 'loghq', name: 'LogHQ', role: 'Own structured JSON HTTP & deploy logs', envVar: 'LOGHQ_KEY', configured: Boolean(process.env.LOGHQ_KEY), metricLabel: `${usage.recentLogCount} buffered log lines` },
    { slug: 'analyticshq', name: 'AnalyticsHQ', role: 'Own web traffic, CLI, MCP & mobile usage', envVar: 'ANALYTICSHQ_SITE_ID', configured: Boolean(process.env.ANALYTICSHQ_SITE_ID), metricLabel: `${usage.totalTrackedEvents} usage events` },
    { slug: 'statushq', name: 'StatusHQ', role: 'Own 60s control-plane heartbeat & status page', envVar: 'STATUSHQ_KEY', configured: Boolean(process.env.STATUSHQ_KEY), metricLabel: lastHeartbeatStatus ? `Heartbeat ${lastHeartbeatStatus.ok ? 'OK' : 'WARN'}` : 'Ready (60s cron)' },
    { slug: 'commshq', name: 'CommsHQ', role: 'Own invites, magic links & alert emails', envVar: 'COMMSHQ_KEY', configured: Boolean(process.env.COMMSHQ_KEY), metricLabel: process.env.MAIL_FROM_ADDRESS || 'ops@infrahq.org' },
    { slug: 'searchhq', name: 'SearchHQ', role: 'Own global Cmd+K & docs search index', envVar: 'SEARCHHQ_KEY', configured: Boolean(process.env.SEARCHHQ_KEY), metricLabel: 'Driver: searchhq' },
    { slug: 'storagehq', name: 'StorageHQ', role: 'Own encrypted DB backups & build cache', envVar: 'STORAGEHQ_KEY', configured: Boolean(process.env.STORAGEHQ_KEY), metricLabel: 'disk://storagehq' },
    { slug: 'supporthq', name: 'HQ.support', role: 'Own embedded support & InfraDoctor bundle', envVar: 'SUPPORTHQ_KEY', configured: Boolean(process.env.SUPPORTHQ_KEY), metricLabel: process.env.SUPPORTHQ_MESSENGER === 'true' ? 'Messenger ON' : 'Ready' },
  ]

  const rows: SelfObservabilityRow[] = defs.map((d) => {
    const connectedInWorkspace = conns.has(d.slug as any)
    return {
      slug: d.slug,
      name: d.name,
      role: d.role,
      configuredByEnv: d.configured,
      connectedInWorkspace,
      active: d.configured || connectedInWorkspace,
      envVar: d.envVar,
      metricLabel: d.metricLabel,
    }
  })

  return {
    configuredCount: rows.filter(r => r.active).length,
    totalCoreServices: rows.length,
    rows,
  }
}
