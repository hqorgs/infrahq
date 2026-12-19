#!/usr/bin/env bun
/**
 * Real Mac Unified Multi-Cloud E2E Verification (AWS + GCP + Hetzner)
 *
 * Strictly READ-ONLY: never creates, modifies, or deletes any cloud resource,
 * and never prints raw credentials or tokens.
 *
 * Usage:
 *   INFRAHQ_LIVE_LOCAL=1 bun run scripts/e2e-live-multicloud.ts
 */
import { route } from '@stacksjs/router'
import { detectLocalCapabilities, discoverLocalCloudProfiles, discoverLocalStacksProjects } from '../app/Desktop/local-discovery'
import { renderDailySpendChart, renderFleetWorldMap } from '../app/Services/ChartsAndMapsService'
import { clearLiveFleetCache, getFleetSnapshot } from '../app/Services/InfraInventoryService'

process.env.INFRAHQ_LIVE_LOCAL = '1'
process.env.APP_ENV = 'local'

await import('../routes/api')
await import('../routes/round4')

interface E2eCheck {
  name: string
  ok: boolean
  ms: number
  detail: string
}

const checks: E2eCheck[] = []

async function verify(name: string, fn: () => Promise<string> | string): Promise<void> {
  const t0 = performance.now()
  try {
    const detail = await fn()
    checks.push({ name, ok: true, ms: Number((performance.now() - t0).toFixed(1)), detail })
  }
  catch (err) {
    checks.push({
      name,
      ok: false,
      ms: Number((performance.now() - t0).toFixed(1)),
      detail: err instanceof Error ? err.message : String(err),
    })
  }
}

function findRouteHandler(method: string, path: string): any {
  const routes = (route as any).routes || []
  const bare = path.replace(/^\/api/, '')
  const match = routes.find((r: any) => String(r.method).toUpperCase() === method.toUpperCase() && (r.path === path || r.path === bare || r.url === path))
  if (!match)
    throw new Error(`Route not found: ${method} ${path}`)
  return match.handler
}

function mockRequest(opts: { method?: string, query?: Record<string, string>, body?: Record<string, unknown> } = {}): any {
  const q = opts.query || {}
  const body = opts.body || {}
  const qs = new URLSearchParams(q).toString()
  return {
    method: opts.method || 'GET',
    url: `http://127.0.0.1:4400/api/test${qs ? `?${qs}` : ''}`,
    headers: new Headers({ 'content-type': 'application/json' }),
    header: (k: string) => (k.toLowerCase() === 'content-type' ? 'application/json' : ''),
    query: (k: string) => q[k],
    get: (k: string) => q[k] ?? '',
    all: () => body,
    jsonBody: body,
  }
}

function assertNoSecretLeak(text: string, label: string): void {
  const patterns = [
    /AKIA[0-9A-Z]{16}/,
    /ya29\.[A-Za-z0-9._-]{20,}/,
    /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/,
  ]
  for (const re of patterns) {
    if (re.test(text))
      throw new Error(`Secret pattern ${re} leaked in ${label}`)
  }
}

await verify('1. local-mac-discovery', () => {
  const profiles = discoverLocalCloudProfiles()
  const providers = new Set(profiles.map(p => p.provider))
  const projects = discoverLocalStacksProjects()
  const caps = detectLocalCapabilities()
  for (const p of ['aws', 'gcp', 'hetzner'] as const) {
    if (!providers.has(p))
      throw new Error(`Missing discovered local profile for provider: ${p}`)
  }
  return `discovered ${profiles.length} cloud profiles (${[...providers].join(', ')}), ${projects.length} Stacks apps, CLIs=[${caps.clis.join(', ')}]`
})

let liveSnap: Awaited<ReturnType<typeof getFleetSnapshot>> | null = null

await verify('2. unified-live-snapshot-aws-gcp-hetzner', async () => {
  clearLiveFleetCache()
  liveSnap = await getFleetSnapshot({ refresh: true })
  if (liveSnap.source !== 'live')
    throw new Error(`Expected source="live", got "${liveSnap.source}"`)
  if (liveSnap.byProvider.aws.resources <= 0)
    throw new Error('Expected > 0 live AWS resources')
  if (liveSnap.byProvider.gcp.resources <= 0)
    throw new Error('Expected > 0 live GCP resources')
  if (liveSnap.byProvider.hetzner.resources <= 0)
    throw new Error('Expected > 0 live Hetzner resources')
  assertNoSecretLeak(JSON.stringify(liveSnap), 'getFleetSnapshot')
  return `LIVE total=${liveSnap.totals.resources} (AWS=${liveSnap.byProvider.aws.resources}, GCP=${liveSnap.byProvider.gcp.resources}, Hetzner=${liveSnap.byProvider.hetzner.resources}), MTD=$${(liveSnap.totals.mtdSpendCents / 100).toFixed(2)}, Projected=$${(liveSnap.totals.projectedSpendCents / 100).toFixed(2)}/mo, Posture=${liveSnap.totals.postureScore}/100 (${liveSnap.posture.length} findings)`
})

await verify('3. swr-cache-warm-speed', async () => {
  const t0 = performance.now()
  const cached = await getFleetSnapshot()
  const elapsed = performance.now() - t0
  if (cached.source !== 'live' || cached.totals.resources !== liveSnap?.totals.resources)
    throw new Error('Cached live snapshot mismatch')
  if (elapsed > 250)
    throw new Error(`Expected warm cache < 250ms, took ${elapsed.toFixed(1)}ms`)
  return `warm SWR hit in ${elapsed.toFixed(2)}ms (${cached.totals.resources} resources)`
})

