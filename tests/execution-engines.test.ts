import * as crypto from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nativeAgentHandler, { parseInfraDeepLink } from '../app/Desktop/NativeAgent'
import { getDesktopAgentToken } from '../app/Desktop/Agent'
import { dispatchInfraJob, getTeamJobsOverview, registerInfraJob } from '../app/Jobs/JobDispatcher'
import {
  enforceWorkspaceQuota,
  getWorkspaceBillingSnapshot,
} from '../app/Services/BillingService'
import { convertCompetitorConfig } from '../app/Services/ConfigConverterService'
import {
  bulkImportDotEnvSecrets,
  compileEdgeRulesForTarget,
  createEdgeRule,
  createProject,
  getSecretHistory,
  redactSecretsFromLogs,
  requestDeployApproval,
  resolveDeployApproval,
  rollbackDeployment,
  rollbackSecretVersion,
  testEdgeRuleMatch,
  triggerDeployment,
} from '../app/Services/DeploymentEngineService'
import { addCloudflareRecord, checkDnsPropagation } from '../app/Services/DnsProviderService'
import { provisionServer } from '../app/Services/ForgeServerService'
import { buildStickyPrPreviewBody, createGitHubAppJwt, upsertStickyPrComment } from '../app/Services/GitHubAppService'
import {
  dispatchHqSuiteEvent,
  processInboundHqWebhook,
  resetHqFederationCircuits,
} from '../app/Services/HqFederationClient'
import { buildServiceTopologyGraph } from '../app/Services/InfraInventoryService'
import { enrollServerInPrivateMesh } from '../app/Services/MeshNetworkService'
import { connectHqService } from '../app/Services/ServerlessAndAiService'
import { executeBoundedSshCommand, mintEphemeralSshCertificate } from '../app/Services/SshExecutorService'
import { cachedSwr, clearSwrCache } from '../app/Support/cache-swr'
import { signWebhookPayload } from '../app/Support/crypto'
import { getRealtimeChannelHistory, publishRealtimeEvent, subscribeRealtimeChannel } from '../app/Support/realtime-bus'
import { resetStateStoreForTests, upsertTeamSubscription } from '../app/Support/state-store'
import type { AuthContext } from '../app/Support/team-permissions'

let tmpDir = ''
const ctx: AuthContext = {
  authenticated: true,
  userId: 'u-exec',
  actorEmail: 'ops@infrahq.org',
  teamId: 'team-exec',
  role: 'owner',
  authMethod: 'session',
  scopes: ['*'],
}

beforeAll(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'infrahq-exec-'))
  process.env.INFRAHQ_STATE_DB = join(tmpDir, 'exec.sqlite')
  process.env.APP_KEY = 'execution-engine-test-key-0123456789'
  resetStateStoreForTests()
  resetHqFederationCircuits()
  clearSwrCache()
})

afterAll(() => {
  resetStateStoreForTests()
  rmSync(tmpDir, { recursive: true, force: true })
})

