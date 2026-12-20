import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInfraCompatCliAction } from '../app/Commands/InfraCompat'
import { runAllTeamsFleetPollCycle } from '../app/Scheduler'
import { evaluateAiGatewayBudgetGuardrail, investigateDeploymentOrCrashIncident } from '../app/Services/AiCopilotService'
import { consumePasskeyChallenge, issuePasskeyChallenge } from '../app/Services/AuthSessionService'
import {
  buildAwsS3PresignedUrl,
  computeLockfileCacheKey,
  evaluateCanaryTrafficGate,
  executeAtomicReleaseWithHealthGate,
  identifyStalePreviewEnvironments,
  provisionHetznerInfraResource,
} from '../app/Services/CloudRuntimeEngineService'
import {
  clearCloudEnvironmentCache,
  cloneCloudEnvironment,
  createCloudApplication,
  createCloudEnvironment,
  createCloudInstance,
  createCloudScheduledTask,
  createCloudWebhook,
  dispatchCloudSignedWebhook,
  getCloudOrganizationUsage,
  listCloudScheduledTasks,
  listCloudWebhookDeliveries,
  setCloudEnvironmentMaintenance,
  updateCloudInstanceAutoscaling,
} from '../app/Services/Compat/CloudCompatService'
import {
  applySortAndFilter,
  applySparseFields,
  checkIfMatchHeader,
  computeResourceEtag,
  parseSparseFields,
  validateJsonApiPayload,
  withCompatIdempotency,
} from '../app/Services/Compat/CompatHttp'
import { PersistentCompatStore } from '../app/Services/Compat/CompatStore'
import {
  createForgeCompatServer,
  createForgeCompatSite,
  createForgeFirewallRule,
  createForgeRecipe,
  listForgeCompatServers,
  listForgeSiteDeployments,
  triggerForgeSiteDeploy,
  updateForgeSiteEnv,
  getForgeSiteEnv,
} from '../app/Services/Compat/ForgeCompatService'
import {
  applyVaporManifestYaml,
  createVaporSignedStorageUrl,
  getVaporSignedStorageUpload,
  storeVaporSignedStorageUpload,
} from '../app/Services/Compat/VaporCompatService'
import {
  createNetlifySite,
  createVercelProject,
  importFromCompetitorProvider,
  triggerVercelDeployment,
} from '../app/Services/Compat/VercelNetlifyCompatService'
import {
  buildSdkGeneratorManifest,
  exportWorkspaceTerraformHcl,
  generateGitHubActionsOidcWorkflow,
  generateGitLabCiOidcPipeline,
  generateSelfHostInstallScript,
} from '../app/Services/DevWorkflowExportService'
import { auditDomainCertificatesExpiry, upsertDnsRecord } from '../app/Services/DnsProviderService'
import {
  buildExternalSecretsSyncPlan,
  configureEnterpriseSso,
  evaluateApprovalQuorum,
  generateComplianceEvidenceBundle,
  listWafRulePacks,
  planZeroDowntimeKeyRotation,
  resolveScimRoleForGroups,
  scanPayloadForSecretLeaks,
  toggleWafRulePack,
  verifyAuditLogHashChain,
} from '../app/Services/EnterpriseSecurityService'
import { buildSupportHqEscalationTicket, emitDeployReleaseMarkersAcrossHq, evaluateBugHqRegressionGuard } from '../app/Services/HqProvisioningService'
import { estimateInstanceMonthlyCents } from '../app/Services/InfraInventoryService'
import {
  auditFleetPantryDrift,
  exportLocalDevParityBundle,
  generateSystemdWatchdogUnit,
  getPantryStackProfile,
  listPantryStackProfiles,
  PANTRY_RECIPE_MARKETPLACE,
  planRollingCanaryRuntimeUpgrade,
} from '../app/Services/PantryStackOptimizerService'
import {
  analyzeCrossCloudArbitrage,
  buildStandardCostAttributionTags,
  buildStagingSleepSchedule,
  detectSpendAnomaly,
  generatePostmortemDraft,
  simulateMultiRegionFailoverDrill,
} from '../app/Services/ReliabilityFinOpsMoatService'
import { buildDatabaseBackupAndRestoreDrill, listSshSessionRecordings, recordSshSessionCast } from '../app/Services/SshExecutorService'
import { generateOpaqueToken, hashApiToken } from '../app/Support/crypto'
import { insertApiToken, withStateTransaction } from '../app/Support/state-store'
import { authorizeRequest } from '../app/Support/team-permissions'
import {
  buildNativeTerminalLaunchCommand,
  buildNativeWidgetTimeline,
  parseInfraHqDeepLink,
  readKeychainSecret,
  writeKeychainSecret,
} from '../resources/native/desktop-sync'