await verify('4. svg-world-map-and-spend-chart-on-live-data', () => {
  if (!liveSnap)
    throw new Error('No live snapshot')
  const mapSvg = renderFleetWorldMap(liveSnap)
  const chartSvg = renderDailySpendChart(liveSnap)
  if (!mapSvg.includes('<svg') || !chartSvg.includes('<svg'))
    throw new Error('SVG render failed on live fleet')
  return `mapSvg=${mapSvg.length}B chartSvg=${chartSvg.length}B`
})

await verify('5. http-api-overview-resources-spend-posture', async () => {
  const overviewHandler = findRouteHandler('GET', '/api/overview')
  const overviewRes = await overviewHandler(mockRequest()) as Response
  if (overviewRes.status !== 200)
    throw new Error(`/api/overview returned HTTP ${overviewRes.status}`)
  const overviewText = await overviewRes.text()
  assertNoSecretLeak(overviewText, '/api/overview')
  const overview = JSON.parse(overviewText)
  const snap = overview.fleet || overview.snapshot || overview.data || overview
  if (snap.source !== 'live')
    throw new Error(`/api/overview source was "${snap.source}" instead of "live"`)

  const resourcesHandler = findRouteHandler('GET', '/api/resources')
  const counts: Record<string, number> = {}
  for (const p of ['aws', 'gcp', 'hetzner']) {
    const res = await resourcesHandler(mockRequest({ query: { provider: p } })) as Response
    if (res.status !== 200)
      throw new Error(`/api/resources?provider=${p} returned HTTP ${res.status}`)
    const txt = await res.text()
    assertNoSecretLeak(txt, `/api/resources?provider=${p}`)
    const json = JSON.parse(txt)
    const list = json.resources || json.data?.resources || (Array.isArray(json.data) ? json.data : [])
    counts[p] = list.length
    if (list.length <= 0)
      throw new Error(`/api/resources?provider=${p} returned 0 resources`)
    if (!list.every((r: any) => r.provider === p))
      throw new Error(`/api/resources?provider=${p} leaked cross-provider resources`)
  }

  const spendHandler = findRouteHandler('GET', '/api/spend')
  const spendRes = await spendHandler(mockRequest()) as Response
  if (spendRes.status !== 200)
    throw new Error(`/api/spend returned HTTP ${spendRes.status}`)
  const spendTxt = await spendRes.text()
  assertNoSecretLeak(spendTxt, '/api/spend')

  const postureHandler = findRouteHandler('GET', '/api/posture')
  const postureRes = await postureHandler(mockRequest()) as Response
  if (postureRes.status !== 200)
    throw new Error(`/api/posture returned HTTP ${postureRes.status}`)
  const postureTxt = await postureRes.text()
  assertNoSecretLeak(postureTxt, '/api/posture')

  return `/api/overview=LIVE, /api/resources AWS=${counts.aws} GCP=${counts.gcp} Hetzner=${counts.hetzner}, /api/spend=200, /api/posture=200`
})

await verify('6. http-api-mcp-live-fleet-tool', async () => {
  const mcpHandler = findRouteHandler('POST', '/api/mcp')
  const res = await mcpHandler(mockRequest({
    method: 'POST',
    body: {
      jsonrpc: '2.0',
      id: 99,
      method: 'tools/call',
      params: { name: 'fleet_overview', arguments: {} },
    },
  })) as Response
  if (res.status !== 200)
    throw new Error(`/api/mcp returned HTTP ${res.status}`)
  const txt = await res.text()
  assertNoSecretLeak(txt, '/api/mcp')
  const json = JSON.parse(txt)
  const payload = JSON.parse(json.result?.content?.[0]?.text || '{}')
  if (!payload.byProvider?.aws?.resources || !payload.byProvider?.gcp?.resources || !payload.byProvider?.hetzner?.resources)
    throw new Error(`MCP fleet_overview missing unified AWS/GCP/Hetzner data: ${txt.slice(0, 200)}`)
  return `MCP fleet_overview LIVE: total=${payload.totals?.resources} (AWS=${payload.byProvider.aws.resources}, GCP=${payload.byProvider.gcp.resources}, Hetzner=${payload.byProvider.hetzner.resources})`
})

const failed = checks.filter(c => !c.ok)
const summary = {
  ok: failed.length === 0,
  passed: checks.length - failed.length,
  failed: failed.length,
  checks,
  unifiedSnapshotSample: liveSnap
    ? {
        source: liveSnap.source,
        connectedProviders: liveSnap.connectedProviders,
        totals: liveSnap.totals,
        byProvider: liveSnap.byProvider,
        spend: liveSnap.spend,
        computeInstances: liveSnap.resources
          .filter(r => r.kind === 'compute')
          .map(r => ({
            provider: r.provider,
            account: r.accountLabel,
            name: r.name,
            region: r.region,
            status: r.status,
            type: r.instanceType,
            ipv4: r.ipv4,
            sshCommand: r.sshCommand,
          })),
        postureFindings: liveSnap.posture.map(f => ({
          provider: f.provider,
          severity: f.severity,
          title: f.title,
          resource: f.resourceName,
        })),
      }
    : null,
}

console.log(JSON.stringify(summary, null, 2))
if (failed.length > 0)
  process.exit(1)
