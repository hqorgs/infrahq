/**
 * InfraHQ as a first-class HQ service (`@stacksjs/hq/service` protocol, matching
 * mapshq/routes/hq.ts gold standard) plus root-level `/llms.txt` discovery.
 *
 *   POST /api/cli/connect                  -> { code, approveUrl, confirmCode }
 *   GET  /api/cli/connect/{code}           -> pending | approved + keys (once) | expired
 *   GET  /api/cli/connect/{code}/describe  -> app + team metadata for approval screen
 *   POST /api/cli/connect/{code}/approve   -> approve & issue scoped API + read keys
 *   GET  /api/v1/usage         (read key)  -> [{ meter, used, limit, period, state, upgradeUrl }]
 *   GET  /api/v1/summary       (read key)  -> compact fleet/deploy/spend summary for HQ dashboards
 *   GET  /llms.txt                         -> root LLM discovery file
 */
import { response, route } from '@stacksjs/router'
import { INFRA_PLANS } from '../app/Billing/limits'
import { getDeploymentHubSnapshot } from '../app/Services/DeploymentEngineService'
import { getForgeInventory } from '../app/Services/ForgeServerService'
import { getFleetSnapshot } from '../app/Services/InfraInventoryService'
import { generateConfirmCode, generateOpaqueToken, hashApiToken } from '../app/Support/crypto'
import {
  approveCliConnectSession,
  consumeCliConnectKeysAtomic,
  getCliConnectSession,
  getTeamSubscription,
  insertApiToken,
  insertCliConnectSession,
  listStoredAccounts,
  recordAuditLog,
} from '../app/Support/state-store'
import { authorizeRequest } from '../app/Support/team-permissions'
import { buildLlmsTxt } from '../app/Support/llms-txt'