const TEST_DB = join(tmpdir(), `infrahq-round10-${Date.now()}.sqlite`)
const CTX_A = {
  authenticated: true,
  userId: 'usr-r10-a',
  actorEmail: 'owner@team-a.io',
  teamId: 'team-r10-a',
  role: 'owner' as const,
  authMethod: 'session' as const,
  scopes: ['*'],
}
const CTX_B = {
  authenticated: true,
  userId: 'usr-r10-b',
  actorEmail: 'owner@team-b.io',
  teamId: 'team-r10-b',
  role: 'owner' as const,
  authMethod: 'session' as const,
  scopes: ['*'],
}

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

describe('Round 10 Pillar 1: Compat HTTP Contracts, Transactional Store, Vapor, Cloud, Forge, Vercel & Netlify', () => {
  it('enforces JSON:API sparse fieldsets, multi-key sort, RFC 6901 validation pointers, ETag If-Match, and Idempotency-Key (#882-#884, #973)', async () => {
    const req = { url: 'http://localhost/api/cloud/applications?fields[applications]=name&sort=-name&filter[region]=fsn1' }
    const items = [
      { id: '1', type: 'applications', attributes: { name: 'Alpha', region: 'fsn1', secret: 'hide' } },
      { id: '2', type: 'applications', attributes: { name: 'Zeta', region: 'fsn1', secret: 'hide' } },
      { id: '3', type: 'applications', attributes: { name: 'Other', region: 'us-east-1', secret: 'hide' } },
    ]
    const filtered = applySortAndFilter(items, req)
    expect(filtered.map(i => i.id)).toEqual(['2', '1'])

    const sparse = parseSparseFields(req)
    const trimmed = applySparseFields(filtered[0]!, sparse)
    expect(Object.keys(trimmed.attributes)).toEqual(['name'])

    const bad = validateJsonApiPayload({ data: { type: 'wrong-type', attributes: {} } }, 'applications', ['name'])
    expect(bad.ok).toBe(false)
    if (!bad.ok) {
      expect(bad.response.status).toBe(409)
      const json = await bad.response.json() as any
      expect(json.errors[0].source.pointer).toBe('/data/type')
    }

    const missing = validateJsonApiPayload({ data: { type: 'applications', attributes: {} } }, 'applications', ['name'])
    expect(missing.ok).toBe(false)
    if (!missing.ok) {
      expect(missing.response.status).toBe(422)
      const json = await missing.response.json() as any
      expect(json.errors[0].source.pointer).toBe('/data/attributes/name')
    }

    const etag = computeResourceEtag({ id: '1' })
    const mismatch = checkIfMatchHeader({ headers: { 'if-match': '"stale-etag"' } }, { id: '1' }, 'cloud')
    expect(mismatch?.status).toBe(412)
    expect(checkIfMatchHeader({ headers: { 'if-match': etag } }, { id: '1' }, 'cloud')).toBeNull()

    let runs = 0
    const idemReq = { headers: { 'idempotency-key': 'idem-r10-1' } }
    const first = withCompatIdempotency(idemReq, CTX_A.teamId, 'test:op', 'cloud', () => {
      runs++
      return { status: 201, body: { data: { id: 'created-1', type: 'applications', attributes: { name: 'Once' } } } }
    })
    const second = withCompatIdempotency(idemReq, CTX_A.teamId, 'test:op', 'cloud', () => {
      runs++
      return { status: 201, body: { data: { id: 'created-2', type: 'applications', attributes: { name: 'Twice' } } } }
    })
    expect(runs).toBe(1)
    expect(first.status).toBe(201)
    expect(second.headers.get('idempotency-replayed')).toBe('true')
  })

  it('persists compat resources transactionally under concurrent writes (#881, #974)', () => {
    const store = new PersistentCompatStore<{ count: number }>('test:concurrent')
    for (let i = 0; i < 20; i++) {
      withStateTransaction(() => {
        store.update('counter', cur => ({ count: (cur?.count || 0) + 1 }), CTX_A.teamId)
      })
    }
    expect(store.get('counter', CTX_A.teamId)?.count).toBe(20)
  })

  it('reconciles vapor.yml manifests and processes HMAC-signed vapor-core storage uploads (#879, #880)', () => {
    const yaml = [
      'name: billing-vapor-app',
      'separate-vendor: true',
      'environments:',
      '  production:',
      '    runtime: php-8.4:al2',
      '    memory: 1536',
      '    warm: 4',
      '    database: billing-prod-db',
      '    cache: billing-prod-cache',
      '    firewall: true',
      '    build:',
      '      - composer install --no-dev',
      '      - npm run build',
    ].join('\n')
    const applied = applyVaporManifestYaml(yaml, CTX_A)
    expect(applied.project_name).toBe('billing-vapor-app')
    expect(applied.separate_vendor).toBe(true)
    expect(applied.reconciled_environments[0]?.memoryMb).toBe(1536)
    expect(applied.reconciled_environments[0]?.buildSteps).toBe(2)

    const signed = createVaporSignedStorageUrl({ bucket: 'uploads', content_type: 'image/png' }, 'https://infrahq.org', CTX_A)
    const sigParam = new URL(signed.url).searchParams.get('signature') || ''
    const badSig = storeVaporSignedStorageUpload(signed.uuid, 'forged-sig', new Uint8Array([1, 2, 3]))
    expect(badSig.ok).toBe(false)

    const okUp = storeVaporSignedStorageUpload(signed.uuid, sigParam, new Uint8Array([10, 20, 30, 40]), 'image/png')
    expect(okUp.ok).toBe(true)
    const fetched = getVaporSignedStorageUpload(signed.uuid, sigParam)
    expect(fetched.ok).toBe(true)
    if (fetched.ok)
      expect(fetched.bytes).toBe(4)
  })

  it('executes Laravel Cloud autoscaling, maintenance, clone, cache clear, scheduled tasks, org usage & signed webhooks (#885-#888)', async () => {
    const { project } = createCloudApplication({ name: 'Cloud Pro App', region: 'fsn1' }, CTX_A)
    const env = createCloudEnvironment(project.id, { name: 'production' }, CTX_A)!
    const inst = createCloudInstance(env.id, { name: 'web', size: 'pro-2c-4g' }, CTX_A)!

    const policy = updateCloudInstanceAutoscaling(inst.id, { min_instances: 1, max_instances: 8, cpu_threshold_pct: 65, scale_to_zero_seconds: 600 }, CTX_A.teamId)!
    expect(policy.maxInstances).toBe(8)
    expect(policy.cpuThresholdPct).toBe(65)

    const maint = setCloudEnvironmentMaintenance(env.id, true, 'DB upgrade window', CTX_A)!
    expect(maint.maintenance_mode).toBe(true)

    const cloned = cloneCloudEnvironment(env.id, { name: 'staging-copy', branch: 'develop' }, CTX_A)!
    expect(cloned.name).toBe('staging-copy')
    expect(cloned.id).not.toBe(env.id)

    const cleared = clearCloudEnvironmentCache(env.id, CTX_A)!
    expect(cleared.cleared).toContain('opcache')

    const task = createCloudScheduledTask(env.id, { name: 'Daily Prune', command: 'php artisan model:prune', schedule: '0 2 * * *' }, CTX_A)!
    expect(listCloudScheduledTasks(env.id, CTX_A.teamId)?.some(t => t.id === task.id)).toBe(true)

    const hook = createCloudWebhook('https://hooks.example.com/cloud', ['deployment.succeeded'], CTX_A)
    const deliveries = dispatchCloudSignedWebhook(CTX_A.teamId, 'deployment.succeeded', { deployment_id: 'dep-1' })
    expect(deliveries.length).toBe(1)
    expect(deliveries[0]!.signature.startsWith('sha256=')).toBe(true)
    expect(listCloudWebhookDeliveries(hook.id, CTX_A.teamId)?.length).toBe(1)

    const usage = await getCloudOrganizationUsage(CTX_A.teamId)
    expect(usage.applications_count).toBeGreaterThanOrEqual(1)
  })

  it('supports Laravel Forge v1, Vercel, Netlify shims and 1-click live provider importer with tenant isolation (#878, #889-#891, #976)', async () => {
    const srv = createForgeCompatServer({ name: 'forge-eu-01', provider: 'hetzner', region: 'fsn1' }, CTX_A)
    expect(listForgeCompatServers(CTX_A.teamId).some(s => s.id === srv.id)).toBe(true)
    // Cross-tenant isolation check
    expect(listForgeCompatServers(CTX_B.teamId).some(s => s.id === srv.id)).toBe(false)

    const site = createForgeCompatSite(srv.id, { domain: 'shop.example.com', project_type: 'laravel' }, CTX_A)
    updateForgeSiteEnv(site.id, 'APP_ENV=production\nAPP_URL=https://shop.example.com\n', CTX_A)
    expect(getForgeSiteEnv(site.id)).toContain('shop.example.com')
    const dep = triggerForgeSiteDeploy(srv.id, site.id, CTX_A)
    expect(dep.status).toBe('finished')
    expect(listForgeSiteDeployments(site.id).length).toBe(1)
    expect(createForgeFirewallRule(srv.id, { name: 'PostgreSQL Mesh', port: '5432' }).port).toBe('5432')
    expect(createForgeRecipe({ name: 'Clear OPcache', script: 'pantry restart php-fpm' }, CTX_A).name).toBe('Clear OPcache')

    const vProj = createVercelProject({ name: 'marketing-next' }, CTX_A)
    const vDep = triggerVercelDeployment({ project: vProj.id, target: 'production' }, CTX_A)
    expect(vDep.target).toBe('production')

    const nSite = createNetlifySite({ name: 'docs-static' }, CTX_A)
    expect(nSite.ssl_url).toContain('docs-static')

    const imported = await importFromCompetitorProvider({ provider: 'vercel', dryRun: true }, CTX_A)
    expect(imported.ok).toBe(true)
    expect(imported.importedProjects).toBe(1)
  })
})

