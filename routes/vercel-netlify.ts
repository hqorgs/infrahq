/**
 * Vercel REST API (`/api/vercel/*`), Netlify REST API (`/api/netlify/*`),
 * and 1-Click Competitor Provider Importer (`POST /api/import/provider`) (#889, #890, #891).
 */
import { route } from '@stacksjs/router'
import {
  compatJson,
  compatValidationError,
  guardCompat,
  readCompatBody,
  readCompatParam,
  readCompatQuery,
} from '../app/Services/Compat/CompatHttp'
import {
  addVercelProjectDomain,
  createNetlifyDnsZone,
  createNetlifySite,
  createNetlifySiteDeploy,
  createVercelProject,
  importFromCompetitorProvider,
  isFailure,
  listNetlifyDnsZones,
  listNetlifyForms,
  listNetlifySiteDeploys,
  listNetlifySites,
  listVercelDeployments,
  listVercelProjectDomains,
  listVercelProjectEnv,
  listVercelProjects,
  triggerVercelDeployment,
  upsertVercelProjectEnv,
} from '../app/Services/Compat/VercelNetlifyCompatService'

// --- Vercel REST API Shim (/api/vercel/*) ---

const VERCEL_CODES: Record<number, string> = { 400: 'bad_request', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 429: 'rate_limited' }

/** The answer as Vercel words it, a refusal included. */
function vercelAnswer(result: object, status = 200) {
  const headers = { 'x-infrahq-compat': 'vercel' }
  return isFailure(result)
    ? compatJson({ error: { code: VERCEL_CODES[result.status] ?? 'request_refused', message: result.error } }, result.status, headers)
    : compatJson(result, status, headers)
}

/** The same for Netlify, which answers `{ code, message }`. */
function netlifyAnswer(result: object | null, status = 200) {
  const headers = { 'x-infrahq-compat': 'netlify' }
  if (!result)
    return compatJson({ code: 404, message: 'Not Found' }, 404, headers)
  return isFailure(result)
    ? compatJson({ code: result.status, message: result.error }, result.status, headers)
    : compatJson(result, status, headers)
}

route.get('/vercel/v2/user', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'vercel')
  if (g.denied)
    return g.denied
  return compatJson({
    user: {
      uid: g.ctx.userId,
      email: g.ctx.actorEmail,
      username: g.ctx.actorEmail.split('@')[0] || 'operator',
      name: g.ctx.actorEmail.split('@')[0] || 'Operator',
      defaultTeamId: g.ctx.teamId,
    },
  }, 200, { 'x-infrahq-compat': 'vercel' })
})

route.get('/vercel/v9/projects', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'vercel')
  if (g.denied)
    return g.denied
  return compatJson({ projects: listVercelProjects(g.ctx.teamId) }, 200, { 'x-infrahq-compat': 'vercel' })
})

route.post('/vercel/v9/projects', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'vercel')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  if (!body.name)
    return compatJson({ error: { code: 'bad_request', message: 'Project name is required' } }, 400, { 'x-infrahq-compat': 'vercel' })
  return compatJson(createVercelProject(body as any, g.ctx), 201, { 'x-infrahq-compat': 'vercel' })
})

route.get('/vercel/v6/deployments', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'vercel')
  if (g.denied)
    return g.denied
  const projectId = readCompatQuery(request, 'projectId') || undefined
  return compatJson({ deployments: listVercelDeployments(g.ctx.teamId, projectId) }, 200, { 'x-infrahq-compat': 'vercel' })
})

route.post('/vercel/v13/deployments', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'vercel')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return vercelAnswer(triggerVercelDeployment(body as any, g.ctx), 201)
})

route.get('/vercel/v9/projects/{id}/env', (request: any) => {
  const g = guardCompat(request, 'secrets.manage', 'vercel')
  if (g.denied)
    return g.denied
  const envs = listVercelProjectEnv(readCompatParam(request, 'id'), g.ctx.teamId)
  return envs ? compatJson({ envs }, 200, { 'x-infrahq-compat': 'vercel' }) : compatJson({ error: { code: 'not_found', message: 'Project not found' } }, 404)
})

