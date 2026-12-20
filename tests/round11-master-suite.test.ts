import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectLocalCredentialHealth, watchLocalCloudProfiles } from '../app/Desktop/local-discovery'
import { runAllTeamsFleetPollCycle } from '../app/Scheduler'
import { conditionalJsonResponse } from '../app/Services/Compat/CompatHttp'
import { convertCompetitorConfig } from '../app/Services/ConfigConverterService'
import {
  buildActiveActiveOriginPool,
  buildEnvironmentParityMatrix,
  buildPublicProjectStatusPage,
  buildTunnelWebhookReplayPlan,
  diffMultiCloudFirewallDrift,
  evaluateDeploymentCostPreFlight,
  listObjectStorageObjects,
  mintStorageStudioPresignedUrl,
  planPrEphemeralDbBranch,
} from '../app/Services/NextGenPaaSService'
import { computeWebhookBackoffMs, evaluateWebhookCircuitBreaker } from '../app/Services/WebhookService'
import { cachedPrepare, runSqliteMaintenanceCheckpoint } from '../app/Support/state-store'
import { buildLlmsTxt } from '../routes/api'

const TEST_DB = join(tmpdir(), `infrahq-round11-${Date.now()}.sqlite`)
let prevStateDb: string | undefined

beforeAll(() => {
  prevStateDb = process.env.INFRAHQ_STATE_DB
  process.env.INFRAHQ_STATE_DB = TEST_DB
  process.env.APP_ENV = 'test'
})

afterAll(() => {
  if (prevStateDb === undefined)
    delete process.env.INFRAHQ_STATE_DB
  else
    process.env.INFRAHQ_STATE_DB = prevStateDb
  for (const suffix of ['', '-wal', '-shm']) {
    if (existsSync(`${TEST_DB}${suffix}`))
      rmSync(`${TEST_DB}${suffix}`, { force: true })
  }
})

