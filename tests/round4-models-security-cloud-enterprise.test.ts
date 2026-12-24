import { describe, expect, it } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runMigrateVerifyModels } from '../app/Commands/MigrateVerifyModels'
import {
  buildSecurityHeaders,
  checkTieredRateLimit,
  GracefulShutdownController,
  guardJsonBody,
  lookupIdempotentResponse,
  resetRateLimitBuckets,
  storeIdempotentResponse,
  validateCsrfRequest,
} from '../app/Middleware/PlatformSecurityMiddleware'
import {
  acquireCronLease,
  buildPitrRestorePlan,
  buildRpxZeroDowntimeSwitchPlan,
  computePgTuneConfig,
  detectAffectedMonorepoProjects,
  evaluateCanaryHealthStep,
  getRemoteCacheArtifact,
  provisionHetznerServerLive,
  putRemoteCacheArtifact,
  releaseCronLease,
  renderInternalMeshDnsZone,
  selectOptimalRegion,
  signAwsSigV4Request,
  toggleCloudflareUnderAttackLive,
} from '../app/Services/CloudRuntimeEngineService'
import {
  analyzeSlowQueriesAndIndexes,
  buildPrCostAndMigrationComment,
  clusterLogPatterns,
  diffEnvironmentsSideBySide,
  evaluatePolicyAdmission,
  meterAndGuardAiGateway,
  planExternalSecretsSync,
  signMaintenanceBypassCookie,
  verifyMaintenanceBypassCookie,
} from '../app/Services/DevDatabaseAndAiService'
import { executeGuardedStudioQuery } from '../app/Services/DatabaseStudioService'
import {
  auditSbomLicenses,
  auditSshSessionRecording,
  buildChatOpsApprovalPayload,
  buildMcpOAuthProtectedResourceMetadata,
  buildMultiFrameworkOscalExport,
  buildScimOffboardingPlan,
  buildSignedRecoverabilityBadge,
  checkFido2StepUpRequirement,
  computeAgencyMarkupInvoice,
  computeCronNextRuns,
  estimateRegionCarbonFootprint,
  evaluateCustomRolePermission,
  generateGitHubOidcActionYaml,
  generateInfraHqTerraformHcl,
  gradeChaosGameDay,
  isIpAllowedByCidrList,
  planCompetitorMigration,
  SELF_HOSTED_MARKETPLACE_BLUEPRINTS,
  signStandardWebhookV2,
} from '../app/Services/EnterpriseAndEcosystemService'

const ownerCtx = {
  authenticated: true,
  userId: 'user-owner',
  teamId: 'team-default',
  actorEmail: 'owner@infrahq.org',
  role: 'owner' as const,
  scopes: ['*'],
  authMethod: 'local-dev' as const,
}

