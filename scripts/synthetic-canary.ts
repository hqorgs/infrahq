#!/usr/bin/env bun
/**
 * Synthetic Canary Verification Script (#684)
 *
 * Exercises InfraHQ's core control-plane invariants in-process (or against a live
 * INFRAHQ_BASE_URL if provided) to verify migrations ledger, storage dialect,
 * security headers, SQL Studio guard, DORA metrics, War Room timeline, FinOps
 * anomaly detection, and dangling DNS scanning.
 *
 * Usage:
 *   bun run scripts/synthetic-canary.ts
 *   INFRAHQ_BASE_URL=https://infrahq.org bun run scripts/synthetic-canary.ts
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from 'bun:sqlite'
import { secureJsonResponse } from '../app/Middleware/PlatformSecurityMiddleware'
import { executeGuardedStudioQuery } from '../app/Services/DevDatabaseAndAiService'
import {
  buildUnifiedWarRoomTimeline,
  computeDoraMetrics,
  detectSpendAnomalyZScore,
  scanDanglingDnsRecords,
} from '../app/Services/ReliabilityFinOpsMoatService'
import { applyGeneratedModelMigrations, listAppliedMigrations } from '../app/Support/model-schema-runner'
import { getStorageDialectInfo } from '../app/Support/storage-dialect'

interface CanaryCheck {
  name: string
  passed: boolean
  latencyMs: number
  detail: string
}

async function runCheck(name: string, fn: () => Promise<string> | string): Promise<CanaryCheck> {
  const t0 = performance.now()
  try {
    const detail = await fn()
    return { name, passed: true, latencyMs: Number((performance.now() - t0).toFixed(2)), detail }
  }
  catch (err) {
    return {
      name,
      passed: false,
      latencyMs: Number((performance.now() - t0).toFixed(2)),
      detail: err instanceof Error ? err.message : String(err),
    }
  }
}

async function main(): Promise<void> {
  const checks: CanaryCheck[] = []

  checks.push(await runCheck('security-headers-envelope', () => {
    const res = secureJsonResponse({ ok: true })
    const csp = res.headers.get('content-security-policy') || ''
    const reqId = res.headers.get('x-request-id') || ''
    if (!csp.includes('default-src') || !reqId)
      throw new Error('Missing CSP or X-Request-Id header on secureJsonResponse')
    return `CSP + X-Request-Id (${reqId.slice(0, 8)}...) present`
  }))

  checks.push(await runCheck('migrations-ledger-bootstrap', () => {
    const dir = mkdtempSync(join(tmpdir(), 'infrahq-canary-'))
    const db = new Database(join(dir, 'canary.sqlite'))
    try {
      applyGeneratedModelMigrations(db)
      const applied = listAppliedMigrations(db)
      if (applied.length < 40)
        throw new Error(`Expected >= 40 applied migrations, found ${applied.length}`)
      return `${applied.length} model migrations applied and recorded in _migrations`
    }
    finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }))

  checks.push(await runCheck('storage-dialect-detection', () => {
    const info = getStorageDialectInfo()
    return `dialect=${info.dialect} rlsSupported=${info.rlsSupported}`
  }))

  checks.push(await runCheck('sql-studio-write-guard', () => {
    const res = executeGuardedStudioQuery(
      { sql: 'DROP TABLE servers;' },
      { authenticated: true, userId: 'canary', teamId: 'team-canary', actorEmail: 'canary@infrahq.org', role: 'viewer', scopes: ['inventory.view'], authMethod: 'local-dev' },
    )
    if (res.ok)
      throw new Error('SQL Studio failed to reject DROP TABLE statement')
    return 'Read-only SQL guard blocked destructive DROP TABLE'
  }))

  checks.push(await runCheck('moat-engines-sanity', () => {
    const dora = computeDoraMetrics([
      { id: 'd1', commitTimestampIso: '2026-12-18T10:00:00Z', deployedTimestampIso: '2026-12-18T10:12:00Z', failed: false },
    ], 1)
    const anomaly = detectSpendAnomalyZScore([100, 102, 98, 101, 99], 260)
    const dns = scanDanglingDnsRecords([
      { host: 'old.infrahq.org', type: 'CNAME', target: 'dead-bucket.s3.amazonaws.com', resolvesActive: false },
    ])
    const war = buildUnifiedWarRoomTimeline([
      { timestampIso: '2026-12-18T10:00:00Z', source: 'infrahq-deploy', severity: 'info', title: 'Deploy #42', detail: 'sha abc123' },
      { timestampIso: '2026-12-18T10:03:00Z', source: 'bughq', severity: 'critical', title: '500 Spike', detail: 'TypeError in checkout' },
    ])
    if (dora.tier !== 'Elite' || !anomaly.isAnomaly || dns.vulnerable.length !== 1 || !war.likelyRootCauseDeploy)
      throw new Error('Moat engine invariant mismatch')
    return `DORA=${dora.tier} anomalyZ=${anomaly.zScore} danglingDns=${dns.vulnerable.length} rootCause=${war.likelyRootCauseDeploy.title}`
  }))

  const liveUrl = process.env.INFRAHQ_BASE_URL?.trim()
  if (liveUrl) {
    checks.push(await runCheck('live-http-health', async () => {
      const res = await fetch(`${liveUrl.replace(/\/+$/, '')}/api/health`)
      if (!res.ok)
        throw new Error(`HTTP ${res.status} from ${liveUrl}/api/health`)
      return `HTTP ${res.status} OK from ${liveUrl}`
    }))
  }

  const failed = checks.filter(c => !c.passed)
  const report = {
    ok: failed.length === 0,
    timestampIso: new Date().toISOString(),
    passedCount: checks.length - failed.length,
    failedCount: failed.length,
    checks,
  }
  console.log(JSON.stringify(report, null, 2))
  if (failed.length > 0)
    process.exit(1)
}

void main()
