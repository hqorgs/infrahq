import type { HqServiceSlug } from '../../app/Support/state-store'
import { response, route } from '@stacksjs/router'
import { buildCommsHqDnsRecords, connectHqService, listHqEcosystemCatalog, previewTsCloudPlanDiff } from '../../app/Services/ServerlessAndAiService'
import { guard, readBody } from '../../app/Support/http'

// --- Vapor / Cloud Plan Diff & HQ Suite Federation ---

route.post('/plan-diff', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const diff = previewTsCloudPlanDiff({
    environment: String(body.environment || 'production'),
    mode: body.mode === 'serverless' ? 'serverless' : 'server',
    provider: (body.provider === 'aws' || body.provider === 'gcp' ? body.provider : 'hetzner'),
    region: String(body.region || 'fsn1'),
    enableNatGateway: Boolean(body.enableNatGateway),
    enableManagedPostgres: Boolean(body.enableManagedPostgres),
    warmConcurrency: body.warmConcurrency !== undefined ? Number(body.warmConcurrency) : 0,
    customDomain: body.customDomain ? String(body.customDomain) : undefined,
  })
  return response.json({ ok: true, data: diff })
})

route.get('/hq/catalog', (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return response.json({ data: listHqEcosystemCatalog(g.ctx.teamId) })
})

route.post('/hq/connect', (request: any) => {
  const g = guard(request, 'hq.connect')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.service)
    return response.json({ ok: false, error: 'HQ service slug is required' }, 400)
  const conn = connectHqService({
    service: String(body.service) as HqServiceSlug,
    url: body.url ? String(body.url) : undefined,
    projectSlug: body.projectSlug ? String(body.projectSlug) : undefined,
    sendKey: body.sendKey ? String(body.sendKey) : undefined,
    readKey: body.readKey ? String(body.readKey) : undefined,
  }, g.ctx)
  return response.json({
    ok: true,
    data: { id: conn.id, service: conn.service, url: conn.url, projectSlug: conn.projectSlug, status: conn.status, connectedAt: conn.connectedAt },
  }, 201)
})

route.post('/hq/commshq/dns-preview', (request: any) => {
  const g = guard(request, 'domains.view')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.domain)
    return response.json({ ok: false, error: 'domain is required' }, 400)
  return response.json({ ok: true, data: buildCommsHqDnsRecords(String(body.domain)) })
})
