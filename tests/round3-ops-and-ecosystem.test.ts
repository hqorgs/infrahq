import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { route } from '@stacksjs/router'
import { dispatchInfraJob, registerInfraJob, retryInfraJob } from '../app/Jobs/JobDispatcher'
import {
  buildVpnClientMeshProfile,
  createAutoHealingRunbook,
  createEphemeralDemoSandbox,
  evaluatePolicyRunbooks,
  generateIncidentPostmortem,
  generateLeastPrivilegeIamTemplate,
  importTerraformStateJson,
  listTeamGpuFleet,
  planMultiCloudFailover,
  planRollingBroadcast,
  provisionGpuInferenceNode,
} from '../app/Services/AdvancedOpsService'
import { diagnoseDeploymentWithAi, queryOpsCopilot } from '../app/Services/AiCopilotService'
import { createProject } from '../app/Services/DeploymentEngineService'
import { provisionServer } from '../app/Services/ForgeServerService'
import {
  analyzeArm64SpotSavings,
  computeUnitEconomics,
  fetchCloudProviderStatuses,
  getFleetSnapshot,
} from '../app/Services/InfraInventoryService'
import { enrollServerInPrivateMesh } from '../app/Services/MeshNetworkService'
import { listHqEcosystemCatalog } from '../app/Services/ServerlessAndAiService'
import { reapExpiredDemoSandboxes, resetStateStoreForTests } from '../app/Support/state-store'
import type { AuthContext } from '../app/Support/team-permissions'

let tmpDir = ''
const ctx: AuthContext = {
  authenticated: true,
  userId: 'u-r3-ops',
  actorEmail: 'sre@r3.infrahq.org',
  teamId: 'team-r3-ops',
  role: 'owner',
  authMethod: 'session',
  scopes: ['*'],
}

function findRoute(method: string, path: string) {
  const routes = (route as any).routes as Array<{ method: string, path: string, handler: any }>
  return routes.find(r => r.method.toUpperCase() === method.toUpperCase() && (r.path === path || r.path === `/api${path}`))?.handler
}

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), 'infrahq-r3-ops-'))
  process.env.INFRAHQ_STATE_DB = join(tmpDir, 'r3-ops.sqlite')
  process.env.APP_ENV = 'test'
  process.env.APP_KEY = 'round3-ops-ecosystem-test-key-0123456789'
  resetStateStoreForTests()
  await route.group({ prefix: '/api' }, async () => void await import('../routes/platform'))
})

afterAll(() => {
  resetStateStoreForTests()
  rmSync(tmpDir, { recursive: true, force: true })
})