describe('Round 11: 20/20 Zero-CLS SSR Hydration, Full UI Wiring & Static Drift Gates', () => {
  it('enforces 20/20 (100%) SSR data-seed hydration across EVERY dashboard view (#991-#1000)', () => {
    const dir = join(process.cwd(), 'resources/views/dashboard')
    const views = readdirSync(dir).filter(f => f.endsWith('.stx')).sort()
    expect(views.length).toBeGreaterThanOrEqual(20)
    const missing: string[] = []
    for (const file of views) {
      const content = readFileSync(join(dir, file), 'utf8')
      if (!content.includes('data-seed='))
        missing.push(file)
    }
    expect(missing).toEqual([])
  })

  it('wires all major Round 10 & 11 backend APIs into dashboard views (#978-#990)', () => {
    const checks: Array<[string, string]> = [
      ['resources/views/dashboard/settings.stx', '/api/import/provider'],
      ['resources/views/dashboard/settings.stx', '/api/export/terraform'],
      ['resources/views/dashboard/settings.stx', '/api/clouds/credential-health'],
      ['resources/views/dashboard/deployments.stx', '/api/vapor/manifest/apply'],
      ['resources/views/dashboard/deployments.stx', '/api/ai/investigate-incident'],
      ['resources/views/dashboard/deployments.stx', '/api/hq/support-escalate'],
      ['resources/views/dashboard/deployments.stx', '/parity-matrix'],
      ['resources/views/dashboard/servers.stx', '/api/pantry/drift-audit'],
      ['resources/views/dashboard/servers.stx', '/api/backups/drill-plan'],
      ['resources/views/dashboard/servers.stx', '/api/security/firewall-drift'],
      ['resources/views/dashboard/servers.stx', '/api/ssh/recordings'],
      ['resources/views/dashboard/governance.stx', '/api/security/secret-scan'],
      ['resources/views/dashboard/governance.stx', '/api/security/waf-packs'],
      ['resources/views/dashboard/governance.stx', '/api/enterprise/sso'],
      ['resources/views/dashboard/governance.stx', '/api/compliance/evidence'],
      ['resources/views/dashboard/spend.stx', '/api/finops/arbitrage'],
      ['resources/views/dashboard/spend.stx', '/api/finops/anomaly-check'],
      ['resources/views/dashboard/spend.stx', '/api/finops/staging-sleep'],
      ['resources/views/dashboard/ai-gateway.stx', '/api/ai-gateway/guardrail'],
      ['resources/views/dashboard/ops.stx', '/api/ops/postmortem-draft'],
      ['resources/views/dashboard/ops.stx', '/api/ops/failover-drill'],
      ['resources/views/dashboard/audit.stx', 'tokenScopePreset'],
    ]
    for (const [file, needle] of checks) {
      const content = readFileSync(join(process.cwd(), file), 'utf8')
      expect(content).toContain(needle)
    }
  })

  it('passes automated OpenAPI & llms.txt drift gate across all compatibility layers (#1005, #1032)', () => {
    const llms = buildLlmsTxt()
    for (const expected of [
      '/api/openapi.json',
      '/api/cloud',
      '/api/cloud/openapi.json',
      '/api/vapor',
      '/api/forge/v1',
      '/api/vercel',
      '/api/netlify',
      '/api/events/stream',
      '/api/pantry/profiles',
      '/api/export/terraform',
      '/install.sh',
      '/healthz',
      '/readyz',
      '/metrics',
    ]) {
      expect(llms).toContain(expected)
    }
    const apiSrc = readFileSync(join(process.cwd(), 'routes/api.ts'), 'utf8')
    expect(apiSrc).toContain("'/forge/v1'")
    expect(apiSrc).toContain("'/vercel/v9/projects'")
    expect(apiSrc).toContain("'/netlify/api/v1/sites'")
    expect(apiSrc).toContain("'/events/stream'")
    expect(apiSrc).toContain("'/export/terraform'")
  })

  it('passes automated internal dashboard link audit with zero dead /dashboard/* links (#1029)', () => {
    const dashDir = join(process.cwd(), 'resources/views/dashboard')
    const validPages = new Set(
      readdirSync(dashDir)
        .filter(f => f.endsWith('.stx'))
        .map(f => (f === 'index.stx' ? '/dashboard' : `/dashboard/${f.replace(/\.stx$/, '')}`)),
    )
    const layoutContent = readFileSync(join(process.cwd(), 'resources/views/layouts/dashboard.stx'), 'utf8')
    for (const m of layoutContent.matchAll(/href="(\/dashboard(?:\/[a-z0-9-]+)?)"/g)) {
      if (m[1])
        expect(validPages.has(m[1])).toBe(true)
    }
  })
})

