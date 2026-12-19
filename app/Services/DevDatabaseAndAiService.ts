/**
 * Next-Level Developer, Database Studio, Slow-Query Advisor, Environment Diff,
 * PR Cost Bot, Drain3 AI Log Clustering, AI FinOps Gateway, Maintenance Windows,
 * Policy-as-Code Admission Engine & External Secrets Sync (`#446`-`#455`).
 */
import type { AuthContext } from '../Support/team-permissions'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { getStateDb, listEdgeRules, listEnvironments, listEnvSecrets, recordAuditLog } from '../Support/state-store'
import { lintMigrationSafety } from './MigrationAndSecurityGateService'

// ---------------------------------------------------------------------------
// #446 Guarded Read-Only Database Studio & SQL Query Runner
// ---------------------------------------------------------------------------
const FORBIDDEN_SQL = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|TRUNCATE|ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|GRANT|REVOKE)\b/i
const PII_COLUMNS = /(password|secret|token|hash|encrypted|totp|ssn|credit_card)/i

export function executeGuardedStudioQuery(input: {
  sql: string
  maxRows?: number
}, ctx: AuthContext): { ok: true, columns: string[], rows: Record<string, unknown>[], truncated: boolean, elapsedMs: number } | { ok: false, error: string } {
  const raw = input.sql.trim().replace(/;+\s*$/, '')
  if (!raw)
    return { ok: false, error: 'SQL query is required' }
  if (!/^(?:SELECT|EXPLAIN\s+QUERY\s+PLAN\s+SELECT)\b/i.test(raw))
    return { ok: false, error: 'Database Studio only permits read-only SELECT or EXPLAIN QUERY PLAN SELECT statements' }
  if (raw.includes(';') || FORBIDDEN_SQL.test(raw))
    return { ok: false, error: 'Write, DDL, multi-statement, or PRAGMA queries are blocked in Database Studio' }

  const maxRows = Math.min(200, Math.max(1, input.maxRows ?? 50))
  const limitedSql = /\bLIMIT\s+\d+/i.test(raw) ? raw : `${raw} LIMIT ${maxRows + 1}`

  const t0 = Date.now()
  try {
    const db = getStateDb()
    const rawRows = db.query(limitedSql).all() as Record<string, unknown>[]
    const truncated = rawRows.length > maxRows
    const sliced = rawRows.slice(0, maxRows)
    const columns = sliced.length > 0 ? Object.keys(sliced[0]!) : []
    const maskedRows = sliced.map((row) => {
      const next: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(row)) {
        next[k] = PII_COLUMNS.test(k) && v !== null && v !== undefined ? '<masked>' : v
      }
      return next
    })

    recordAuditLog({
      teamId: ctx.teamId,
      actor: ctx.actorEmail,
      role: ctx.role,
      action: 'database.studio.query',
      targetType: 'database',
      targetId: 'infrahq-state',
      metadata: { rowsReturned: maskedRows.length, elapsedMs: Date.now() - t0 },
    })

    return { ok: true, columns, rows: maskedRows, truncated, elapsedMs: Date.now() - t0 }
  }
  catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Query execution failed' }
  }
}

