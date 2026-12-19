import { beforeEach, describe, expect, it } from 'bun:test'
import { runFleetPollCycle } from '../app/Scheduler'
import {
  compareLaravelCloudMonthlyBill,
  compareVercelMonthlyBill,
  convertCompetitorConfig,
} from '../app/Services/ConfigConverterService'
import {
  captureFormSubmission,
  createDeployFreeze,
  createEdgeRule,
  createOrUpdatePrPreview,
  createProject,
  diffProjectSecretsParity,
  endDeployFreeze,
  exportProjectDotEnv,
  handleGitWebhookPayload,
  rollbackDeployment,
  setProjectSecret,
  teardownPrPreview,
  triggerDeployment,
  updateEnvironmentRuntime,
} from '../app/Services/DeploymentEngineService'
import {
  attachSiteToServer,
  configureServerFirewall,
  createCronJobWithHeartbeat,
  createOrUpdateDaemon,
  provisionManagedDatabase,
  provisionServer,
  runEncryptedBackup,
  runSafeRemoteCommand,
} from '../app/Services/ForgeServerService'
import {
  buildCommsHqDnsRecords,
  buildSoc2EvidenceBundle,
  connectHqService,
  diagnoseDeploymentLogs,
  enforceBudgetCircuitBreaker,
  listHqEcosystemCatalog,
  previewTsCloudPlanDiff,
} from '../app/Services/ServerlessAndAiService'
import { createEncryptedWebhookChannel, testWebhookChannel } from '../app/Services/WebhookService'
import { listAuditLogs, listMetricSamples, resetStateStoreForTests, saveBudgetSettings } from '../app/Support/state-store'
import type { AuthContext } from '../app/Support/team-permissions'

const ownerCtx: AuthContext = {
  authenticated: true,
  userId: 'u-owner',
  actorEmail: 'owner@infrahq.org',
  teamId: 'team-default',
  role: 'owner',
  authMethod: 'session',
  scopes: ['*'],
}

const operatorCtx: AuthContext = {
  authenticated: true,
  userId: 'u-op',
  actorEmail: 'op@infrahq.org',
  teamId: 'team-default',
  role: 'operator',
  authMethod: 'session',
  scopes: ['*'],
}