describe('Round 4 Model Migrations, Security Middleware, Disk Bugs, Cloud Runtime & Enterprise (#386-#485)', () => {
  it('verifies 100% auto-generated model-driven migrations with zero hand-written DDL (#386-#405)', async () => {
    const res = await runMigrateVerifyModels()
    expect(res.ok).toBe(true)
    expect(res.report.modelFiles).toBe(47)
    expect(res.report.sqliteMigrationFiles).toBe(47)
    expect(res.report.postgresMigrationFiles).toBe(47)
    expect(res.report.handWrittenFiles).toEqual([])
    expect(res.report.missingModelsInCorpus).toEqual([])
    expect(existsSync(join(process.cwd(), 'docs/architecture/schema.md'))).toBe(true)
  })

  it('verifies concrete disk bug fixes: zero Math.random, High posture filter, public MCP demo, dynamic sitemap/llms, docs & locales (#406-#418)', () => {
    const forgeSrc = readFileSync(join(process.cwd(), 'app/Services/ForgeServerService.ts'), 'utf8')
    const deploySrc = readFileSync(join(process.cwd(), 'app/Services/DeploymentEngineService.ts'), 'utf8')
    expect(forgeSrc).not.toContain('Math.random(')
    expect(deploySrc).not.toContain('Math.random(')

    const postureSrc = readFileSync(join(process.cwd(), 'resources/views/dashboard/posture.stx'), 'utf8')
    expect(postureSrc).toContain(`severityFilter.set('high')`)

    const indexSrc = readFileSync(join(process.cwd(), 'resources/views/index.stx'), 'utf8')
    expect(indexSrc).toContain('/api/public/mcp-demo')

    const spendSrc = readFileSync(join(process.cwd(), 'resources/views/dashboard/spend.stx'), 'utf8')
    expect(spendSrc).toContain('Unit Economics')
    expect(spendSrc).toContain('ARM64')

    expect(existsSync(join(process.cwd(), 'public/llms.txt'))).toBe(false)
    expect(existsSync(join(process.cwd(), 'public/sitemap.xml'))).toBe(false)

    for (const loc of ['en.yml', 'de.yml', 'fr.yml', 'es.yml', 'ja.yml']) {
      expect(existsSync(join(process.cwd(), 'locales', loc))).toBe(true)
    }
    expect(existsSync(join(process.cwd(), 'docs/getting-started.md'))).toBe(true)
    expect(existsSync(join(process.cwd(), 'docs/models-and-migrations.md'))).toBe(true)
  })

  it('enforces CSP nonce headers, CSRF, tiered rate limits, JSON depth guards, Idempotency-Key & graceful drain (#420-#425)', async () => {
    const headers = buildSecurityHeaders('nonce-abc')
    expect(headers['content-security-policy']).toContain(`'nonce-nonce-abc'`)
    expect(headers['cross-origin-opener-policy']).toBe('same-origin')

    expect(validateCsrfRequest({ method: 'POST', origin: 'https://evil.example', allowedOrigin: 'https://infrahq.org' }).ok).toBe(false)
    expect(validateCsrfRequest({ method: 'POST', origin: 'https://infrahq.org', allowedOrigin: 'https://infrahq.org', cookieToken: 'tok', headerToken: 'tok' }).ok).toBe(true)

    resetRateLimitBuckets()
    const rl = checkTieredRateLimit('auth', '127.0.0.1')
    expect(rl.ok).toBe(true)
    expect(rl.headers['ratelimit-limit']).toBe('20')

    const deepJson = `${'{"a":'.repeat(20)}1${'}'.repeat(20)}`
    expect(guardJsonBody(deepJson, { maxDepth: 10 }).ok).toBe(false)
    expect(guardJsonBody('{"ok":true}').ok).toBe(true)

    storeIdempotentResponse({
      teamId: 'team-default',
      routeKey: 'POST:/api/deployments',
      idempotencyKey: 'idem-test-1',
      statusCode: 201,
      body: { ok: true, id: 'dep-1' },
    })
    const hit = lookupIdempotentResponse('team-default', 'POST:/api/deployments', 'idem-test-1')
    expect(hit.hit).toBe(true)
    expect((hit.body as any).id).toBe('dep-1')

    const shutdown = new GracefulShutdownController()
    const res = await shutdown.track(async () => 'done')
    expect(res).toBe('done')
    const drained = await shutdown.drain(500)
    expect(drained.drained).toBe(true)
  })

  it('executes real cloud adapters, SigV4 signing, Turborepo Remote Cache, PITR, pgtune, monorepo graph & canary (#426-#445)', async () => {
    const hetz = await provisionHetznerServerLive({
      token: 'htz_live_test',
      name: 'eu-web-1',
      serverType: 'cax21',
      location: 'fsn1',
    }, async () => new Response(JSON.stringify({ server: { id: 901, public_net: { ipv4: { ip: '198.51.100.90' } } } }), { status: 201 }))
    expect(hetz.ok).toBe(true)
    expect(hetz.mode).toBe('live')
    expect(hetz.ipv4).toBe('198.51.100.90')

    const sigHeaders = signAwsSigV4Request({
      method: 'POST',
      url: 'https://ce.us-east-1.amazonaws.com/',
      region: 'us-east-1',
      service: 'ce',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'secret-example-key',
      body: '{}',
      amzDate: '20261218T120000Z',
    })
    expect(sigHeaders.authorization).toContain('AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/20261218/us-east-1/ce/aws4_request')

    const cf = await toggleCloudflareUnderAttackLive({ enabled: true })
    expect(cf.securityLevel).toBe('under_attack')

    const bytes = new TextEncoder().encode('turborepo-cached-artifact-payload')
    const put = putRemoteCacheArtifact('team-default', 'deadbeef12345678', bytes)
    expect(put.ok).toBe(true)
    const got = getRemoteCacheArtifact('team-default', 'deadbeef12345678')
    expect(got.hit).toBe(true)
    expect(new TextDecoder().decode(got.data)).toBe('turborepo-cached-artifact-payload')

    expect(buildRpxZeroDowntimeSwitchPlan({ domain: 'app.example.com', releaseSha: 'abc123', oldPort: 3600, newPort: 3610 }).rpxSnippet).toContain('drain_timeout')
    expect(buildPitrRestorePlan({ engine: 'sqlite', bucketUrl: 's3://b/db', targetTimestampIso: '2026-12-18T12:00:00Z', targetBranchName: 'pr-9' }).command).toContain('litestream restore')
    expect(computePgTuneConfig({ ramGb: 16, vcpus: 4, storage: 'nvme' }).shared_buffers).toBe('4096MB')

    const mono = detectAffectedMonorepoProjects({
      changedFiles: ['apps/web/index.ts'],
      projects: [{ id: 'web', rootDir: 'apps/web' }, { id: 'api', rootDir: 'apps/api' }],
    })
    expect(mono.affectedIds).toEqual(['web'])
    expect(mono.skippedIds).toEqual(['api'])

    expect(evaluateCanaryHealthStep({ currentPct: 5, errorRatePct: 0.2, p95LatencyMs: 80 }).nextPct).toBe(25)
    expect(evaluateCanaryHealthStep({ currentPct: 25, errorRatePct: 4.5, p95LatencyMs: 80 }).action).toBe('rollback')
    expect(renderInternalMeshDnsZone([{ serverName: 'db-primary', meshIp: '10.99.0.10' }])).toContain('db-primary.internal.infrahq.')

    expect(acquireCronLease('cron-1', 'node-a', 5000, 1000)).toBe(true)
    expect(acquireCronLease('cron-1', 'node-b', 5000, 2000)).toBe(false)
    releaseCronLease('cron-1', 'node-a')
    expect(acquireCronLease('cron-1', 'node-b', 5000, 2000)).toBe(true)

    expect(selectOptimalRegion({
      clientContinent: 'EU',
      regions: [
        { region: 'us-east-1', continent: 'NA', healthy: true, latencyMs: 120 },
        { region: 'fsn1', continent: 'EU', healthy: true, latencyMs: 18 },
      ],
    })?.region).toBe('fsn1')
  })

  it('runs Guarded DB Studio, Slow Query Advisor, Env Diff, Drain3 Clustering, AI FinOps Gateway & Policy Engine (#446-#455)', () => {
    const blocked = executeGuardedStudioQuery({ sql: 'DROP TABLE projects' }, ownerCtx)
    expect(blocked.ok).toBe(false)
    const okQ = executeGuardedStudioQuery({ sql: 'SELECT id, email, password_hash FROM app_users' }, ownerCtx)
    expect(okQ.ok).toBe(false)
    expect(executeGuardedStudioQuery({ sql: 'SELECT id, name FROM projects' }, ownerCtx).ok).toBe(true)

    const slow = analyzeSlowQueriesAndIndexes([{ sql: 'SELECT * FROM deployments WHERE project_id = ? AND status = ?', avgMs: 8, calls: 120 }])
    expect(slow[0]!.suspectedNPlusOne).toBe(true)
    expect(slow[0]!.recommendedIndexSql).toContain('CREATE INDEX CONCURRENTLY')

    const diff = diffEnvironmentsSideBySide({ teamId: 'team-default', projectId: 'proj-infrahq-web', leftEnvName: 'staging', rightEnvName: 'production' })
    expect(diff.left.name).toBe('staging')

    const prComment = buildPrCostAndMigrationComment({ prNumber: 42, previewUrl: 'https://pr-42.infrahq.org', monthlyDeltaUsd: 14 })
    expect(prComment).toContain('+$14/mo')

    const clusters = clusterLogPatterns([
      '2026-12-18T12:00:00Z ERROR user 550e8400-e29b-41d4-a716-446655440000 from 10.0.0.1 timeout 504',
      '2026-12-18T12:00:05Z ERROR user 110e8400-e29b-41d4-a716-446655440001 from 10.0.0.2 timeout 504',
    ])
    expect(clusters.length).toBe(1)
    expect(clusters[0]!.count).toBe(2)
    expect(clusters[0]!.isError).toBe(true)

    const aiOk = meterAndGuardAiGateway({ projectId: 'ai-proj-1', provider: 'anthropic', model: 'claude', inputTokens: 1000, outputTokens: 1000, monthlyHardCapCents: 10 })
    expect(aiOk.allowed).toBe(true)
    const aiBlock = meterAndGuardAiGateway({ projectId: 'ai-proj-1', provider: 'anthropic', model: 'claude', inputTokens: 50_000, outputTokens: 50_000, monthlyHardCapCents: 10 })
    expect(aiBlock.allowed).toBe(false)

    const cookie = signMaintenanceBypassCookie('proj-1', 'secret', Date.now() + 60_000)
    expect(verifyMaintenanceBypassCookie(cookie, 'proj-1', 'secret')).toBe(true)

    const pol = evaluatePolicyAdmission({
      rules: [{ id: 'r1', effect: 'deny', kind: 'require-eu-prod' }, { id: 'r2', effect: 'deny', kind: 'block-gpl-licenses' }],
      environment: 'production',
      region: 'us-east-1',
      licenses: ['MIT', 'AGPL-3.0'],
    })
    expect(pol.allowed).toBe(false)
    expect(pol.denials.length).toBe(2)

    const sync = planExternalSecretsSync({ provider: '1password', localKeys: ['A', 'B'], remoteKeys: ['B', 'C'], direction: 'two-way' })
    expect(sync.toPull).toEqual(['C'])
    expect(sync.toPush).toEqual(['A'])
  })

  it('runs Enterprise RBAC, FIDO2, CIDR, SSH Audit, OSCAL, Webhooks v2, 30-App Marketplace & Ecosystem helpers (#456-#485)', () => {
    expect(evaluateCustomRolePermission({ id: 'r1', name: 'prod-deployer', permissions: ['deploy.write'], environments: ['production'] }, 'deploy.write', { environment: 'production' })).toBe(true)
    expect(evaluateCustomRolePermission({ id: 'r1', name: 'prod-deployer', permissions: ['deploy.write'], environments: ['production'] }, 'deploy.write', { environment: 'staging' })).toBe(false)
    expect(buildScimOffboardingPlan('user@acme.com').slaSeconds).toBe(1)
    expect(checkFido2StepUpRequirement({ policyEnforced: true, action: 'prod.approve', hasFido2Assertion: false }).allowed).toBe(false)
    expect(isIpAllowedByCidrList('10.99.0.14', ['10.99.0.0/16'])).toBe(true)
    expect(isIpAllowedByCidrList('203.0.113.5', ['10.99.0.0/16'])).toBe(false)
    expect(auditSshSessionRecording(['ls -la', 'rm -rf /']).flagged).toBe(true)
    expect(auditSbomLicenses([{ name: 'pkg-a', license: 'MIT' }, { name: 'pkg-b', license: 'GPL-3.0' }]).ok).toBe(false)
    expect((buildMultiFrameworkOscalExport({ teamId: 't1', postureScore: 95, auditChainValid: true, auditEntries: 10, verifiedBackups: 3 })['assessment-results'] as any).frameworks.length).toBe(5)
    expect(signStandardWebhookV2('{}', 'sec')['webhook-signature']).toStartWith('v1,')
    expect(computeCronNextRuns('*/15 * * * *', 3).nextRunsIso.length).toBe(3)
    expect(SELF_HOSTED_MARKETPLACE_BLUEPRINTS.length).toBeGreaterThanOrEqual(30)
    expect(generateInfraHqTerraformHcl({ projectSlug: 'demo', provider: 'hetzner', region: 'fsn1' })).toContain('resource "infrahq_project"')
    expect(generateGitHubOidcActionYaml('demo')).toContain('id-token: write')
    expect((buildChatOpsApprovalPayload({ approvalId: 'a1', project: 'demo', branch: 'main', sha: '123', requestedBy: 'dev' }).blocks as any[]).length).toBe(2)
    expect(buildMcpOAuthProtectedResourceMetadata('https://infrahq.org').resource).toBe('https://infrahq.org/api/mcp')
    expect(planCompetitorMigration({ source: 'vercel', currentMonthlyUsd: 400, projectCount: 4 }).estimatedAnnualSavingsUsd).toBeGreaterThan(3000)
    expect(computeAgencyMarkupInvoice({ baseCloudCents: 10000, markupPct: 20, retainerCents: 5000 }).clientTotalCents).toBe(17000)
    expect(gradeChaosGameDay({ faultKind: 'kill-worker', recoverySeconds: 15, runbookAutoHealed: true }).grade).toBe('A')
    expect(estimateRegionCarbonFootprint('hel1', 4).greenRecommended).toBe(true)
    expect(buildSignedRecoverabilityBadge({ teamId: 't1', verifiedAtIso: '2026-12-18T00:00:00Z', rtoSeconds: 18, secret: 'k' }).signature.length).toBe(24)
  })
})