describe('Round 11: Next-Gen PaaS Engines, Kamal/Cloud Importer, Probes, ETag/304 & WAL Maintenance', () => {
  it('runs tunnel webhook replay, PR DB branching with PII anonymizer, origin pools, storage studio, firewall drift, parity matrix, status page & cost pre-flight (#1009-#1020)', () => {
    const replay = buildTunnelWebhookReplayPlan('tun-1', 'req-1', 'http://127.0.0.1:4000')
    expect(replay.replayCurl).toContain('127.0.0.1:4000')

    const branch = planPrEphemeralDbBranch({ parentDbName: 'app_prod', prNumber: 77, engine: 'postgres' })
    expect(branch.branchName).toBe('app_prod_pr_77')
    expect(branch.piiAnonymized).toBe(true)
    expect(branch.anonymizedPreviewSql).not.toContain('alice@prod.io')

    const pool = buildActiveActiveOriginPool({
      domain: 'edge.example.com',
      origins: [
        { id: 'hz', provider: 'hetzner', region: 'fsn1', host: 'eu.example.com', weight: 80, healthy: true },
        { id: 'aws', provider: 'aws', region: 'us-east-1', host: 'us.example.com', weight: 20, healthy: true },
      ],
    })
    expect(pool.healthyCount).toBe(2)
    expect(pool.caddySnippet).toContain('weighted_round_robin')

    const listing = listObjectStorageObjects({ provider: 'cloudflare-r2', bucket: 'my-bucket' })
    expect(listing.objects.length).toBeGreaterThanOrEqual(3)
    expect(mintStorageStudioPresignedUrl({ bucket: 'my-bucket', key: 'assets/app.js' }).url).toContain('my-bucket')

    const fw = diffMultiCloudFirewallDrift({
      serverName: 'db-box',
      provider: 'hetzner',
      desiredPorts: [22, 80, 443],
      liveOpenRules: [{ port: 22, cidr: '0.0.0.0/0' }, { port: 5432, cidr: '0.0.0.0/0' }],
    })
    expect(fw.drifted).toBe(true)
    expect(fw.exposedSensitive[0]?.port).toBe(5432)
    expect(fw.hardeningScript).toContain('ufw deny 5432/tcp')

    const matrix = buildEnvironmentParityMatrix('proj-infrahq-web')
    expect(matrix).not.toBeNull()
    expect(matrix!.columns.length).toBeGreaterThanOrEqual(1)

    const status = buildPublicProjectStatusPage('infrahq-web')
    expect(status.overallStatus).toBe('operational')
    expect(existsSync(join(process.cwd(), 'resources/views/status.stx'))).toBe(true)

    const preflight = evaluateDeploymentCostPreFlight({ provider: 'aws', instanceType: 'r8g.xlarge', includeNatGateway: true, currentMonthlySpendCents: 95_000 })
    expect(preflight.exceedsBudget).toBe(true)
    expect(preflight.warnings.some(w => w.includes('NAT Gateway'))).toBe(true)
  })

  it('converts Rails Kamal deploy.yml and laravel-cloud.yml, checks local credential health, ETag/304, webhook backoff, prepared statements & WAL checkpoint (#1003, #1015, #1021-#1026, #1030)', async () => {
    const kamal = convertCompetitorConfig('kamal', 'service: shop_rails\nenv:\n  clear:\n    RAILS_ENV: production\n')
    expect(kamal.detectedName).toBe('shop-rails')
    expect(kamal.warnings[0]).toContain('Kamal')

    const lcloud = convertCompetitorConfig('laravel-cloud', 'name: cloud-saas\nregion: fsn1\nAPP_ENV: production\n')
    expect(lcloud.detectedName).toBe('cloud-saas')
    expect(lcloud.detectedRegion).toBe('fsn1')

    const credHealth = inspectLocalCredentialHealth(join(tmpdir(), 'nonexistent-home-r11'))
    expect(credHealth.length).toBe(3)
    expect(credHealth.find(c => c.provider === 'aws')?.reauthCommand).toBe('aws sso login')

    const stopWatch = watchLocalCloudProfiles('team-default', join(tmpdir(), 'nonexistent-home-r11'))
    stopWatch()

    // Conditional ETag / 304 Not Modified (#1026)
    const first = conditionalJsonResponse({ headers: {} }, { hello: 'world' })
    expect(first.status).toBe(200)
    const etag = first.headers.get('etag') || ''
    expect(etag.length).toBeGreaterThan(4)
    const second = conditionalJsonResponse({ headers: { 'if-none-match': etag } }, { hello: 'world' })
    expect(second.status).toBe(304)

    // Webhook backoff & circuit breaker (#1003)
    expect(computeWebhookBackoffMs(1)).toBe(2000)
    expect(computeWebhookBackoffMs(4)).toBe(16000)
    const cb = evaluateWebhookCircuitBreaker(Array.from({ length: 10 }, () => ({ ok: false })))
    expect(cb.open).toBe(true)

    // Prepared statement cache & SQLite WAL maintenance (#1022, #1025)
    const s1 = cachedPrepare('SELECT 1 AS n')
    const s2 = cachedPrepare('SELECT 1 AS n')
    expect(s1).toBe(s2)
    const ck = runSqliteMaintenanceCheckpoint()
    expect(ck.ok).toBe(true)

    const sweep = await runAllTeamsFleetPollCycle()
    expect(sweep.maintenance.ok).toBe(true)

    // Production probes & SSE keepalive present in routes/round10.ts (#1002, #1008)
    const r10 = readFileSync(join(process.cwd(), 'routes/round10.ts'), 'utf8')
    expect(r10).toContain("route.get('/healthz'")
    expect(r10).toContain("route.get('/readyz'")
    expect(r10).toContain("route.get('/metrics'")
    expect(r10).toContain(': keepalive')
    expect(r10).toContain("route.get('/status/{slug}'")
  })
})