// ---------------------------------------------------------------------------
// #447 Slow Query & N+1 Index Advisor
// ---------------------------------------------------------------------------
export function analyzeSlowQueriesAndIndexes(queries: Array<{ sql: string, avgMs: number, calls: number }>): Array<{
  sql: string
  totalMs: number
  suspectedNPlusOne: boolean
  recommendedIndexSql?: string
}> {
  return queries
    .map((q) => {
      const totalMs = Math.round(q.avgMs * q.calls)
      const suspectedNPlusOne = q.calls >= 50 && q.avgMs < 25 && /\bWHERE\s+\w+\s*=\s*\?/i.test(q.sql)
      const tbl = q.sql.match(/\bFROM\s+["`]?([a-zA-Z0-9_]+)["`]?/i)?.[1]
      const whereCols = [...q.sql.matchAll(/\b(?:WHERE|AND)\s+["`]?([a-zA-Z0-9_]+)["`]?\s*(?:=|>|<|IN\b)/gi)]
        .map(m => m[1])
        .filter((c): c is string => Boolean(c))
      const uniqueCols = [...new Set(whereCols)].slice(0, 3)
      const recommendedIndexSql = tbl && uniqueCols.length > 0
        ? `CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_${tbl}_${uniqueCols.join('_')} ON "${tbl}" (${uniqueCols.map(c => `"${c}"`).join(', ')});`
        : undefined
      return { sql: q.sql, totalMs, suspectedNPlusOne, recommendedIndexSql }
    })
    .sort((a, b) => b.totalMs - a.totalMs)
}

// ---------------------------------------------------------------------------
// #449 Side-by-Side Environment Diff Comparator
// ---------------------------------------------------------------------------
export function diffEnvironmentsSideBySide(input: {
  teamId: string
  projectId: string
  leftEnvName: string
  rightEnvName: string
}): {
  left: { name: string, branch?: string, activeDeploymentId?: string, scaleMax?: number }
  right: { name: string, branch?: string, activeDeploymentId?: string, scaleMax?: number }
  onlyInLeftEnvKeys: string[]
  onlyInRightEnvKeys: string[]
  sharedEnvKeys: string[]
  edgeRulesCount: number
} {
  const envs = listEnvironments(input.teamId, input.projectId)
  const left = envs.find(e => e.name === input.leftEnvName || e.kind === input.leftEnvName)
  const right = envs.find(e => e.name === input.rightEnvName || e.kind === input.rightEnvName)
  const secrets = listEnvSecrets(input.projectId, input.teamId)
  const leftKeys = new Set(secrets.filter(s => s.scope === input.leftEnvName || s.scope === 'shared').map(s => s.key))
  const rightKeys = new Set(secrets.filter(s => s.scope === input.rightEnvName || s.scope === 'shared').map(s => s.key))

  return {
    left: { name: input.leftEnvName, branch: left?.branch, activeDeploymentId: left?.activeDeploymentId, scaleMax: left?.scaleMax },
    right: { name: input.rightEnvName, branch: right?.branch, activeDeploymentId: right?.activeDeploymentId, scaleMax: right?.scaleMax },
    onlyInLeftEnvKeys: [...leftKeys].filter(k => !rightKeys.has(k)).sort(),
    onlyInRightEnvKeys: [...rightKeys].filter(k => !leftKeys.has(k)).sort(),
    sharedEnvKeys: [...leftKeys].filter(k => rightKeys.has(k)).sort(),
    edgeRulesCount: listEdgeRules(input.teamId, input.projectId).length,
  }
}

// ---------------------------------------------------------------------------
// #450 GitHub PR Cloud Cost & Migration Risk Bot
// ---------------------------------------------------------------------------
export function buildPrCostAndMigrationComment(input: {
  prNumber: number
  previewUrl: string
  monthlyDeltaUsd: number
  migrationSql?: string
}): string {
  const lint = input.migrationSql ? lintMigrationSafety(input.migrationSql) : { safe: true, issues: [] }
  const deltaSign = input.monthlyDeltaUsd >= 0 ? `+$${input.monthlyDeltaUsd}/mo` : `-$${Math.abs(input.monthlyDeltaUsd)}/mo`
  return [
    `### InfraHQ PR #${input.prNumber} Preview & FinOps Check`,
    `- **Preview URL:** ${input.previewUrl}`,
    `- **Projected Cloud Cost Delta:** \`${deltaSign}\``,
    `- **SQL Migration Safety:** ${lint.safe ? 'PASS (Zero-Downtime Safe)' : `WARN (${lint.issues.length} risk(s) detected)`}`,
    ...lint.issues.map((i: any) => `  - [${String(i.severity).toUpperCase()}] ${i.message}`),
  ].join('\n')
}

// ---------------------------------------------------------------------------
// #451 Drain3-Style AI Log Anomaly & Pattern Clustering
// ---------------------------------------------------------------------------
export function clusterLogPatterns(lines: string[]): Array<{
  template: string
  count: number
  sample: string
  isError: boolean
}> {
  const groups = new Map<string, { count: number, sample: string, isError: boolean }>()
  for (const raw of lines) {
    const template = raw
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<UUID>')
      .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '<IP>')
      .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g, '<TS>')
      .replace(/\b\d+(?:\.\d+)?\b/g, '<NUM>')
      .trim()
    if (!template)
      continue
    const existing = groups.get(template)
    const isError = /\b(error|fatal|exception|panic|5\d\d|timeout)\b/i.test(raw)
    if (existing) {
      existing.count++
    }
    else {
      groups.set(template, { count: 1, sample: raw, isError })
    }
  }
  return [...groups.entries()]
    .map(([template, g]) => ({ template, ...g }))
    .sort((a, b) => b.count - a.count)
}

// ---------------------------------------------------------------------------
// #452 AI Gateway & LLM Token FinOps Proxy
// ---------------------------------------------------------------------------
const aiSpendCentsByProject = new Map<string, number>()

