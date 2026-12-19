import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import crypto from 'node:crypto'
import { globalShutdownController, secureJsonResponse } from '../app/Middleware/PlatformSecurityMiddleware'
import {
  anonymizePreviewDatabaseRows,
  attributeEgressByRoute,
  buildLockSafeMigrationSql,
  buildUnifiedWarRoomTimeline,
  buildWeeklyExecutiveDigest,
  buildWorkloadIdentityExchangePlan,
  buildWormAuditArchiveManifest,
  computeDoraMetrics,
  detectSpendAnomalyZScore,
  detectUnauthorizedCtCerts,
  diffCanaryShadowResponses,
  gradeEdgeProtocolPosture,
  linkIssuesToDeploymentTrace,
  planDualCredentialRotation,
  recommendReservedOrAuctionSavings,
  scanDanglingDnsRecords,
  scheduleFairShareBuilds,
  verifyWarmStandbyFailover,
} from '../app/Services/ReliabilityFinOpsMoatService'
import {
  applyGeneratedModelMigrations,
  listAppliedMigrations,
  rollbackLastMigrationBatch,
} from '../app/Support/model-schema-runner'
import { getStorageDialectInfo, runTenantScopedQuery } from '../app/Support/storage-dialect'
import { InfraHqClient, verifyStandardWebhookV2Signature } from '../packages/sdk/src/index'

const ROOT = process.cwd()

