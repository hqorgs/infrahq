import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { route } from '@stacksjs/router'
import { resetStateStoreForTests } from '../app/Support/state-store'

const BASE = 'http://127.0.0.1:3570'
let tmpDir = ''
let prevStateDb: string | undefined

// What the dashboard sends: the router's double-submit CSRF cookie, repeated
// in a header on every unsafe request (resources/functions/api.ts).
const CSRF = 'e2e0'.repeat(16)

async function http(method: string, path: string, body?: unknown, headers: Record<string, string> = {}, opts: { csrf?: boolean } = {}) {
  const hdrs = new Headers({ accept: 'application/json', ...headers })
  if (body !== undefined && !hdrs.has('content-type'))
    hdrs.set('content-type', 'application/json')
  if ((opts.csrf ?? true) && !['GET', 'HEAD', 'OPTIONS'].includes(method) && !hdrs.has('authorization')) {
    hdrs.set('cookie', `X-CSRF-Token=${CSRF}`)
    hdrs.set('x-csrf-token', CSRF)
  }
  const req = new Request(`${BASE}${path}`, {
    method,
    headers: hdrs,
    body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
  })
  const res = await (route as unknown as { handleRequest: (request: Request) => Promise<Response> }).handleRequest(req)
  const text = await res.text()
  let json: any = null
  const ct = res.headers.get('content-type') || ''
  if (text && (ct.includes('json') || text.trim().startsWith('{') || text.trim().startsWith('['))) {
    try {
      json = JSON.parse(text)
    }
    catch {
      json = null
    }
  }
  return { status: res.status, headers: res.headers, text, json }
}

beforeAll(async () => {
  prevStateDb = process.env.INFRAHQ_STATE_DB
  tmpDir = mkdtempSync(join(tmpdir(), 'infrahq-e2e-http-'))
  process.env.INFRAHQ_STATE_DB = join(tmpDir, 'e2e.sqlite')
  process.env.APP_ENV = 'test'
  process.env.APP_KEY = 'e2e-live-http-test-key-0123456789'
  delete process.env.INFRAHQ_REQUIRE_AUTH
  resetStateStoreForTests()

  // Mount all route groups matching app/Routes.ts
  await route.group({ prefix: '/api/envoyer' }, async () => {
    await import('../routes/envoyer')
  })
  await route.group({ prefix: '/api/vapor' }, async () => {
    await import('../routes/vapor')
  })
  await route.group({ prefix: '/api/cloud' }, async () => {
    await import('../routes/cloud')
  })
  await route.group({ prefix: '/api/forge' }, async () => {
    await import('../routes/forge')
  })
  await route.group({ prefix: '/api' }, async () => {
    await import('../routes/api')
    await import('../routes/vercel-netlify')
  })
  await import('../routes/round10')
})

afterAll(() => {
  resetStateStoreForTests()
  if (prevStateDb === undefined)
    delete process.env.INFRAHQ_STATE_DB
  else
    process.env.INFRAHQ_STATE_DB = prevStateDb
  rmSync(tmpDir, { recursive: true, force: true })
})