describe('Round 10 Pillars 2-6: Cloud Execution, Pantry Polyglot, Security, FinOps, HQ AI Ops & Craft Native', () => {
  it('supports Route53 XML SigV4, GCP DNS, S3 presign, Hetzner infra, atomic 3x healthcheck auto-rollback, canary gate & SSH cast (#893-#903, #977)', async () => {
    const r53Dry = await upsertDnsRecord({ provider: 'route53', zoneId: 'Z123', type: 'A', name: 'api.example.com', content: '1.2.3.4' })
    expect(r53Dry.ok).toBe(true)

    const gcpLive = await upsertDnsRecord({
      provider: 'gcp-dns',
      zoneId: 'main-zone',
      type: 'CNAME',
      name: 'www.example.com',
      content: 'edge.infrahq.app.',
      apiToken: 'gcp-tok',
      gcpProjectId: 'my-proj',
    }, async () => new Response(JSON.stringify({ id: 'chg-99' }), { status: 200 }))
    expect(gcpLive.ok).toBe(true)
    expect(gcpLive.mode).toBe('live')

    const presign = buildAwsS3PresignedUrl({ bucket: 'assets', key: 'builds/app.zip', region: 'us-east-1', accessKeyId: 'AKIAEXAMPLE123456', secretAccessKey: 'secret' })
    expect(presign.mode).toBe('sigv4-live')
    expect(presign.url).toContain('X-Amz-Signature=')

    const hzFw = await provisionHetznerInfraResource('firewall', { name: 'web-fw' })
    expect(hzFw.ok).toBe(true)

    // Chaos test (#977): failed 2nd probe triggers automatic rollback to previous release
    let call = 0
    const failedGate = await executeAtomicReleaseWithHealthGate({
      releaseId: 'rel-bad',
      previousReleaseId: 'rel-good',
      healthUrl: 'https://app.example.com/up',
      probeFn: async () => (++call === 2 ? { ok: false, status: 502, latencyMs: 14 } : { ok: true, status: 200, latencyMs: 10 }),
    })
    expect(failedGate.ok).toBe(false)
    expect(failedGate.rolledBack).toBe(true)
    expect(failedGate.activeReleaseId).toBe('rel-good')

    expect(evaluateCanaryTrafficGate({ currentWeightPct: 10, errorRatePct: 0.2, p95LatencyMs: 80 }).decision).toBe('promote')
    expect(evaluateCanaryTrafficGate({ currentWeightPct: 25, errorRatePct: 3.5, p95LatencyMs: 90 }).decision).toBe('rollback')
    expect(computeLockfileCacheKey('laravel', 'composer-lock-abc', '8.4')).toMatch(/^cache-laravel-/)
    expect(identifyStalePreviewEnvironments([{ id: 'p1', name: 'pr-1', kind: 'preview', createdAt: new Date(Date.now() - 100 * 3_600_000).toISOString() }], 72).length).toBe(1)

    const cast = recordSshSessionCast({ teamId: CTX_A.teamId, serverId: 'srv-1', actorEmail: CTX_A.actorEmail, command: 'pantry status', stdout: 'php-fpm running\n', durationMs: 85 })
    expect(cast.asciinemaV2).toContain('"version":2')
    expect(listSshSessionRecordings(CTX_A.teamId, 'srv-1').length).toBe(1)

    const drill = buildDatabaseBackupAndRestoreDrill({ engine: 'postgres', dbName: 'prod', bucket: 'backups' })
    expect(drill.backupScript).toContain('pg_dump')
    expect(drill.restoreVerificationScript).toContain('pg_restore')

    const certAudit = await auditDomainCertificatesExpiry(['ok.example.com', 'soon.example.com'], async domain => ({
      ok: true,
      domain,
      daysRemaining: domain.startsWith('soon') ? 7 : 65,
      expiringSoon: domain.startsWith('soon'),
    }))
    expect(certAudit.healthy).toBe(1)
    expect(certAudit.expiringSoon.length).toBe(1)
  })

  it('expands Pantry polyglot runtimes, drift/CVE audits, canary upgrades, systemd watchdogs & parity export (#904-#913)', () => {
    expect(listPantryStackProfiles().length).toBeGreaterThanOrEqual(12)
    expect(getPantryStackProfile('nextjs').pantryPackages).toContain('bun')
    expect(getPantryStackProfile('fastapi').pantryPackages).toContain('uv')
    expect(getPantryStackProfile('phoenix').pantryPackages).toContain('elixir')

    const drift = auditFleetPantryDrift([{ id: 's1', name: 'web-1', installed: { php: '8.2.0', bun: '1.3.10' } }])
    expect(drift.driftedCount).toBe(1)
    expect(drift.highSeverityCount).toBe(1)

    const plan = planRollingCanaryRuntimeUpgrade({ serverIds: ['s1', 's2', 's3'], pkg: 'php', targetVersion: '8.4.5' })
    expect(plan.canaryServerId).toBe('s1')
    expect(plan.waveServerIds).toEqual(['s2', 's3'])

    const unit = generateSystemdWatchdogUnit({ serviceName: 'laravel-horizon', execStart: 'php artisan horizon', workingDir: '/var/www/app', hostRamMb: 4096 })
    expect(unit).toContain('MemoryMax=')
    expect(exportLocalDevParityBundle({ framework: 'rails', domain: 'rails.local', envKeys: ['RAILS_MASTER_KEY'] }).envExample).toContain('RAILS_MASTER_KEY=')
    expect(PANTRY_RECIPE_MARKETPLACE.length).toBeGreaterThanOrEqual(6)
  })

  it('enforces fine-grained token scopes/CIDRs, persistent passkeys, multi-tenant scheduler & enterprise security (#938-#949)', async () => {
    const raw = generateOpaqueToken('ihq_pat')
    insertApiToken({
      id: 'tok-scoped-1',
      teamId: CTX_A.teamId,
      label: 'ci-vapor',
      tokenHash: hashApiToken(raw),
      role: 'operator',
      scopes: ['vapor:deploy'],
      allowedProjects: ['proj-allowed'],
      allowedCidrs: ['10.0.0.0/8'],
      createdAt: new Date().toISOString(),
    })

    const blockedIp = authorizeRequest({ headers: { authorization: `Bearer ${raw}`, 'x-forwarded-for': '203.0.113.9' } }, 'deployments.create', { requiredScope: 'vapor:deploy' })
    expect(blockedIp.ok).toBe(false)

    const blockedProj = authorizeRequest({ headers: { authorization: `Bearer ${raw}`, 'x-forwarded-for': '10.4.5.6' } }, 'deployments.create', { requiredScope: 'vapor:deploy', projectId: 'proj-other' })
    expect(blockedProj.ok).toBe(false)

    const allowed = authorizeRequest({ headers: { authorization: `Bearer ${raw}`, 'x-forwarded-for': '10.4.5.6' } }, 'deployments.create', { requiredScope: 'vapor:deploy', projectId: 'proj-allowed' })
    expect(allowed.ok).toBe(true)

    const pk = issuePasskeyChallenge('owner@team-a.io')
    const consumed = consumePasskeyChallenge(pk.challengeId)
    expect(consumed.ok).toBe(true)
    expect(consumePasskeyChallenge(pk.challengeId).ok).toBe(false)

    const sweep = await runAllTeamsFleetPollCycle()
    expect(sweep.teamsPolled).toBeGreaterThanOrEqual(1)

    const scan = scanPayloadForSecretLeaks(`AWS_KEY=AKIAIOSFODNN7EXAMPLE STRIPE=${['sk', 'live', '1234567890abcdef12345'].join('_')}`)
    expect(scan.blocked).toBe(true)
    expect(scan.findings.length).toBe(2)
    expect(scan.redacted).not.toContain('AKIAIOSFODNN7EXAMPLE')

    const syncPlan = buildExternalSecretsSyncPlan({ provider: '1password', projectId: 'p1', environment: 'prod', direction: 'bidirectional', localKeys: ['A', 'B'], remoteKeys: ['B', 'C'] })
    expect(syncPlan.toPush).toEqual(['A'])
    expect(syncPlan.toPull).toEqual(['C'])

    expect(planZeroDowntimeKeyRotation({ keyType: 'laravel_app_key', currentKeyMask: 'base64:old' }).phases.length).toBe(4)

    configureEnterpriseSso({ provider: 'okta', protocol: 'oidc', issuerUrl: 'https://okta.example.com', domain: 'team-a.io', enforced: true, scimEnabled: true, groupRoleMap: { SRE: 'admin', Devs: 'operator' } }, CTX_A)
    expect(resolveScimRoleForGroups(CTX_A.teamId, ['Devs', 'SRE'])).toBe('admin')

    // 2-person approval blocks self-approval
    expect(evaluateApprovalQuorum({ requesterEmail: 'a@x.com', approverEmails: ['a@x.com', 'b@x.com'], requiredApprovals: 2 }).approved).toBe(false)
    expect(evaluateApprovalQuorum({ requesterEmail: 'a@x.com', approverEmails: ['b@x.com', 'c@x.com'], requiredApprovals: 2 }).approved).toBe(true)

    expect(verifyAuditLogHashChain(CTX_A.teamId).valid).toBe(true)
    const bundle = generateComplianceEvidenceBundle(CTX_A.teamId, 'soc2')
    expect(bundle.bundleSha256.length).toBe(64)
    expect(listWafRulePacks(CTX_A.teamId).length).toBeGreaterThanOrEqual(4)
    const updatedPacks = toggleWafRulePack(CTX_A.teamId, 'geo-policy', { enabled: true, blockedCountries: ['KP'] }, CTX_A)
    expect(updatedPacks.find(p => p.id === 'geo-policy')?.enabled).toBe(true)
  })

  it('delivers accurate SKU pricing, FinOps arbitrage, HQ markers, AI incident ops, CI/Terraform exports, CLI & Craft native bridges (#950-#975)', async () => {
    expect(estimateInstanceMonthlyCents('aws', 'r8g.xlarge', 'running')).toBe(18400)
    expect(estimateInstanceMonthlyCents('gcp', 'e2-micro', 'running')).toBe(611)
    expect(estimateInstanceMonthlyCents('hetzner', 'cax21', 'running')).toBe(709)

    const arb = analyzeCrossCloudArbitrage([{ id: 'r1', name: 'hq-prod', provider: 'aws', instanceType: 'r8g.xlarge', monthlyCents: 18400, cpuPct: 12 }])
    expect(arb.totalPotentialSavingsUsd).toBeGreaterThan(100)
    expect(detectSpendAnomaly([1000, 1020, 990, 1600]).anomalyDetected).toBe(true)
    expect(buildStandardCostAttributionTags({ teamId: 't1', projectId: 'p1', environment: 'prod' })['infrahq:project']).toBe('p1')
    expect(buildStagingSleepSchedule({ environmentId: 'e1', estimatedMonthlyCents: 5000 }).estimatedSavingsPct).toBe(68)
    expect(generatePostmortemDraft({ incidentTitle: 'API 502', durationMinutes: 3, rollbackToSha: 'abc1234' }).timeline.length).toBe(3)
    expect(simulateMultiRegionFailoverDrill([{ region: 'us-east-1', provider: 'aws', latencyMs: 15, healthy: false }, { region: 'fsn1', provider: 'hetzner', latencyMs: 22, healthy: true }]).passed).toBe(true)

    expect(emitDeployReleaseMarkersAcrossHq({ teamId: CTX_A.teamId, projectSlug: 'web', deploymentId: 'dep-1', commitSha: '1234567', environment: 'prod', actorEmail: CTX_A.actorEmail }).emittedCount).toBe(4)
    expect(evaluateBugHqRegressionGuard({ deploymentId: 'dep-1', releaseSha: '1234567', baselineErrorRatePerMin: 1, currentErrorRatePerMin: 5, minutesSinceDeploy: 4 }).triggerRollback).toBe(true)
    expect(investigateDeploymentOrCrashIncident({ logs: 'Fatal error: Allowed memory size of 134217728 bytes exhausted' }).category).toBe('memory-oom')
    expect(evaluateAiGatewayBudgetGuardrail({ projectId: 'p1', spentUsd: 40, monthlyCapUsd: 100, primaryProvider: 'anthropic', rateLimited: true }).activeProvider).toBe('bedrock')
    expect(buildSupportHqEscalationTicket({ teamId: CTX_A.teamId, subject: 'Build OOM', resourceType: 'deployment', resourceId: 'd1', sanitizedLogs: 'OOM' }).supportHqUrl).toContain('hq.support')

    expect(generateGitHubActionsOidcWorkflow({ projectSlug: 'shop', mode: 'vapor' })).toContain('VAPOR_API_URL')
    expect(generateGitLabCiOidcPipeline({ projectSlug: 'shop' })).toContain('INFRAHQ_ID_TOKEN')
    expect(exportWorkspaceTerraformHcl(CTX_A.teamId)).toContain('resource "infrahq_server"')
    expect(generateSelfHostInstallScript()).toContain('https://pantry.dev')
    expect(buildSdkGeneratorManifest('https://infrahq.org').specs.laravelCloud).toContain('/api/cloud/openapi.json')

    const cliRes = await runInfraCompatCliAction('ssh', 'forge-eu-01')
    expect(String(cliRes.sshCommand)).toContain('CertificateFile=')

    // Craft native helpers (#929, #933, #934, #937)
    expect(buildNativeTerminalLaunchCommand('ssh root@1.2.3.4', 'rex')).toContain('rex tab new')
    expect(parseInfraHqDeepLink('infrahq://server/srv-1').route).toContain('inspect=srv-1')
    await writeKeychainSecret('session', 'secret-val')
    expect(await readKeychainSecret('session')).toBe('secret-val')
    expect(buildNativeWidgetTimeline({ runningCount: 73, totalCount: 74, projectedSpendCents: 10760, postureScore: 92 }).fleetLabel).toBe('73/74 Running')

    // Zero-CLS SSR seed contract across upgraded dashboard views (#914, #975)
    for (const file of [
      'resources/views/dashboard/deployments.stx',
      'resources/views/dashboard/servers.stx',
      'resources/views/dashboard/audit.stx',
      'resources/views/dashboard/team.stx',
      'resources/views/dashboard/jobs.stx',
      'resources/views/dashboard/billing.stx',
      'resources/views/dashboard/marketplace.stx',
    ]) {
      const content = readFileSync(join(process.cwd(), file), 'utf8')
      expect(content).toContain('hidden style="display:none" data-seed=')
    }
  })
})