describe('Round 6: Live Wiring, Dual-Dialect Adapter, Migrations Ledger & MCP v2', () => {
  test('_migrations ledger records checksums, batches, and supports batch rollback', () => {
    const dir = mkdtempSync(join(tmpdir(), 'infrahq-r6-mig-'))
    const db = new Database(join(dir, 'test.sqlite'))
    try {
      applyGeneratedModelMigrations(db)
      const applied = listAppliedMigrations(db)
      expect(applied.length).toBeGreaterThanOrEqual(46)
      expect(applied[0]?.batch).toBe(1)
      expect(applied[0]?.checksum.length).toBe(16)

      // Idempotent second run should not duplicate ledger entries
      applyGeneratedModelMigrations(db)
      const afterSecond = listAppliedMigrations(db)
      expect(afterSecond.length).toBe(applied.length)

      // Insert a synthetic batch 2 migration and roll it back cleanly
      db.exec('CREATE TABLE IF NOT EXISTS _r6_temp_probe (id TEXT PRIMARY KEY)')
      db.query('INSERT INTO _migrations (filename, batch, checksum, applied_at) VALUES (?, ?, ?, ?)').run(
        '9999-create-_r6_temp_probe-table.sql',
        2,
        'deadbeefdeadbeef',
        new Date().toISOString(),
      )
      const rb = rollbackLastMigrationBatch(db)
      expect(rb.rolledBackBatch).toBe(2)
      expect(rb.removedFiles).toContain('9999-create-_r6_temp_probe-table.sql')
      expect(listAppliedMigrations(db).length).toBe(applied.length)
    }
    finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('storage-dialect adapter detects SQLite/Postgres and executes tenant-scoped SQLite queries', async () => {
    const info = getStorageDialectInfo()
    expect(['sqlite', 'postgres']).toContain(info.dialect)
    expect(typeof info.rlsSupported).toBe('boolean')

    const res = await runTenantScopedQuery<{ c: number }>('team-alpha', 'SELECT COUNT(*) as c FROM _migrations')
    expect(res.dialect).toBe('sqlite')
    expect(res.rows[0]?.c).toBeGreaterThanOrEqual(40)
  })

  test('PlatformSecurityMiddleware registers globally and attaches CSP + X-Request-Id headers', () => {
    const mwFile = readFileSync(join(ROOT, 'app/Middleware.ts'), 'utf8')
    expect(mwFile).toContain('PlatformSecurityMiddleware')
    expect(typeof globalShutdownController.isDraining).toBe('function')

    const res = secureJsonResponse({ ok: true, feature: 'round6' }, 201)
    expect(res.status).toBe(201)
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'")
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('x-request-id')).toBeTruthy()
  })

  test('MCP v2 exposes 20 tools in routes/api.ts and tracks self-telemetry', () => {
    const apiFile = readFileSync(join(ROOT, 'routes/api.ts'), 'utf8')
    const expectedTools = [
      'diff_environments',
      'query_db_studio',
      'provision_hq_service',
      'evaluate_policy',
      'cluster_logs',
      'compute_pgtune',
      'compare_carbon',
      'competitor_migrate_plan',
      'list_marketplace_blueprints',
    ]
    for (const name of expectedTools)
      expect(apiFile).toContain(name)
    expect(apiFile).toContain('mcp.tool_called')
  })

  test('@infrahq/sdk verifies Standard Webhooks v2 signatures and constructs typed client', async () => {
    const secret = 'whsec_infrahq_round6_test_secret_12345'
    const webhookId = 'msg_01JINFRAHQTEST'
    const timestamp = String(Math.floor(Date.now() / 1000))
    const body = JSON.stringify({ event: 'deploy.live', project: 'infrahq-web' })
    const sig = crypto.createHmac('sha256', secret).update(`${webhookId}.${timestamp}.${body}`).digest('base64')

    const valid = verifyStandardWebhookV2Signature({
      rawBody: body,
      secret,
      webhookId,
      webhookTimestamp: timestamp,
      webhookSignature: `v1,${sig}`,
    })
    expect(valid).toBe(true)

    const tampered = verifyStandardWebhookV2Signature({
      rawBody: `${body} `,
      secret,
      webhookId,
      webhookTimestamp: timestamp,
      webhookSignature: `v1,${sig}`,
    })
    expect(tampered).toBe(false)

    const client = new InfraHqClient({
      baseUrl: 'https://infrahq.org',
      apiKey: 'ihq_pat_test',
      fetchImpl: (async () => new Response(JSON.stringify({ ok: true, count: 30, data: [] }), { status: 200 })) as unknown as typeof fetch,
    })
    const bps = await client.listMarketplaceBlueprints()
    expect(bps.count).toBe(30)
  })
})

describe('Round 6: Dashboard UIs, Packaging Artifacts, CLI & Native Desktop/Mobile Polish', () => {
  test('all 5 new dashboard views, migration tool, compare pages, and packaging artifacts exist', () => {
    const requiredFiles = [
      'resources/views/dashboard/studio.stx',
      'resources/views/dashboard/marketplace.stx',
      'resources/views/dashboard/governance.stx',
      'resources/views/dashboard/ai-gateway.stx',
      'resources/views/dashboard/agency.stx',
      'resources/views/tools/migrate.stx',
      'resources/views/compare/railway.stx',
      'resources/views/compare/coolify.stx',
      'resources/views/compare/render.stx',
      'resources/views/compare/fly-io.stx',
      'resources/components/InfraSparkline.stx',
      'resources/components/HqAppSwitcher.stx',
      'resources/native/desktop/TrayPopover.stx',
      'Dockerfile',
      'docker-compose.yml',
      'scripts/install.sh',
      'scripts/build-standalone.ts',
      'scripts/synthetic-canary.ts',
      'deploy/helm/infrahq/Chart.yaml',
      'deploy/helm/infrahq/values.yaml',
      'deploy/helm/infrahq/templates/deployment.yaml',
      'deploy/homebrew/infrahq.rb',
      'deploy/podman/infrahq.container',
      'deploy/ci/gitlab-ci.yml',
      '.github/workflows/release.yml',
      'packages/sdk/package.json',
      'packages/sdk/src/index.ts',
      'packages/github-action/action.yml',
      'packages/vscode-extension/package.json',
      'packages/vscode-extension/src/extension.ts',
      'packages/terraform-provider/schema.json',
      'public/schemas/infrahq.schema.json',
      'app/Commands/InfraTui.ts',
      'app/Commands/InfraUpgrade.ts',
      'app/Commands/MakeBlueprint.ts',
      'docs/self-hosting-zero-port.md',
      'docs/security.md',
    ]
    for (const rel of requiredFiles)
      expect(existsSync(join(ROOT, rel))).toBe(true)

    const schemaJson = JSON.parse(readFileSync(join(ROOT, 'public/schemas/infrahq.schema.json'), 'utf8'))
    expect(schemaJson.$schema).toContain('json-schema.org')
    expect(schemaJson.properties).toBeTruthy()
  })

  test('native desktop Settings & Main views and mobile infra-client include Round 6 polish', () => {
    const mainStx = readFileSync(join(ROOT, 'resources/native/desktop/Main.stx'), 'utf8')
    expect(mainStx).toContain('infraFetch(')
    expect(mainStx).not.toContain("fetch('/api/")

    const settingsStx = readFileSync(join(ROOT, 'resources/native/desktop/Settings.stx'), 'utf8')
    expect(settingsStx).toContain('Browser Sign-In')
    expect(settingsStx).toContain('infrahq://pair?code=')
    expect(settingsStx).toContain('Touch ID Gate')

    const clientTs = readFileSync(join(ROOT, 'resources/native/infra-client.ts'), 'utf8')
    expect(clientTs).toContain('enqueueOfflineMutation')
    expect(clientTs).toContain('flushOfflineMutations')
    expect(clientTs).toContain('getMobileThemeMode')
    expect(clientTs).toContain('getLockTimeoutMinutes')
  })
})

describe('Round 6: Reliability, FinOps, Security & Engineering Intelligence Moats (#666-#683)', () => {
  test('#666 lock-safe Postgres migration rewriter injects lock_timeout, CONCURRENTLY, and NOT VALID', () => {
    const res = buildLockSafeMigrationSql(`
      CREATE INDEX idx_users_email ON users (email);
      ALTER TABLE orders ADD CONSTRAINT fk_orders_user FOREIGN KEY (user_id) REFERENCES users(id);
      ALTER TABLE orders ALTER COLUMN amount TYPE bigint;
    `)
    expect(res.safeSql).toContain("SET lock_timeout = '3000ms';")
    expect(res.safeSql).toContain('CREATE INDEX CONCURRENTLY idx_users_email')
    expect(res.safeSql).toContain('NOT VALID;')
    expect(res.rewrites.length).toBeGreaterThanOrEqual(2)
    expect(res.warnings.length).toBe(1)
  })

  test('#667 preview DB PII anonymizer deterministically masks emails, names, phones, and IPs', () => {
    const raw = [
      { id: 1, email: 'alice@company.com', full_name: 'Alice Doe', phone: '+1-415-555-9999', client_ip: '203.0.113.42', plan: 'pro' },
    ]
    const out = anonymizePreviewDatabaseRows(raw)
    expect(out.maskedColumns.sort()).toEqual(['client_ip', 'email', 'full_name', 'phone'])
    expect(out.rows[0]?.email).toMatch(/@preview\.infrahq\.local$/)
    expect(out.rows[0]?.email).not.toContain('alice')
    expect(out.rows[0]?.plan).toBe('pro')
  })

  test('#668-#670 FinOps Z-score anomaly, arbitrage recommender, and route egress attribution', () => {
    const normal = detectSpendAnomalyZScore([100, 102, 99, 101, 98, 100, 103], 101)
    expect(normal.isAnomaly).toBe(false)
    expect(normal.severity).toBe('normal')

    const spike = detectSpendAnomalyZScore([100, 102, 99, 101, 98, 100, 103], 240)
    expect(spike.isAnomaly).toBe(true)
    expect(spike.severity).toBe('critical')
    expect(spike.zScore).toBeGreaterThan(3)

    const arb = recommendReservedOrAuctionSavings([
      { id: 'n1', provider: 'hetzner', vcpus: 8, ramGb: 32, monthlyUsd: 120, avgCpuPercent: 12, stateless: true },
      { id: 'n2', provider: 'aws', vcpus: 4, ramGb: 16, monthlyUsd: 160, avgCpuPercent: 55, stateless: true },
      { id: 'n3', provider: 'aws', vcpus: 4, ramGb: 16, monthlyUsd: 140, avgCpuPercent: 60, stateless: false },
    ])
    expect(arb.recommendations[0]?.strategy).toBe('rightsize-down')
    expect(arb.recommendations[1]?.strategy).toBe('spot-preemptible')
    expect(arb.recommendations[2]?.strategy).toBe('reserved-1yr')
    expect(arb.totalAnnualSavingsUsd).toBeGreaterThan(1500)

    const egress = attributeEgressByRoute([
      { route: '/api/export', bytesTransferred: 10 * 1024 ** 3, requests: 500, cacheHitRatio: 0.1 },
      { route: '/assets/*', bytesTransferred: 2 * 1024 ** 3, requests: 10000, cacheHitRatio: 0.95 },
    ])
    expect(egress.routes[0]?.route).toBe('/api/export')
    expect(egress.totalGb).toBe(12)
    expect(egress.routes[0]?.savingsWithEdgeCacheUsd).toBeGreaterThan(0.5)
  })

  test('#671-#675 CT log monitor, dangling DNS scanner, SPIFFE WIF, dual rotation, and HTTP/3 grader', () => {
    const ct = detectUnauthorizedCtCerts({
      allowedIssuers: ["Let's Encrypt", 'ZeroSSL'],
      observedCerts: [
        { domain: 'infrahq.org', issuer: "Let's Encrypt R3", serialNumber: '01', notBeforeIso: '2026-12-01T00:00:00Z' },
        { domain: 'api.infrahq.org', issuer: 'Rogue CA Ltd', serialNumber: '02', notBeforeIso: '2026-12-10T00:00:00Z' },
      ],
    })
    expect(ct.riskLevel).toBe('alert')
    expect(ct.unauthorized.length).toBe(1)

    const dns = scanDanglingDnsRecords([
      { host: 'docs.infrahq.org', type: 'CNAME', target: 'infrahq.github.io', resolvesActive: false },
      { host: 'www.infrahq.org', type: 'CNAME', target: 'edge.infrahq.org', resolvesActive: true },
    ])
    expect(dns.vulnerable.length).toBe(1)
    expect(dns.vulnerable[0]?.provider).toBe('GitHub Pages')
    expect(dns.vulnerable[0]?.severity).toBe('critical')

    const wif = buildWorkloadIdentityExchangePlan({
      teamSlug: 'core',
      projectSlug: 'infrahq',
      environment: 'production',
      targetCloud: 'aws',
    })
    expect(wif.staticSecretsRequired).toBe(false)
    expect(wif.spiffeId).toContain('spiffe://infrahq.org/')

    const rot = planDualCredentialRotation({ resourceId: 'pg-main-01', engine: 'postgres', graceWindowMinutes: 45 })
    expect(rot.phases.length).toBe(4)
    expect(rot.nextUsername.startsWith('ihq_')).toBe(true)

    const grade = gradeEdgeProtocolPosture({
      http3Enabled: true,
      tlsVersion: '1.3',
      brotliEnabled: true,
      zstdEnabled: true,
      hstsPreload: true,
      ocspStapling: true,
    })
    expect(grade.score).toBe(100)
    expect(grade.grade).toBe('A+')
  })

  test('#676-#683 canary shadow diff, fair-share queue, WORM audit, warm standby, war room, digest, DORA, and issue trace', () => {
    const diff = diffCanaryShadowResponses([
      { path: '/api/fleet', liveStatus: 200, canaryStatus: 200, liveLatencyMs: 22, canaryLatencyMs: 24, bodyMatch: true },
      { path: '/api/health', liveStatus: 200, canaryStatus: 200, liveLatencyMs: 5, canaryLatencyMs: 6, bodyMatch: true },
    ])
    expect(diff.safeToPromote).toBe(true)
    expect(diff.parityPercent).toBe(100)

    const scheduled = scheduleFairShareBuilds([
      { id: 'a1', teamId: 'team-a', priority: 'preview', enqueuedAtMs: 1 },
      { id: 'a2', teamId: 'team-a', priority: 'preview', enqueuedAtMs: 2 },
      { id: 'b1', teamId: 'team-b', priority: 'preview', enqueuedAtMs: 3 },
      { id: 'h1', teamId: 'team-b', priority: 'hotfix', enqueuedAtMs: 4 },
    ])
    expect(scheduled[0]?.id).toBe('h1')
    expect(scheduled[1]?.teamId).toBe('team-a')
    expect(scheduled[2]?.teamId).toBe('team-b')

    const worm = buildWormAuditArchiveManifest({
      teamId: 'team-1',
      entries: [{ id: 'e1', action: 'deploy.promote', createdAt: '2026-12-18T00:00:00Z', hash: 'abc123' }],
    })
    expect(worm.objectLockMode).toBe('COMPLIANCE')
    expect(worm.manifestSha256.length).toBe(64)

    const dr = verifyWarmStandbyFailover({
      primaryRegion: 'fsn1',
      standbyRegion: 'hel1',
      replicationLagMs: 420,
      standbyHealthy: true,
      dnsTtlSeconds: 30,
    })
    expect(dr.ready).toBe(true)
    expect(dr.estimatedRtoSeconds).toBe(45)

    const war = buildUnifiedWarRoomTimeline([
      { timestampIso: '2026-12-18T12:05:00Z', source: 'bughq', severity: 'critical', title: 'Checkout 500s', detail: 'Null pointer' },
      { timestampIso: '2026-12-18T12:00:00Z', source: 'infrahq-deploy', severity: 'info', title: 'Release v2.4.1', detail: 'sha 99aabb' },
    ])
    expect(war.likelyRootCauseDeploy?.title).toBe('Release v2.4.1')
    expect(war.criticalCount).toBe(1)

    const digest = buildWeeklyExecutiveDigest({
      teamName: 'InfraHQ Core',
      deploymentsCount: 28,
      uptimePercent: 99.99,
      weeklySpendUsd: 412,
      previousWeekSpendUsd: 450,
      openCriticalIncidents: 0,
      verifiedBackups: 14,
      postureScore: 98,
    })
    expect(digest.spendDeltaPct).toBeLessThan(0)
    expect(digest.markdown).toContain('InfraHQ Core')

    const dora = computeDoraMetrics([
      { id: 'd1', commitTimestampIso: '2026-12-18T10:00:00Z', deployedTimestampIso: '2026-12-18T10:15:00Z', failed: false },
      { id: 'd2', commitTimestampIso: '2026-12-18T11:00:00Z', deployedTimestampIso: '2026-12-18T11:20:00Z', failed: false },
    ], 1)
    expect(dora.tier).toBe('Elite')
    expect(dora.changeFailureRatePercent).toBe(0)

    const trace = linkIssuesToDeploymentTrace({
      commitMessages: ['fix(api): handle empty token INF-402 and closes #88'],
      deploymentId: 'dep-900',
      releaseVersion: 'v2.4.1',
    })
    expect(trace.linkedIssues).toEqual(['INF-402', '#88'])
    expect(trace.traceLinks.bughqReleaseUrl).toContain('v2.4.1')
  })
})