route.post('/vercel/v10/projects/{id}/env', (request: any) => {
  const g = guardCompat(request, 'secrets.manage', 'vercel')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  if (!body.key)
    return compatJson({ error: { code: 'bad_request', message: 'Env key is required' } }, 400)
  return vercelAnswer(upsertVercelProjectEnv(readCompatParam(request, 'id'), body as any, g.ctx), 201)
})

route.get('/vercel/v9/projects/{id}/domains', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'vercel')
  if (g.denied)
    return g.denied
  const domains = listVercelProjectDomains(readCompatParam(request, 'id'), g.ctx.teamId)
  return vercelAnswer(domains ? { domains } : { failed: true, status: 404, error: 'Project not found' })
})

route.post('/vercel/v10/projects/{id}/domains', (request: any) => {
  const g = guardCompat(request, 'domains.manage', 'vercel')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  if (!body.name)
    return compatJson({ error: { code: 'bad_request', message: 'Domain name is required' } }, 400)
  return vercelAnswer(addVercelProjectDomain(readCompatParam(request, 'id'), String(body.name), g.ctx.teamId), 201)
})

// --- Netlify REST API v1 Shim (/api/netlify/*) ---

route.get('/netlify/api/v1/sites', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'netlify')
  if (g.denied)
    return g.denied
  return compatJson(listNetlifySites(g.ctx.teamId), 200, { 'x-infrahq-compat': 'netlify' })
})

route.post('/netlify/api/v1/sites', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'netlify')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(createNetlifySite(body as any, g.ctx), 201, { 'x-infrahq-compat': 'netlify' })
})

route.get('/netlify/api/v1/sites/{siteId}/deploys', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'netlify')
  if (g.denied)
    return g.denied
  return netlifyAnswer(listNetlifySiteDeploys(readCompatParam(request, 'siteId'), g.ctx.teamId))
})

route.post('/netlify/api/v1/sites/{siteId}/deploys', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'netlify')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return netlifyAnswer(createNetlifySiteDeploy(readCompatParam(request, 'siteId'), body as any, g.ctx), 201)
})

route.get('/netlify/api/v1/sites/{siteId}/forms', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'netlify')
  if (g.denied)
    return g.denied
  return netlifyAnswer(listNetlifyForms(readCompatParam(request, 'siteId'), g.ctx.teamId))
})

route.get('/netlify/api/v1/dns_zones', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'netlify')
  if (g.denied)
    return g.denied
  return compatJson(listNetlifyDnsZones(g.ctx.teamId), 200, { 'x-infrahq-compat': 'netlify' })
})

route.post('/netlify/api/v1/dns_zones', (request: any) => {
  const g = guardCompat(request, 'domains.manage', 'netlify')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  if (!body.name)
    return compatValidationError('name', 'DNS zone name is required.')
  return compatJson(createNetlifyDnsZone(g.ctx.teamId, String(body.name)), 201, { 'x-infrahq-compat': 'netlify' })
})

// --- 1-Click Live Competitor Provider Importer (#891) ---

route.post('/import/provider', async (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const provider = String(body.provider || '').toLowerCase()
  if (!['forge', 'vapor', 'cloud', 'vercel'].includes(provider))
    return compatValidationError('provider', 'Provider must be one of: forge, vapor, cloud, vercel.')
  const res = await importFromCompetitorProvider({
    provider: provider as any,
    apiToken: body.apiToken ? String(body.apiToken) : undefined,
    apiUrl: body.apiUrl ? String(body.apiUrl) : undefined,
    dryRun: Boolean(body.dryRun),
  }, g.ctx)
  // Without a token there was nothing to ask; otherwise it is their API that failed.
  return compatJson(res, res.ok ? 201 : body.apiToken ? 502 : 422)
})