function jsonNoStore(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

route.get('/llms.txt', () => new Response(buildLlmsTxt(), {
  status: 200,
  headers: { 'content-type': 'text/plain; charset=utf-8' },
}))

route.get('/llms-full.txt', () => new Response(buildLlmsTxt(), {
  status: 200,
  headers: { 'content-type': 'text/plain; charset=utf-8' },
}))

route.get('/sitemap.xml', () => {
  const base = (process.env.APP_URL || 'https://infrahq.org').replace(/\/+$/, '')
  const origin = /^https?:\/\//.test(base) ? base : `https://${base}`
  const lastmod = new Date().toISOString().slice(0, 10)
  const paths = [
    '/',
    '/download',
    '/templates',
    '/trust',
    '/docs',
    '/docs/api',
    '/changelog',
    '/tools/cloud-cost-compare',
    '/tools/config-converter',
    '/tools/vercel-cost-calculator',
    '/compare/vercel',
    '/compare/laravel-forge',
    '/compare/laravel-vapor',
    '/compare/laravel-cloud',
    '/compare/netlify',
  ]
  const urls = paths.map(p => `  <url><loc>${origin}${p}</loc><lastmod>${lastmod}</lastmod><changefreq>weekly</changefreq></url>`).join('\n')
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`
  return new Response(xml, {
    status: 200,
    headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=300' },
  })
})

route.post('/api/public/mcp-demo', async (request: any) => {
  const body = (typeof request?.all === 'function' ? request.all() : request?.jsonBody || {}) as Record<string, any>
  const toolName = String(body?.params?.name || body?.tool || 'infrahq_fleet_overview')
  const allowedTools = new Set(['infrahq_fleet_overview', 'infrahq_spend_breakdown', 'infrahq_posture_findings', 'infrahq_compare_cloud_cost'])
  if (!allowedTools.has(toolName)) {
    return jsonNoStore({ jsonrpc: '2.0', id: body?.id ?? 1, error: { code: -32601, message: `Public demo allows read-only showcase tools only (${[...allowedTools].join(', ')})` } }, 400)
  }
  const snap = await getFleetSnapshot({ sample: true })
  const demoPayloads: Record<string, unknown> = {
    infrahq_fleet_overview: { demo: true, totals: snap.totals, providers: Object.keys(snap.byProvider), sampleResources: snap.resources.slice(0, 3).map(r => ({ name: r.name, provider: r.provider, region: r.region, status: r.status })) },
    infrahq_spend_breakdown: { demo: true, mtdSpendCents: snap.totals.mtdSpendCents, projectedSpendCents: snap.totals.projectedSpendCents, potentialSavingsCents: snap.totals.potentialSavingsCents },
    infrahq_posture_findings: { demo: true, postureScore: snap.totals.postureScore, findings: snap.posture.slice(0, 4).map(f => ({ id: f.id, severity: f.severity, title: f.title, provider: f.provider })) },
    infrahq_compare_cloud_cost: { demo: true, workload: '4 vCPU / 16 GB / 160 GB NVMe', monthlyUsd: { hetzner: 14, aws: 138, gcp: 129, vercelProEquivalent: 240 } },
  }
  return jsonNoStore({
    jsonrpc: '2.0',
    id: body?.id ?? 1,
    result: {
      content: [{ type: 'text', text: JSON.stringify(demoPayloads[toolName], null, 2) }],
    },
  })
}).skipCsrf().rateLimit(30, 'minute')

route.post('/api/cli/connect', (request: any) => {
  const body = (typeof request?.all === 'function' ? request.all() : request?.jsonBody || {}) as Record<string, any>
  const appName = String(body.app || body.name || 'Stacks App').trim().slice(0, 80)
  const code = generateOpaqueToken('ihqconn')
  const confirmCode = generateConfirmCode()
  const now = Date.now()
  const expiresAt = new Date(now + 10 * 60_000).toISOString()

  insertCliConnectSession({
    code,
    confirmCode,
    appName,
    status: 'pending',
    expiresAt,
    createdAt: new Date(now).toISOString(),
  })

  const baseUrl = (process.env.APP_URL || 'https://infrahq.org').replace(/\/+$/, '')
  const origin = /^https?:\/\//.test(baseUrl) ? baseUrl : `https://${baseUrl}`
  return jsonNoStore({
    code,
    confirmCode,
    approveUrl: `${origin}/dashboard/integrations?connect=${encodeURIComponent(code)}`,
    expiresAt,
  })
}).skipCsrf().rateLimit(10, 'minute')

route.get('/api/cli/connect/{code}', (request: any) => {
  const code = String(request?.param?.('code') || request?.params?.code || '')
  const session = getCliConnectSession(code)
  if (!session || Date.parse(session.expiresAt) < Date.now()) {
    return jsonNoStore({ status: 'expired' }, 410)
  }
  if (session.status === 'pending') {
    return jsonNoStore({ status: 'pending', expiresAt: session.expiresAt })
  }
  const consumed = consumeCliConnectKeysAtomic(code)
  const payload = {
    status: 'approved',
    teamId: session.teamId,
    project: session.projectSlug,
    key: consumed.key,
    readKey: consumed.readKey,
  }
  return jsonNoStore(payload)
}).rateLimit(120, 'minute')

route.get('/api/cli/connect/{code}/describe', (request: any) => {
  const auth = authorizeRequest(request, 'hq.connect')
  if (!auth.ok)
    return jsonNoStore({ error: auth.error }, auth.status)
  const code = String(request?.param?.('code') || request?.params?.code || '')
  const session = getCliConnectSession(code)
  if (!session || session.status !== 'pending' || Date.parse(session.expiresAt) < Date.now()) {
    return jsonNoStore({ error: 'This connection request is no longer valid.' }, 404)
  }
  return jsonNoStore({
    app: session.appName,
    expires_at: session.expiresAt,
    teams: [{ id: auth.ctx.teamId, role: auth.ctx.role }],
  })
}).rateLimit(30, 'minute')

route.post('/api/cli/connect/{code}/approve', (request: any) => {
  const auth = authorizeRequest(request, 'hq.connect')
  if (!auth.ok)
    return jsonNoStore({ error: auth.error }, auth.status)
  const code = String(request?.param?.('code') || request?.params?.code || '')
  const body = (typeof request?.all === 'function' ? request.all() : request?.jsonBody || {}) as Record<string, any>
  const session = getCliConnectSession(code)
  if (!session || Date.parse(session.expiresAt) < Date.now()) {
    return jsonNoStore({ error: 'This connection request has expired.', reason: 'expired' }, 410)
  }
  if (session.status !== 'pending') {
    return jsonNoStore({ error: 'This connection was already approved.', reason: 'already_approved' }, 409)
  }
  const confirm = String(body.confirm || '').trim().toUpperCase()
  if (confirm && confirm !== session.confirmCode) {
    return jsonNoStore({ error: 'Confirmation code does not match.', reason: 'confirmation_mismatch' }, 422)
  }

  const projectSlug = String(body.project || session.appName).toLowerCase().replace(/[^a-z0-9-]+/g, '-') || 'infrahq'
  const sendKey = generateOpaqueToken('ihq_live')
  const readKey = generateOpaqueToken('ihq_read')
  const expiresAt = new Date(Date.now() + 90 * 86_400_000).toISOString()

  insertApiToken({
    id: `tok-hq-op-${Date.now().toString(36)}`,
    teamId: auth.ctx.teamId,
    label: `HQ Connect (${session.appName})`,
    tokenHash: hashApiToken(sendKey),
    role: 'operator',
    scopes: ['*'],
    expiresAt,
    createdAt: new Date().toISOString(),
  })
  insertApiToken({
    id: `tok-hq-rd-${Date.now().toString(36)}`,
    teamId: auth.ctx.teamId,
    label: `HQ Read (${session.appName})`,
    tokenHash: hashApiToken(readKey),
    role: 'viewer',
    scopes: ['inventory.view', 'metrics.view', 'spend.view', 'posture.view', 'alerts.view', 'deployments.view', 'servers.view'],
    expiresAt,
    createdAt: new Date().toISOString(),
  })

  approveCliConnectSession(code, auth.ctx.teamId, projectSlug, sendKey, readKey)
  recordAuditLog({
    teamId: auth.ctx.teamId,
    actor: auth.ctx.actorEmail,
    role: auth.ctx.role,
    action: 'hq.cli_connect_approved',
    targetType: 'cli_connect',
    targetId: code,
    metadata: { appName: session.appName, projectSlug },
  })
  return jsonNoStore({ ok: true, project: projectSlug })
}).skipCsrf().rateLimit(10, 'minute')

route.get('/api/v1/usage', async (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonNoStore({ error: auth.error }, auth.status)
  const snap = await getFleetSnapshot({ teamId: auth.ctx.teamId })
  const hub = getDeploymentHubSnapshot(auth.ctx.teamId)
  const forge = getForgeInventory(auth.ctx.teamId)
  const sub = getTeamSubscription(auth.ctx.teamId)
  const planKey = (sub.plan in INFRA_PLANS ? sub.plan : 'team') as keyof typeof INFRA_PLANS
  const plan = INFRA_PLANS[planKey]
  return response.json({
    plan: plan.slug,
    data: [
      { meter: 'cloud_accounts', used: listStoredAccounts(auth.ctx.teamId).length, limit: plan.maxCloudAccounts, period: 'current', state: 'ok', upgradeUrl: 'https://infrahq.org/dashboard/billing' },
      { meter: 'tracked_resources', used: snap.totals.resources, limit: plan.maxResources, period: 'current', state: 'ok', upgradeUrl: 'https://infrahq.org/dashboard/billing' },
      { meter: 'projects', used: hub.projects.length, limit: plan.maxProjects, period: 'current', state: 'ok', upgradeUrl: 'https://infrahq.org/dashboard/billing' },
      { meter: 'servers', used: forge.servers.length, limit: plan.maxServers, period: 'current', state: 'ok', upgradeUrl: 'https://infrahq.org/dashboard/billing' },
    ],
  })
}).rateLimit(60, 'minute')

route.get('/api/v1/summary', async (request: any) => {
  const auth = authorizeRequest(request, 'inventory.view')
  if (!auth.ok)
    return jsonNoStore({ error: auth.error }, auth.status)
  const snap = await getFleetSnapshot({ teamId: auth.ctx.teamId })
  const hub = getDeploymentHubSnapshot(auth.ctx.teamId)
  const forge = getForgeInventory(auth.ctx.teamId)
  return response.json({
    service: 'infrahq',
    teamId: auth.ctx.teamId,
    resources: snap.totals.resources,
    degraded: snap.totals.degraded,
    projectedSpendCents: snap.totals.projectedSpendCents,
    potentialSavingsCents: snap.totals.potentialSavingsCents,
    postureScore: snap.totals.postureScore,
    openAlerts: snap.totals.openAlerts,
    projects: hub.projects.length,
    activeDeployments: hub.deployments.filter(d => d.status === 'live').length,
    servers: forge.servers.length,
    activeFreeze: Boolean(hub.activeFreeze),
  })
}).rateLimit(120, 'minute')