export function meterAndGuardAiGateway(input: {
  projectId: string
  provider: 'anthropic' | 'openai' | 'gemini' | 'vllm'
  model: string
  inputTokens: number
  outputTokens: number
  monthlyHardCapCents: number
  fallbackProviders?: Array<'anthropic' | 'openai' | 'gemini' | 'vllm'>
}): {
  allowed: boolean
  estimatedCostCents: number
  mtdCostCents: number
  selectedProvider: string
  reason?: string
} {
  const pricePer1kInputCents: Record<string, number> = { anthropic: 0.3, openai: 0.25, gemini: 0.125, vllm: 0.02 }
  const pricePer1kOutputCents: Record<string, number> = { anthropic: 1.5, openai: 1.0, gemini: 0.5, vllm: 0.04 }
  const estimatedCostCents = Math.max(
    1,
    Math.round(((input.inputTokens / 1000) * (pricePer1kInputCents[input.provider] ?? 0.2))
      + ((input.outputTokens / 1000) * (pricePer1kOutputCents[input.provider] ?? 0.8))),
  )
  const current = aiSpendCentsByProject.get(input.projectId) ?? 0
  if (current + estimatedCostCents > input.monthlyHardCapCents) {
    return {
      allowed: false,
      estimatedCostCents,
      mtdCostCents: current,
      selectedProvider: input.provider,
      reason: `Project AI hard cap exceeded (${current + estimatedCostCents}c > ${input.monthlyHardCapCents}c)`,
    }
  }
  const nextTotal = current + estimatedCostCents
  aiSpendCentsByProject.set(input.projectId, nextTotal)
  return {
    allowed: true,
    estimatedCostCents,
    mtdCostCents: nextTotal,
    selectedProvider: input.provider,
  }
}

// ---------------------------------------------------------------------------
// #453 Scheduled Maintenance Windows with Signed Bypass Cookie
// ---------------------------------------------------------------------------
export function signMaintenanceBypassCookie(projectId: string, secret: string, expiresAtMs: number): string {
  const payload = `${projectId}.${expiresAtMs}`
  const sig = createHmac('sha256', secret).update(payload).digest('hex').slice(0, 32)
  return `${payload}.${sig}`
}

export function verifyMaintenanceBypassCookie(cookieVal: string, projectId: string, secret: string, nowMs = Date.now()): boolean {
  const parts = cookieVal.split('.')
  if (parts.length !== 3)
    return false
  const [pId, expRaw, sig] = parts
  if (pId !== projectId || Number(expRaw) < nowMs)
    return false
  const expected = createHmac('sha256', secret).update(`${pId}.${expRaw}`).digest('hex').slice(0, 32)
  if (sig!.length !== expected.length)
    return false
  return timingSafeEqual(Buffer.from(sig!), Buffer.from(expected))
}

// ---------------------------------------------------------------------------
// #454 Policy-as-Code Admission Engine (OPA-Style Workspace Guardrails)
// ---------------------------------------------------------------------------
export interface PolicyAdmissionRule {
  id: string
  effect: 'deny' | 'warn'
  kind: 'no-public-db' | 'require-eu-prod' | 'max-staging-usd' | 'block-gpl-licenses'
  limitUsd?: number
}

export function evaluatePolicyAdmission(input: {
  rules: PolicyAdmissionRule[]
  environment: 'production' | 'staging' | 'preview'
  region: string
  publicDatabasePorts?: boolean
  estimatedMonthlyUsd?: number
  licenses?: string[]
}): { allowed: boolean, denials: string[], warnings: string[] } {
  const denials: string[] = []
  const warnings: string[] = []
  const euRegions = /^(eu-|fsn1|nbg1|hel1|europe-)/i

  for (const r of input.rules) {
    let violated: string | null = null
    if (r.kind === 'no-public-db' && input.publicDatabasePorts)
      violated = `Policy ${r.id}: Public database ports (5432/3306/6379) are prohibited`
    if (r.kind === 'require-eu-prod' && input.environment === 'production' && !euRegions.test(input.region))
      violated = `Policy ${r.id}: Production region "${input.region}" violates EU sovereignty requirement`
    if (r.kind === 'max-staging-usd' && input.environment === 'staging' && (input.estimatedMonthlyUsd ?? 0) > (r.limitUsd ?? 150))
      violated = `Policy ${r.id}: Staging cost $${input.estimatedMonthlyUsd}/mo exceeds $${r.limitUsd ?? 150}/mo limit`
    if (r.kind === 'block-gpl-licenses' && (input.licenses || []).some(l => /\b(GPL|AGPL|SSPL)/i.test(l)))
      violated = `Policy ${r.id}: Restricted copyleft license detected in SBOM`

    if (violated) {
      if (r.effect === 'deny')
        denials.push(violated)
      else
        warnings.push(violated)
    }
  }

  return { allowed: denials.length === 0, denials, warnings }
}

// ---------------------------------------------------------------------------
// #455 External Secrets Manager 2-Way Sync Planner
// ---------------------------------------------------------------------------
export function planExternalSecretsSync(input: {
  provider: '1password' | 'doppler' | 'vault' | 'aws-secrets-manager' | 'infisical'
  localKeys: string[]
  remoteKeys: string[]
  direction: 'pull' | 'push' | 'two-way'
}): { provider: string, toPull: string[], toPush: string[], inSync: string[] } {
  const local = new Set(input.localKeys)
  const remote = new Set(input.remoteKeys)
  const toPull = input.direction === 'push' ? [] : [...remote].filter(k => !local.has(k)).sort()
  const toPush = input.direction === 'pull' ? [] : [...local].filter(k => !remote.has(k)).sort()
  const inSync = [...local].filter(k => remote.has(k)).sort()
  return { provider: input.provider, toPull, toPush, inSync }
}