describe('Live HTTP E2E: Provisioning, Zero-Downtime Envoyer, Ops & Multi-Compat', () => {
  it('serves health, readiness, Prometheus metrics, install.sh, status page, and SSE stream', async () => {
    const health = await http('GET', '/healthz')
    expect(health.status).toBe(200)
    expect(health.json?.status).toBe('ok')

    const ready = await http('GET', '/readyz')
    expect(ready.status).toBe(200)
    expect(ready.json?.ready).toBe(true)

    const metrics = await http('GET', '/metrics')
    expect(metrics.status).toBe(200)
    expect(metrics.text).toContain('infrahq_realtime_channels')

    const installer = await http('GET', '/install.sh')
    expect(installer.status).toBe(200)
    expect(installer.text).toContain('#!/usr/bin/env bash')

    const statusPage = await http('GET', '/status/infrahq-web')
    expect(statusPage.status).toBe(200)
    expect(statusPage.text).toContain('InfraHQ')

    const sse = await http('GET', '/api/events/stream?oneshot=1')
    expect(sse.status).toBe(200)
    expect(sse.headers.get('content-type') || '').toContain('text/event-stream')
    expect(sse.text).toContain('event: connected')
  })

  it('serves all 4 ecosystem OpenAPI 3.1 specs (Forge, Vapor, Cloud, Envoyer)', async () => {
    for (const specPath of [
      '/api/forge/openapi.json',
      '/api/vapor/openapi.json',
      '/api/cloud/openapi.json',
      '/api/envoyer/openapi.json',
    ]) {
      const res = await http('GET', specPath)
      expect(res.status).toBe(200)
      expect(res.json?.openapi).toBe('3.1.0')
      expect(Object.keys(res.json?.paths || {}).length).toBeGreaterThan(3)
    }
  })

  it('refuses a browser write that does not repeat the CSRF token, on the dashboard API and every compat API', async () => {
    for (const [path, body] of [
      ['/api/servers', { name: 'csrf-box', provider: 'hetzner', region: 'fsn1' }],
      ['/api/vapor/projects', { name: 'csrf' }],
      ['/api/cloud/applications', {}],
      ['/api/envoyer/projects', { name: 'csrf' }],
      ['/api/vercel/v9/projects', { name: 'csrf' }],
      ['/api/security/secret-scan', { payload: 'x' }],
    ] as const) {
      const res = await http('POST', path, body, { cookie: 'infrahq_session=stolen' }, { csrf: false })
      expect(`${path} ${res.status}`).toBe(`${path} 403`)
    }
  })

  it('provisions BYOC servers and ALL polyglot Pantry 1-click stacks (laravel, rails, nextjs, fastapi, go)', async () => {
    const srvRes = await http('POST', '/api/servers', {
      name: 'e2e-hetzner-box',
      provider: 'hetzner',
      region: 'fsn1',
      vcpus: 4,
      memoryGb: 16,
    })
    expect(srvRes.status).toBe(201)
    expect(srvRes.json?.ok).toBe(true)
    expect(srvRes.json?.data?.server?.name).toBe('e2e-hetzner-box')
    expect(srvRes.json?.data?.hardeningScript).toContain('ufw')

    const stacks = [
      { framework: 'laravel', expectedToken: 'php' },
      { framework: 'rails', expectedToken: 'ruby' },
      { framework: 'nextjs', expectedToken: 'bun' },
      { framework: 'fastapi', expectedToken: 'python' },
      { framework: 'go', expectedToken: 'go' },
    ]
    for (const st of stacks) {
      const res = await http('POST', '/api/stacks/provision', {
        framework: st.framework,
        name: `e2e-${st.framework}-srv`,
        domain: `e2e-${st.framework}.infrahq.app`,
        provider: 'hetzner',
        region: 'fsn1',
      })
      expect(res.status).toBe(200)
      expect(res.json?.ok).toBe(true)
      expect(res.json?.data?.server?.name).toBe(`e2e-${st.framework}-srv`)
      expect(String(res.json?.data?.depsYaml || '').toLowerCase()).toContain(st.expectedToken)
      expect(String(res.json?.data?.atomicDeployScript || '')).toContain('ln -sfn')
    }
  })

  it('runs complete Laravel Envoyer zero-downtime release, health auto-rollback, instant rollback, heartbeat & webhook over HTTP', async () => {
    const listRes = await http('GET', '/api/envoyer/projects')
    expect(listRes.status).toBe(200)
    expect(listRes.json?.projects?.length).toBeGreaterThanOrEqual(1)
    const project = listRes.json.projects[0]

    // 1. Trigger zero-downtime deployment
    const dep1 = await http('POST', `/api/envoyer/projects/${project.id}/deployments`, {
      branch: project.branch,
      commitSha: 'e2e1111',
      commitMessage: 'feat: live e2e atomic release 1',
    })
    expect(dep1.status).toBe(201)
    expect(dep1.json?.deployment?.status).toBe('finished')
    const rel1 = dep1.json.deployment.releaseId

    // 2. Trigger second deployment with simulated health check failure -> auto-rollback
    const depFail = await http('POST', `/api/envoyer/projects/${project.id}/deployments`, {
      branch: project.branch,
      commitSha: 'bad9999',
      simulateHealthFailure: true,
    })
    expect(depFail.status).toBe(201)
    expect(depFail.json?.deployment?.status).toBe('rolled_back')
    const afterFail = await http('GET', `/api/envoyer/projects/${project.id}`)
    expect(afterFail.json?.project?.currentReleaseId).toBe(rel1)

    // 3. Stream SSE for deployment
    const sse = await http('GET', `/api/envoyer/deployments/${dep1.json.deployment.id}/stream`)
    expect(sse.status).toBe(200)
    expect(sse.headers.get('content-type') || '').toContain('text/event-stream')
    expect(sse.text).toContain('event: done')

    // 4. 3-Region Health Probe
    const probe = await http('POST', `/api/envoyer/projects/${project.id}/health-check`)
    expect(probe.status).toBe(200)
    expect(probe.json?.ok).toBe(true)
    expect(probe.json?.status).toBe('healthy')
    expect(probe.json?.regions?.length).toBe(3)

    // 5. Instant <1s symlink rollback
    const rb = await http('POST', `/api/envoyer/projects/${project.id}/deployments/${dep1.json.deployment.id}/rollback`)
    expect(rb.status).toBe(201)
    expect(rb.json?.deployment?.status).toBe('finished')
    expect(rb.json?.deployment?.durationMs).toBeLessThan(1000)

    // 6. Unauthenticated Cron Heartbeat & Push-to-Deploy Webhook work even under strict auth
    const hbCreate = await http('POST', `/api/envoyer/projects/${project.id}/heartbeats`, {
      name: 'E2E Cron Heartbeat',
      intervalMinutes: 15,
    })
    expect(hbCreate.status).toBe(201)
    const hbToken = hbCreate.json.heartbeat.token
    const deployToken = afterFail.json.project.deployToken

    process.env.INFRAHQ_REQUIRE_AUTH = '1'
    try {
      const ping = await http('POST', `/api/envoyer/heartbeats/${hbToken}`)
      expect(ping.status).toBe(200)
      expect(ping.json?.status).toBe('healthy')
      expect(ping.json?.totalPings).toBe(1)

      const whDeploy = await http('POST', `/api/envoyer/deploy/${deployToken}`, {
        ref: 'refs/heads/main',
        commitSha: 'wh77777',
      })
      expect(whDeploy.status).toBe(201)
      expect(whDeploy.json?.deployment?.status).toBe('finished')
    }
    finally {
      delete process.env.INFRAHQ_REQUIRE_AUTH
    }
  })

  it('reconciles vapor.yml, evaluates FinOps pre-flight, audits drift, and runs competitor dry-run import', async () => {
    const vaporRes = await http('POST', '/api/vapor/manifest/apply', {
      yaml: 'name: e2e-vapor-shop\nenvironments:\n  production:\n    runtime: php-8.4:al2\n    memory: 1024\n    warm: 2\n',
    })
    expect(vaporRes.status).toBe(201)
    expect(vaporRes.json?.project_name).toBe('e2e-vapor-shop')

    const preflight = await http('POST', '/api/finops/preflight', {
      provider: 'aws',
      instanceType: 't3.medium',
      includeNatGateway: true,
      currentMonthlySpendCents: 12000,
    })
    expect(preflight.status).toBe(200)
    expect(preflight.json?.warnings?.length).toBeGreaterThan(0)

    const drift = await http('POST', '/api/pantry/drift-audit', {
      servers: [{ id: 'srv-1', name: 'web-01', installed: { php: '8.2.0', bun: '1.3.10' } }],
    })
    expect(drift.status).toBe(200)
    expect(drift.json?.scannedServers).toBe(1)

    const imp = await http('POST', '/api/import/provider', {
      provider: 'forge',
      dryRun: true,
    })
    expect(imp.status).toBe(201)
    expect(imp.json?.provider).toBe('forge')
    expect(imp.json?.items?.length).toBeGreaterThanOrEqual(1)

    const tf = await http('GET', '/api/export/terraform')
    expect(tf.status).toBe(200)
    expect(tf.text).toContain('terraform')
  })

  it('transpiles every <script> block in every resources/**/*.stx view with zero syntax errors', () => {
    const transpiler = new Bun.Transpiler({ loader: 'ts' })
    const files: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry)
        if (statSync(full).isDirectory())
          walk(full)
        else if (full.endsWith('.stx'))
          files.push(full)
      }
    }
    walk(join(process.cwd(), 'resources'))
    expect(files.length).toBeGreaterThan(20)
    const errors: string[] = []
    for (const file of files) {
      const src = readFileSync(file, 'utf8')
      for (const match of src.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
        try {
          transpiler.transformSync(match[2]!)
        }
        catch (err: any) {
          errors.push(`${file} (${match[1] || 'script'}): ${err?.message || String(err)}`)
        }
      }
    }
    expect(errors).toEqual([])
  })

  it('persists AWS $1,000 pool and GCP $100/mo credits and computes exact net out-of-pocket spend', async () => {
    const saveRes = await http('POST', '/api/credits', {
      aws: { mode: 'pool', balanceUsd: 1000, label: 'AWS Promotional Credits' },
      gcp: { mode: 'monthly', monthlyAllowanceUsd: 100, label: 'Google Cloud Monthly Credits' },
      hetzner: { mode: 'pool', balanceUsd: 0 },
    })
    expect(saveRes.status).toBe(200)
    expect(saveRes.json?.data?.aws?.balanceUsd).toBe(1000)
    expect(saveRes.json?.data?.gcp?.monthlyAllowanceUsd).toBe(100)

    const spendRes = await http('GET', '/api/spend')
    expect(spendRes.status).toBe(200)
    const d = spendRes.json?.data
    expect(d.byProvider.aws.grossProjectedCents).toBeGreaterThan(0)
    expect(d.byProvider.aws.credit.balanceCents).toBe(100_000)
    expect(d.byProvider.aws.projectedCents).toBe(0) // $392 baseline AWS fully covered by $1,000 pool
    expect(d.byProvider.aws.credit.runwayMonths).toBeGreaterThan(2)

    expect(d.byProvider.gcp.grossProjectedCents).toBe(29_600) // $296 baseline GCP
    expect(d.byProvider.gcp.credit.monthlyAllowanceCents).toBe(10_000) // $100/mo credit
    expect(d.byProvider.gcp.creditAppliedProjectedCents).toBe(10_000)
    expect(d.byProvider.gcp.projectedCents).toBe(19_600) // $296 - $100 = $196 net

    expect(d.byProvider.hetzner.projectedCents).toBe(d.byProvider.hetzner.grossProjectedCents)
    expect(d.projectedSpendCents).toBe(d.grossProjectedSpendCents - d.creditAppliedProjectedCents)

    const accRes = await http('GET', '/api/accounts')
    expect(accRes.status).toBe(200)
    expect(accRes.json?.credits?.aws?.balanceUsd).toBe(1000)
    expect(accRes.json?.credits?.gcp?.monthlyAllowanceUsd).toBe(100)
    expect(accRes.json?.localDetected).toBeTruthy()
  })

  it('enforces production-safe savings advisor, credit auto-burn low-runway alerts, orphan hygiene, and confirmed deletes', async () => {
    const { analyzeArm64SpotSavings, findOrphanedResources } = await import('../app/Services/InfraInventoryService')
    const fakeSnap: any = {
      byProvider: {
        aws: { projectedCents: 0, creditAppliedProjectedCents: 18400 },
        gcp: { projectedCents: 0, creditAppliedProjectedCents: 611 },
        hetzner: { projectedCents: 4535, creditAppliedProjectedCents: 0 },
      },
      resources: [
        { id: 'aws-prod', externalId: 'i-1', provider: 'aws', kind: 'compute', name: 'hq-production-app', region: 'us-east-1', status: 'running', instanceType: 'r8g.xlarge', vcpus: 4, monthlyCents: 18400, tags: {} },
        { id: 'gcp-micro', externalId: 'g-1', provider: 'gcp', kind: 'compute', name: 'statushq-probe-eu', region: 'europe-west3', status: 'running', instanceType: 'e2-micro', vcpus: 2, monthlyCents: 611, tags: {} },
        { id: 'hz-stopped', externalId: 'h-1', provider: 'hetzner', kind: 'compute', name: 'old-app', region: 'fsn1', status: 'stopped', instanceType: 'cpx32', vcpus: 4, monthlyCents: 4535, tags: {} },
        { id: 'hz-fw', externalId: 'fw-1', provider: 'hetzner', kind: 'firewall', name: 'deleted-host-fw', region: 'fsn1', status: 'running', monthlyCents: 0, tags: {} },
      ],
    }
    const adv = analyzeArm64SpotSavings(fakeSnap)
    // Never recommends Spot for production host or cax41 for tiny e2-micro!
    expect(adv.recommendations.some(r => r.resourceName === 'hq-production-app')).toBe(false)
    expect(adv.recommendations.some(r => r.resourceName === 'statushq-probe-eu')).toBe(false)
    // Flags stopped Hetzner server as immediate cash savings
    const stoppedRec = adv.recommendations.find(r => r.resourceName === 'old-app')
    expect(stoppedRec?.strategy).toBe('stopped-server')
    expect(stoppedRec?.savingsKind).toBe('cash')
    expect(stoppedRec?.monthlySavingsCents).toBe(4535)

    // Detects orphaned firewall whose host was deleted
    const orphans = findOrphanedResources(fakeSnap.resources)
    expect(orphans.length).toBe(1)
    expect(orphans[0]?.name).toBe('deleted-host-fw')

    // Confirmed delete guard rejects wrong confirmName with HTTP 400
    const badDel = await http('POST', '/api/resources/aws:stacks-prod:ec2:us-east-1:i-08a4f91e/action', {
      action: 'delete',
      confirmName: 'wrong-name',
    })
    expect(badDel.status).toBe(400)

    // Posture remediate dry-run returns CLI preview cleanly
    const posRes = await http('GET', '/api/posture')
    const firstFindingId = posRes.json?.data?.findings?.[0]?.id
    expect(firstFindingId).toBeTruthy()
    const dryRem = await http('POST', `/api/posture/${encodeURIComponent(firstFindingId)}/remediate`, { execute: false })
    expect(dryRem.status).toBe(200)
    expect(dryRem.json?.dryRun).toBe(true)
    expect(String(dryRem.json?.command || '').length).toBeGreaterThan(5)
  })
})