describe('Forge BYOC, Vercel/Netlify Previews, Vapor Serverless, FinOps, AI Doctor & HQ Suite', () => {
  beforeEach(() => {
    process.env.INFRAHQ_STATE_DB = ':memory:'
    resetStateStoreForTests()
  })

  it('provisions Forge BYOC servers, multi-site rpx configs, daemons, crons, DBs, backups & warns on open DB firewalls', () => {
    const provisioned = provisionServer({
      name: 'prod-eu-1',
      provider: 'hetzner',
      region: 'fsn1',
      vcpus: 8,
      memoryGb: 32,
      diskGb: 240,
    }, ownerCtx)
    expect(provisioned.server.hardened).toBe(true)
    expect(provisioned.hardeningScript).toContain('ufw --force enable')
    expect(provisioned.providerComparison.length).toBe(3)

    const s1 = attachSiteToServer(provisioned.server.id, { domain: 'app.acme.dev' }, ownerCtx)
    const s2 = attachSiteToServer(provisioned.server.id, { domain: 'api.acme.dev' }, ownerCtx)
    expect(s1.site.loopbackPort).not.toBe(s2.site.loopbackPort)
    expect(s1.proxyConfig).toContain('"tls": "ondemand-tls"')
    expect(s1.deployScript).toContain('ln -sfn')

    const dmn = createOrUpdateDaemon(provisioned.server.id, {
      name: 'queue-worker',
      command: 'bun run queue',
      replicas: 2,
      memoryHighMb: 256,
      memoryMaxMb: 512,
    }, ownerCtx)
    expect(dmn.systemdUnit).toContain('MemoryMax=512M')

    const cron = createCronJobWithHeartbeat({
      serverId: provisioned.server.id,
      name: 'Nightly cleanup',
      schedule: '0 2 * * *',
      command: './buddy cleanup',
    }, ownerCtx)
    expect(cron.wrappedCommand).toContain('https://statushq.org/api/ping/')

    const db = provisionManagedDatabase({
      name: 'acme-pg',
      provider: 'hetzner',
      engine: 'postgres',
      region: 'fsn1',
    }, ownerCtx)
    const backup = runEncryptedBackup({
      targetType: 'database',
      targetId: db.id,
      targetName: db.name,
      destination: 'r2',
      verifyRestore: true,
    }, ownerCtx)
    expect(backup.encrypted).toBe(true)
    expect(backup.status).toBe('verified')

    const fw = configureServerFirewall(provisioned.server.id, [22, 80, 443, 5432], ownerCtx)
    expect(fw.ok).toBe(true)
    if (fw.ok)
      expect(fw.securityWarnings.length).toBe(1)

    expect(runSafeRemoteCommand(provisioned.server.id, 'buddy doctor', operatorCtx).ok).toBe(true)
    expect(runSafeRemoteCommand(provisioned.server.id, 'rm -rf /', operatorCtx).ok).toBe(false)
  })

  it('runs Vercel/Netlify Git deploys, PR previews with DB branching, instant rollbacks, deploy freezes, secrets parity & forms', () => {
    const { project } = createProject({
      name: 'Acme Web',
      repoUrl: 'https://github.com/acme/web',
      framework: 'stacks',
      deployTarget: 'vps',
      provider: 'hetzner',
    }, ownerCtx)

    const d1 = triggerDeployment({ projectId: project.id, commitSha: '111aaaa', commitMessage: 'v1 release' }, operatorCtx)
    expect(d1.ok).toBe(true)

    // Activate deploy freeze -> operator blocked, owner break-glass succeeds
    const freeze = createDeployFreeze({
      projectId: project.id,
      reason: 'Launch freeze window',
      endsAt: new Date(Date.now() + 3_600_000).toISOString(),
    }, ownerCtx)
    const blocked = triggerDeployment({ projectId: project.id, commitSha: '222bbbb' }, operatorCtx)
    expect(blocked.ok).toBe(false)
    if (!blocked.ok)
      expect(blocked.status).toBe(423)

    const overrideRes = triggerDeployment({
      projectId: project.id,
      commitSha: '222bbbb',
      breakGlassReason: 'Urgent security patch',
    }, ownerCtx)
    expect(overrideRes.ok).toBe(true)
    if (overrideRes.ok)
      expect(overrideRes.freezeOverridden).toBe(true)
    expect(endDeployFreeze(freeze.id, ownerCtx)).toBe(true)

    // Instant zero-rebuild rollback back to d1
    if (d1.ok) {
      const rb = rollbackDeployment(d1.deployment.id, operatorCtx, 'Smoke test regression')
      expect(rb.ok).toBe(true)
      if (rb.ok) {
        expect(rb.rollback.commitSha).toBe('111aaaa')
        expect(rb.rollback.durationMs).toBeLessThan(1000)
      }
    }

    // PR Preview + copy-on-write DB branch + GitHub PR comment + teardown
    const prev = createOrUpdatePrPreview({
      projectId: project.id,
      prNumber: 99,
      branch: 'feat/new-checkout',
      commitSha: '999ffff',
      forkDatabaseId: 'db-pg-primary',
    }, operatorCtx)
    expect(prev.ok).toBe(true)
    if (prev.ok) {
      expect(prev.environment.vanityUrl).toContain('pr-99')
      expect(prev.environment.dbBranchName).toBe('pg_branch_pr_99')
      expect(prev.prCommentMarkdown).toContain('InfraHQ Preview Ready for PR #99')
    }
    expect(teardownPrPreview(project.id, 99, operatorCtx).ok).toBe(true)

    // GitHub pull_request webhook handling
    const ghPayload = JSON.stringify({
      action: 'opened',
      number: 105,
      repository: { full_name: 'acme/web' },
      pull_request: { number: 105, title: 'Add dark mode', head: { ref: 'feat/dark', sha: 'abc123456789' }, user: { login: 'chris' } },
    })
    const ghRes = handleGitWebhookPayload(ghPayload, '', 'pull_request', '', operatorCtx)
    expect(ghRes.ok).toBe(true)

    // Encrypted env secrets + parity diff + dotenv export
    expect(setProjectSecret(project.id, 'production', 'STRIPE_KEY', 'sk_live_secret_12345', ownerCtx).ok).toBe(true)
    expect(setProjectSecret(project.id, 'shared', 'APP_NAME', 'Acme', ownerCtx).ok).toBe(true)
    const parity = diffProjectSecretsParity(project.id)
    expect(parity.missingInPreview).toContain('STRIPE_KEY')
    expect(parity.missingInProduction).toEqual([])
    const dotEnv = exportProjectDotEnv(project.id, 'production', ownerCtx)
    expect(dotEnv).toContain('STRIPE_KEY="sk_live_secret_12345"')

    // Edge rules + honeypot form capture + environment hibernation
    const rule = createEdgeRule(project.id, { kind: 'redirect', sourcePattern: '/old', target: '/new', statusCode: 301 }, ownerCtx)
    expect(rule.statusCode).toBe(301)
    expect(captureFormSubmission(project.id, 'contact', { email: 'hi@acme.dev', message: 'Hello' }).accepted).toBe(true)
    expect(captureFormSubmission(project.id, 'contact', { email: 'bot@spam.io', _gotcha: 'filled' }).accepted).toBe(false)
    expect(updateEnvironmentRuntime('env-prod-web', { status: 'maintenance' }, ownerCtx).ok).toBe(true)
  })

  it('delivers signed encrypted webhooks, converts competitor configs, runs AI Build Doctor, FinOps breaker, SOC 2 bundle & HQ Suite', async () => {
    // Real encrypted webhook delivery with mock fetch verifying HMAC header
    let capturedSig = ''
    const wh = createEncryptedWebhookChannel({
      channel: 'webhook',
      label: 'Ops Hook',
      url: 'https://ops.example.com/webhooks/infrahq',
      events: ['webhook.test', 'alert.critical'],
    }, ownerCtx)
    expect(wh.ok).toBe(true)
    if (wh.ok) {
      const tested = await testWebhookChannel(wh.data.id, ownerCtx, async (_url, init) => {
        capturedSig = String((init?.headers as Record<string, string>)?.['x-infrahq-signature'] || '')
        return new Response('ok', { status: 200 })
      })
      expect(tested.ok).toBe(true)
      expect(capturedSig.startsWith('t=')).toBe(true)
    }

    // Visual Vapor IaC plan diff + NAT Gateway warning
    const diff = previewTsCloudPlanDiff({
      environment: 'production',
      mode: 'serverless',
      provider: 'aws',
      region: 'us-east-1',
      enableNatGateway: true,
      enableManagedPostgres: true,
      warmConcurrency: 1,
      customDomain: 'api.acme.dev',
    })
    expect(diff.costWarnings.some(w => w.includes('NAT Gateway'))).toBe(true)
    expect(diff.totalMonthlyDeltaCents).toBeGreaterThan(10_000)

    // AI Build Doctor classifications
    expect(diagnoseDeploymentLogs('dep-1', ['FATAL ERROR: JavaScript heap out of memory', 'exit code 137']).category).toBe('oom')
    expect(diagnoseDeploymentLogs('dep-2', ['error TS2339: Property does not exist']).category).toBe('typescript')
    expect(diagnoseDeploymentLogs('dep-3', ['Error: APP_KEY must be configured']).category).toBe('env-missing')

    // FinOps Hard Spend Cap + Auto-Hibernate Circuit Breaker
    saveBudgetSettings({ monthlyBudgetUsd: 500, budgetAlertPct: 80, hardCapEnabled: true, autoHibernateOnCap: true, currency: 'EUR' })
    const breaker = enforceBudgetCircuitBreaker(80800)
    expect(breaker.triggered).toBe(true)
    expect(breaker.hibernatedEnvironmentIds).toContain('env-pr-42')

    // Competitor config converter + Vercel & Laravel Cloud calculators
    const convVercel = convertCompetitorConfig('vercel', JSON.stringify({ name: 'shop', redirects: [{ source: '/a', destination: '/b', permanent: true }] }))
    expect(convVercel.detectedName).toBe('shop')
    expect(convVercel.redirects.length).toBe(1)
    expect(convVercel.tsCloudConfigCode).toContain('tsCloud')

    const convVapor = convertCompetitorConfig('vapor', 'name: billing\nenvironments:\n  production:\n    nat-gateway: true\n')
    expect(convVapor.warnings.length).toBe(1)

    const vc = compareVercelMonthlyBill({ seats: 10, bandwidthTb: 5, functionGbHours: 2000, previewProtection: true })
    expect(vc.annualSavingsUsd).toBeGreaterThan(5000)
    const lc = compareLaravelCloudMonthlyBill({ environments: 4, vcpusPerEnv: 2, egressTb: 3, managedDbGb: 100 })
    expect(lc.annualSavingsUsd).toBeGreaterThan(2000)

    // HQ Suite Federation + CommsHQ Auto-DNS + SOC 2 Evidence Bundle + Scheduler Poll
    connectHqService({ service: 'commshq', projectSlug: 'acme' }, ownerCtx)
    const hqCat = listHqEcosystemCatalog()
    expect(hqCat.find(s => s.slug === 'commshq')?.connected).toBe(true)
    expect(buildCommsHqDnsRecords('acme.dev').length).toBe(4)

    const soc2 = buildSoc2EvidenceBundle(92, [])
    expect(soc2.controls.encryptionAtRest.status).toBe('pass')
    expect(listAuditLogs().length).toBeGreaterThanOrEqual(3)

    const poll = await runFleetPollCycle('team-default')
    expect(poll.sampledCount).toBeGreaterThan(0)
    expect(listMetricSamples('aws:stacks-prod:ec2:us-east-1:i-08a4f91e').length).toBeGreaterThan(0)
  })
})