describe('Round 3 SRE Ops, GPU Fleet, AI Copilot, FinOps, Metrics & HQ Super-Ecosystem', () => {
  it('manages GPU inference fleet, Terraform import, self-healing runbooks, rolling broadcast, DR failover, post-mortems, sandboxes, IAM & VPN profiles (#320-#332, #347, #352)', () => {
    const gpu = provisionGpuInferenceNode({ provider: 'hetzner', name: 'gpu-coder-1', runtime: 'vllm' }, ctx)
    expect(gpu.vramGb).toBe(24)
    expect(listTeamGpuFleet(ctx.teamId).nodes.length).toBe(1)

    const tf = importTerraformStateJson(JSON.stringify({
      resources: [
        { type: 'aws_instance', name: 'web' },
        { type: 'aws_nat_gateway', name: 'main_nat' },
        { type: 'hcloud_server', name: 'eu_edge' },
      ],
    }), ctx)
    expect(tf.ok).toBe(true)
    if (tf.ok) {
      expect(tf.imported.length).toBe(3)
      expect(tf.warnings.length).toBe(1)
    }

    createAutoHealingRunbook({ name: 'Prune on High Disk', triggerMetric: 'disk_pct', threshold: 85, actionKind: 'prune_releases', cooldownMinutes: 15 }, ctx)
    const firstEval = evaluatePolicyRunbooks(ctx.teamId, { disk_pct: 91 })
    expect(firstEval[0]?.triggered).toBe(true)
    const cooldownEval = evaluatePolicyRunbooks(ctx.teamId, { disk_pct: 92 })
    expect(cooldownEval[0]?.triggered).toBe(false)
    expect(cooldownEval[0]?.skippedReason).toBe('cooldown-active')

    const s1 = provisionServer({ name: 'ops-1', provider: 'hetzner', region: 'fsn1' }, ctx)
    const s2 = provisionServer({ name: 'ops-2', provider: 'aws', region: 'us-east-1' }, ctx)
    enrollServerInPrivateMesh(s1.server.id, ctx)
    const broadcast = planRollingBroadcast({ serverIds: [s1.server.id, s2.server.id], command: 'uptime', batchSize: 1 }, ctx)
    expect(broadcast.ok).toBe(true)
    if (broadcast.ok)
      expect(broadcast.batches.length).toBe(2)

    const vpn = buildVpnClientMeshProfile(ctx.teamId, 'chris-mbp')
    expect(vpn.config).toContain('[Interface]')
    expect(vpn.peerCount).toBeGreaterThanOrEqual(1)

    const { project } = createProject({ name: 'Mission Critical', repoUrl: 'https://github.com/hqorgs/mc' }, ctx)
    const dr = planMultiCloudFailover({ projectId: project.id, targetProvider: 'gcp', targetRegion: 'europe-west3' }, ctx)
    expect(dr.ok).toBe(true)
    if (dr.ok)
      expect(dr.steps.length).toBe(6)

    const pm = generateIncidentPostmortem({ title: 'DB Pool Saturation', severity: 'sev2', windowStart: '2026-12-18T10:00:00Z', windowEnd: '2026-12-18T10:25:00Z' }, ctx)
    expect(pm.markdown).toContain('# Post-Mortem: DB Pool Saturation')

    const sb = createEphemeralDemoSandbox({ projectId: project.id, name: 'Enterprise Demo', ttlHours: 1 }, ctx)
    expect(sb.ok).toBe(true)
    expect(reapExpiredDemoSandboxes(new Date(Date.now() + 2 * 3_600_000).toISOString())).toBeGreaterThanOrEqual(1)

    expect(generateLeastPrivilegeIamTemplate('aws', 'ext-123', false).template).toContain('AWS::IAM::Role')
    expect(generateLeastPrivilegeIamTemplate('gcp', 'ext-123', true).template).toContain('compute.instanceAdmin')
  })

  it('computes FinOps unit economics, ARM64/Spot advisor, AI Copilot, Build Doctor v2, job retry, and upstream provider status (#292, #308, #309, #339, #340, #385)', async () => {
    const snap = await getFleetSnapshot({ sample: true })
    const unit = computeUnitEconomics(snap)
    expect(unit.costPerMillionRequestsUsd).toBeNull()
    expect(computeUnitEconomics(snap, 2_000_000).costPerMillionRequestsUsd).toBeGreaterThan(0)
    expect(unit.providerEfficiencyRank.length).toBe(3)

    const arm = analyzeArm64SpotSavings(snap)
    expect(arm.recommendations.length).toBeGreaterThan(0)
    expect(arm.totalMonthlySavingsCents).toBeGreaterThan(0)

    const copilot = await queryOpsCopilot('How much can we save with ARM64 and Hetzner?', ctx.teamId)
    expect(copilot.answer).toContain('save')
    expect(copilot.citations.length).toBeGreaterThan(0)

    const diag = await diagnoseDeploymentWithAi('dep-oom', ['FATAL ERROR: JavaScript heap out of memory sk_live_secret1234567890'], 'abc1234')
    expect(diag.category).toBe('oom')
    expect(diag.antigravityPrompt).not.toContain('sk_live_secret1234567890')

    let runs = 0
    registerInfraJob('r3.retryable', async () => {
      runs++
      if (runs === 1)
        throw new Error('transient error')
    })
    const job = await dispatchInfraJob({ teamId: ctx.teamId, queue: 'webhooks', jobName: 'r3.retryable', payload: {}, maxAttempts: 1 })
    expect(job.status).toBe('dlq')
    const retried = await retryInfraJob(job.id, ctx.teamId)
    expect(retried.ok).toBe(true)
    if (retried.ok)
      expect(retried.job.status).toBe('completed')

    const feeds: Record<string, () => Response> = {
      'health.aws.amazon.com': () => new Response(Buffer.from(`\uFEFF${JSON.stringify([{ summary: 'Increased errors', region_name: 'Ohio' }])}`, 'utf16le')),
      'status.cloud.google.com': () => Response.json([{ external_desc: 'Old', end: '2026-01-01' }]),
      'www.cloudflarestatus.com': () => new Response('busy', { status: 503 }),
    }
    const statuses = await fetchCloudProviderStatuses(async url => feeds[new URL(url).hostname]!())
    expect(statuses.map(s => [s.provider, s.status, s.summary])).toEqual([
      ['aws', 'degraded', '1 open: Increased errors, Ohio'],
      ['gcp', 'operational', 'No open incidents'],
      ['hetzner', 'unknown', 'See the status page'],
      ['cloudflare', 'unknown', 'The status feed did not answer'],
    ])
  })

  it('serves Prometheus /api/metrics, SVG badges, expanded 15-app HQ catalog, and sibling hq.support integration (#351-#365, #376, #382)', async () => {
    const metricsHandler = findRoute('GET', '/metrics')!
    const mRes = await metricsHandler({
      method: 'GET',
      url: 'http://127.0.0.1/api/metrics',
      headers: new Headers(),
      header: () => '',
    }) as Response
    expect(mRes.status).toBe(200)
    expect(await mRes.text()).toContain('infrahq_realtime_channels')

    const badgeHandler = findRoute('GET', '/badge/{slug}')!
    const bRes = await badgeHandler({
      method: 'GET',
      url: 'http://127.0.0.1/api/badge/infrahq-web',
      headers: new Headers(),
      params: { slug: 'infrahq-web' },
      param: () => 'infrahq-web',
      header: () => '',
    }) as Response
    expect(bRes.status).toBe(200)
    expect(bRes.headers.get('content-type')).toContain('image/svg+xml')
    expect(await bRes.text()).toContain('infrahq-web')

    const catalog = listHqEcosystemCatalog(ctx.teamId)
    expect(catalog.length).toBeGreaterThanOrEqual(15)
    expect(catalog.some(c => c.slug === 'guardian')).toBe(true)
    expect(catalog.some(c => c.slug === 'vpn')).toBe(true)
    expect(catalog.some(c => c.slug === 'reportshq')).toBe(true)
    expect(catalog.some(c => c.slug === 'reviewos')).toBe(true)

    // Verify sibling HQ route files when running in local multi-repo workspace
    const appsDir = join(homedir(), 'Code', 'Apps')
    for (const [app, rel] of [
      ['hq.support', 'routes/hq.ts'],
      ['commshq', 'routes/hq.ts'],
      ['bughq', 'routes/hq.ts'],
      ['loghq', 'routes/hq.ts'],
      ['statushq', 'routes/api.ts'],
      ['storagehq', 'routes/hq.ts'],
      ['searchhq', 'routes/hq.ts'],
      ['projectshq', 'routes/hq.ts'],
      ['hqorgs', 'routes/api.ts'],
    ] as const) {
      if (existsSync(join(appsDir, app)))
        expect(existsSync(join(appsDir, app, rel))).toBe(true)
    }
  })
})