describe('Round 2 Real PaaS Execution Engines', () => {
  it('runs bounded SSH dry-run, blocks destructive commands, and mints 4h SSH CA certs (#205, #245)', async () => {
    const blocked = await executeBoundedSshCommand({ host: '49.13.84.210', user: 'root', command: 'rm -rf /' })
    expect(blocked.ok).toBe(false)

    const dry = await executeBoundedSshCommand({ host: '198.51.100.10', user: 'infrahq', command: 'uptime' })
    expect(dry.ok).toBe(true)
    expect(dry.mode).toBe('dry-run')

    const cert = mintEphemeralSshCertificate({ teamId: ctx.teamId, actorEmail: ctx.actorEmail, serverHost: '49.13.84.210', ttlHours: 4 })
    expect(cert.ttlHours).toBe(4)
    expect(cert.signedCertificate).toContain('ssh-ed25519-cert-v01@infrahq.org')
    expect(cert.sshConfigSnippet).toContain('CertificateFile')
  })

  it('signs GitHub App RS256 JWTs and upserts sticky PR preview comments (#209)', async () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    })
    const jwt = createGitHubAppJwt('12345', privateKey)
    expect(jwt.split('.').length).toBe(3)

    const body = buildStickyPrPreviewBody({
      projectName: 'InfraHQ',
      prNumber: 42,
      branch: 'feat/test',
      commitSha: 'abc1234',
      previewUrl: 'https://pr-42.infrahq.app',
      immutableUrl: 'https://dep-1.infrahq.app',
      monthlyEstimateCents: 400,
      status: 'live',
    })
    expect(body).toContain('<!-- infrahq-preview -->')

    let patched = false
    const mockFetch = async (url: any, init?: RequestInit) => {
      if (String(url).includes('/comments?')) {
        return new Response(JSON.stringify([{ id: 777, body: '<!-- infrahq-preview --> old' }]), { status: 200 })
      }
      if (init?.method === 'PATCH' && String(url).includes('/comments/777')) {
        patched = true
        return new Response(JSON.stringify({ id: 777 }), { status: 200 })
      }
      return new Response('{}', { status: 201 })
    }
    const res = await upsertStickyPrComment({ repoUrl: 'https://github.com/hqorgs/infrahq', prNumber: 42, body, token: 'ghs_test' }, mockFetch)
    expect(res.ok).toBe(true)
    expect(res.action).toBe('updated')
    expect(patched).toBe(true)
  })

  it('upserts Cloudflare DNS records and verifies DoH propagation (#212)', async () => {
    const zone = [{ id: 'spf', content: '"v=spf1 -all"' }]
    const posted: string[] = []
    const cloudflare = async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST')
        posted.push(String(init.body))
      return Response.json({ success: true, result: init?.method === 'POST' ? { id: 'cf-rec-1' } : zone })
    }
    const add = (type: 'CNAME' | 'TXT', content: string) => addCloudflareRecord({ zoneId: 'z1', type, name: 'app.example.com', content, apiToken: 'cf_tok' }, cloudflare)
    // A second SPF record breaks mail, so the first stays; one that is there already is not added twice.
    expect(await add('TXT', 'v=spf1 include:other ~all')).toMatchObject({ ok: false })
    expect(await add('TXT', 'v=spf1 -all')).toEqual({ ok: true, recordId: 'spf' })
    expect(posted).toEqual([])
    expect(await add('CNAME', 'other.app')).toMatchObject({ ok: false })
    expect(await add('TXT', 'site-verification=1')).toMatchObject({ ok: true })
    posted.length = 0
    zone.length = 0
    expect(await add('CNAME', 'infrahq.app')).toEqual({ ok: true, recordId: 'cf-rec-1' })
    expect(posted).toHaveLength(1)

    const dohMock = async () => new Response(JSON.stringify({ Answer: [{ data: '49.13.84.210' }] }), { status: 200 })
    const prop = await checkDnsPropagation('infrahq.org', 'A', dohMock)
    expect(prop.ok).toBe(true)
    expect(prop.answers).toContain('49.13.84.210')
  })

  it('dispatches signed HQ Suite HTTP events with circuit breaker and auto-rolls back on BugHQ regression (#214)', async () => {
    connectHqService({ service: 'bughq', url: 'https://bughq.org', projectSlug: 'exec-app', sendKey: 'bhq_live_secret_123456' }, ctx)

    let failCount = 0
    const failingFetch = async () => {
      failCount++
      return new Response('down', { status: 503 })
    }
    await dispatchHqSuiteEvent(ctx.teamId, 'deploy.live', { deploymentId: 'd1' }, failingFetch)
    await dispatchHqSuiteEvent(ctx.teamId, 'deploy.live', { deploymentId: 'd2' }, failingFetch)
    await dispatchHqSuiteEvent(ctx.teamId, 'deploy.live', { deploymentId: 'd3' }, failingFetch)
    const fourth = await dispatchHqSuiteEvent(ctx.teamId, 'deploy.live', { deploymentId: 'd4' }, failingFetch)
    expect(failCount).toBe(3)
    expect(fourth[0]?.mode).toBe('circuit-open')

    // Test inbound BugHQ regression -> automatic rollback
    const { project } = createProject({ name: 'Canary App', repoUrl: 'https://github.com/hqorgs/canary' }, ctx)
    const dep1 = triggerDeployment({ projectId: project.id, commitSha: '111aaaa' }, ctx)
    expect(dep1.ok).toBe(true)
    if (!dep1.ok) return
    const raw = JSON.stringify({ event: 'deploy.regression', teamId: ctx.teamId, deploymentId: dep1.deployment.id, errorRatePct: 18.4 })
    const secret = 'hq_webhook_shared_secret'
    const sig = signWebhookPayload(raw, secret)
    const hookRes = processInboundHqWebhook({
      rawBody: raw,
      signatureHeader: sig,
      secret,
      onRegressionRollback: (id, reason, teamId) => {
        const rb = rollbackDeployment(id, { ...ctx, teamId }, reason)
        return rb.ok ? { ok: true, rollbackDeploymentId: rb.rollback.id } : { ok: false, error: rb.error }
      },
    })
    expect(hookRes.ok).toBe(true)
    expect(hookRes.action).toBe('auto_rolled_back')
    expect(hookRes.rollbackDeploymentId).toBeTruthy()
  })

  it('enrolls multi-cloud servers into WireGuard 10.99.x.x mesh (#224)', () => {
    const s1 = provisionServer({ name: 'eu-web-1', provider: 'hetzner', region: 'fsn1' }, ctx)
    const s2 = provisionServer({ name: 'us-db-1', provider: 'aws', region: 'us-east-1' }, ctx)
    const m1 = enrollServerInPrivateMesh(s1.server.id, ctx)
    const m2 = enrollServerInPrivateMesh(s2.server.id, ctx)
    expect(m1.ok).toBe(true)
    expect(m2.ok).toBe(true)
    if (m2.ok) {
      expect(m2.peer.meshIp).toMatch(/^10\.99\.0\./)
      expect(m2.wgConfig).toContain('[Peer]')
      expect(m2.wgConfig).toContain(s1.server.name)
    }
  })

  it('enforces real workspace plan quotas and handles Stripe webhooks (#198, #242)', () => {
    upsertTeamSubscription({ teamId: 'team-starter-q', plan: 'starter', status: 'active', seatsLimit: 5 })
    for (let i = 0; i < 15; i++) {
      provisionServer({ name: `box-${i}`, provider: 'hetzner', region: 'fsn1' }, { ...ctx, teamId: 'team-starter-q' })
    }
    const denied = enforceWorkspaceQuota('team-starter-q', 'servers')
    expect(denied.allowed).toBe(false)

    // Paying for more is covered by billing/stripe.test.ts.
    upsertTeamSubscription({ teamId: 'team-starter-q', plan: 'team' })
    expect(enforceWorkspaceQuota('team-starter-q', 'servers').allowed).toBe(true)
  })

  it('supports bulk .env import, secret rollback, edge rule compilation/testing, approval gates, and secret redaction (#218, #243, #247, #261)', () => {
    const { project, productionEnv } = createProject({ name: 'Edge Secrets App', repoUrl: 'https://github.com/hqorgs/edge' }, ctx)

    const imp = bulkImportDotEnvSecrets(project.id, 'production', 'API_KEY=v1_secret_value\n# comment\nDATABASE_URL="postgres://u:p@h/db"', ctx)
    expect(imp.imported).toEqual(['API_KEY', 'DATABASE_URL'])
    bulkImportDotEnvSecrets(project.id, 'production', 'API_KEY=v2_secret_value', ctx)
    const versions = getSecretHistory(project.id, 'production', 'API_KEY', ctx.teamId)
    expect(versions.length).toBeGreaterThanOrEqual(2)
    expect(rollbackSecretVersion(project.id, 'production', 'API_KEY', 1, ctx)).toBe(true)

    createEdgeRule(project.id, { kind: 'redirect', sourcePattern: '/legacy/*', target: '/v2', statusCode: 301 }, ctx)
    expect(compileEdgeRulesForTarget(project.id, ctx.teamId, 'rpx').compiled).toContain('redirect /legacy/* -> /v2')
    expect(compileEdgeRulesForTarget(project.id, ctx.teamId, 'cloudflare').compiled).toContain('http_request_dynamic_redirect')
    expect(compileEdgeRulesForTarget(project.id, ctx.teamId, 'cloudfront').compiled).toContain('function handler')
    expect(testEdgeRuleMatch(project.id, ctx.teamId, '/legacy/docs').matched).toBe(true)
    expect(testEdgeRuleMatch(project.id, ctx.teamId, '/health').matched).toBe(false)

    const apr = requestDeployApproval({ projectId: project.id, environmentId: productionEnv.id, branch: 'main' }, ctx)
    if (!apr.ok)
      throw new Error(apr.error)
    const decided = resolveDeployApproval(apr.approval.id, 'approved', { ...ctx, actorEmail: 'second@infrahq.org' })
    expect(decided.ok).toBe(true)

    const redacted = redactSecretsFromLogs(['Connecting with sk_live_1234567890abcdef and AKIAIOSFODNN7EXAMPLE'])
    expect(redacted[0]).not.toContain('sk_live_1234567890abcdef')
    expect(redacted[0]).not.toContain('AKIAIOSFODNN7EXAMPLE')
  })

  it('converts railway, heroku, docker-compose, and wrangler configs (#222)', () => {
    expect(convertCompetitorConfig('railway', '{"build":{"buildCommand":"bun build"}}').warnings.length).toBeGreaterThan(0)
    expect(convertCompetitorConfig('heroku', 'web: bun run start\nworker: bun run worker').warnings.length).toBe(2)
    expect(convertCompetitorConfig('docker-compose', 'services:\n  api:\n    environment:\n      - REDIS_URL=redis://x').detectedName).toBe('api')
    expect(convertCompetitorConfig('wrangler', 'name = "edge-worker"\ncrons = ["*/5 * * * *"]').crons.length).toBe(1)
  })

  it('runs SWR cache, realtime pub/sub, background jobs with DLQ, topology graph, and native deep links (#227, #230, #258, #262)', async () => {
    let calls = 0
    const loader = async () => ({ v: ++calls })
    const r1 = await cachedSwr('swr:test', loader, { ttlMs: 10_000 })
    const r2 = await cachedSwr('swr:test', loader, { ttlMs: 10_000 })
    expect(r1.cacheState).toBe('miss')
    expect(r2.cacheState).toBe('hit')
    expect(calls).toBe(1)

    const seen: string[] = []
    const unsub = subscribeRealtimeChannel('chan:1', msg => seen.push(msg.event))
    publishRealtimeEvent('chan:1', 'log', { line: 'hello' })
    unsub()
    expect(seen).toEqual(['log'])
    expect(getRealtimeChannelHistory('chan:1').length).toBe(1)

    registerInfraJob('flaky.job', async () => {
      throw new Error('boom')
    })
    const job = await dispatchInfraJob({ teamId: ctx.teamId, queue: 'webhooks', jobName: 'flaky.job', payload: {}, maxAttempts: 2 })
    expect(job.status).toBe('dlq')
    expect(getTeamJobsOverview(ctx.teamId).counts.dlq).toBeGreaterThanOrEqual(1)

    const topo = await buildServiceTopologyGraph(ctx.teamId)
    expect(topo.nodes.length).toBeGreaterThan(0)

    expect(parseInfraDeepLink('infrahq://ssh/49.13.84.210?terminal=ghostty').action).toBe('ssh')
    const deniedNative = await nativeAgentHandler(new Request('http://127.0.0.1:47907/api/desktop/status'))
    expect(deniedNative.status).toBe(403)
    const okNative = await nativeAgentHandler(new Request('http://127.0.0.1:47907/api/desktop/status', {
      headers: { host: '127.0.0.1:47907', 'x-infrahq-desktop-token': getDesktopAgentToken() },
    }))
    expect(okNative.status).toBe(200)
  })
})
