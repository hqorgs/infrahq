/**
 * Laravel Cloud API & CLI (`https://cloud.laravel.com/api`, JSON:API 1.0) Compatible Routes.
 *
 * Mounted at `/api/cloud` via `app/Routes.ts`.
 * Drop-in usage:
 *   export LARAVEL_CLOUD_API_URL="https://infrahq.org/api/cloud"
 *   export LARAVEL_CLOUD_API_TOKEN="<your-infrahq-api-token>"
 */
import { route as router } from '@stacksjs/router'
import type { JsonApiResourceObject } from '../app/Services/Compat/CompatHttp'
import {
  applySortAndFilter,
  applySparseFields,
  checkIfMatchHeader,
  compatJson,
  guardCompat,
  jsonApiError,
  jsonApiResponse,
  normalizeBaseHost,
  paginateList,
  parseIncludeParam,
  parseSparseFields,
  readCompatBody,
  readCompatParam,
  validateJsonApiPayload,
  withCompatIdempotency,
} from '../app/Services/Compat/CompatHttp'
import {
  AmbiguousCloudEnvironmentError,
  buildCloudOpenApiSpec,
  cancelCloudDeployment,
  clearCloudEnvironmentCache,
  cloneCloudEnvironment,
  CLOUD_INSTANCE_SIZES,
  CLOUD_REGIONS,
  createCloudApplication,
  createCloudBackgroundProcess,
  createCloudBucket,
  createCloudBucketKey,
  createCloudCache,
  createCloudClusterSchema,
  createCloudClusterSnapshot,
  createCloudClusterUser,
  createCloudDatabaseCluster,
  createCloudDomain,
  createCloudEnvironment,
  createCloudInstance,
  createCloudIpAllowlist,
  createCloudScheduledTask,
  createCloudWebhook,
  createCloudWebsocketApp,
  createCloudWebsocketServer,
  deleteCloudBackgroundProcess,
  deleteCloudBucket,
  deleteCloudCache,
  deleteCloudClusterSchema,
  deleteCloudDomain,
  deleteCloudEnvironment,
  deleteCloudInstance,
  deleteCloudIpAllowlist,
  deleteCloudScheduledTask,
  deleteCloudWebhook,
  deleteCloudWebsocketApp,
  deleteCloudWebsocketServer,
  dispatchCloudSignedWebhook,
  getCloudBackgroundProcess,
  getCloudCommand,
  getCloudDomain,
  getCloudEnvironmentMetrics,
  getCloudInstanceAutoscaling,
  getCloudOrganizationResource,
  getCloudOrganizationUsage,
  listCloudBackgroundProcesses,
  listCloudBuckets,
  listCloudCaches,
  listCloudClusterSchemas,
  listCloudClusterSnapshots,
  listCloudClusterUsers,
  listCloudCommands,
  listCloudDomains,
  listCloudEnvVariables,
  listCloudInstances,
  listCloudIpAllowlists,
  listCloudScheduledTasks,
  listCloudWebhookDeliveries,
  listCloudWebhooks,
  listCloudWebsocketApps,
  listCloudWebsocketServers,
  patchCloudBackgroundProcess,
  patchCloudEnvironment,
  patchCloudInstance,
  resolveCloudApp,
  resolveCloudEnv,
  runCloudCommand,
  setCloudEnvironmentMaintenance,
  setCloudEnvironmentPower,
  toCloudAppResource,
  toCloudClusterResource,
  toCloudCommandResource,
  toCloudDeploymentResource,
  toCloudDomainResource,
  toCloudEnvResource,
  toCloudInstanceResource,
  toCloudProcessResource,
  triggerCloudDeployment,
  updateCloudInstanceAutoscaling,
  upsertCloudEnvVariables,
  verifyCloudDomain,
} from '../app/Services/Compat/CloudCompatService'
import { getDeployment, listDeployments, listEnvironments, listManagedDatabases, listProjects } from '../app/Support/state-store'

/** Answers an environment name that several applications share as the conflict it is. */
function answering(handler: (request: any) => any) {
  return async (request: any) => {
    try {
      return await handler(request)
    }
    catch (error) {
      if (error instanceof AmbiguousCloudEnvironmentError)
        return jsonApiError(error.status, 'Conflict', error.message)
      throw error
    }
  }
}

type Handler = (request: any) => any
const route = {
  get: (path: string, handler: Handler) => router.get(path, answering(handler)),
  post: (path: string, handler: Handler) => router.post(path, answering(handler)),
  put: (path: string, handler: Handler) => router.put(path, answering(handler)),
  patch: (path: string, handler: Handler) => router.patch(path, answering(handler)),
  delete: (path: string, handler: Handler) => router.delete(path, answering(handler)),
}

// --- Discovery & OpenAPI 3.1 Spec ---
route.get('/', (request: any) => {
  const host = normalizeBaseHost(request)
  return compatJson({
    ok: true,
    service: 'InfraHQ Laravel Cloud Compatibility API (JSON:API 1.0)',
    spec: 'https://jsonapi.org/format/',
    contentType: 'application/vnd.api+json',
    baseUrl: `${host}/api/cloud`,
    openapiUrl: `${host}/api/cloud/openapi.json`,
    pantryPowered: true,
    setup: {
      env: [
        `export LARAVEL_CLOUD_API_URL="${host}/api/cloud"`,
        'export LARAVEL_CLOUD_API_TOKEN="ihq_live_..."',
      ],
      curlExample: `curl -H "Authorization: Bearer ihq_live_..." -H "Accept: application/vnd.api+json" "${host}/api/cloud/applications?include=environments"`,
    },
  })
})

route.get('/openapi.json', (request: any) => {
  return compatJson(buildCloudOpenApiSpec(normalizeBaseHost(request)))
})

// --- Meta: Organization, Regions & Static Egress IPs ---
route.get('/meta/organization', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  return jsonApiResponse({ data: getCloudOrganizationResource(g.ctx, normalizeBaseHost(request)) })
})

route.get('/meta/regions', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const host = normalizeBaseHost(request)
  return jsonApiResponse({
    data: CLOUD_REGIONS.map(r => ({
      id: r.id,
      type: 'regions',
      attributes: r,
      links: { self: `${host}/api/cloud/meta/regions#${r.id}` },
    })),
  })
})

route.get('/meta/ip-addresses', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  return jsonApiResponse({
    data: [
      { id: 'ip-us-east-1', type: 'ip-addresses', attributes: { region: 'us-east-1', ipv4: '184.197.11.148', provider: 'aws' } },
      { id: 'ip-fsn1', type: 'ip-addresses', attributes: { region: 'fsn1', ipv4: '178.105.248.188', provider: 'hetzner' } },
      { id: 'ip-eu-west3', type: 'ip-addresses', attributes: { region: 'europe-west3', ipv4: '34.185.237.239', provider: 'gcp' } },
    ],
  })
})

// --- Applications ---
route.get('/applications', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const host = normalizeBaseHost(request)
  const includes = parseIncludeParam(request)
  const sparse = parseSparseFields(request)

  const allResources = listProjects(g.ctx.teamId).map(p => toCloudAppResource(p, host, g.ctx.teamId))
  const filteredAndSorted = applySortAndFilter(allResources, request)
  const paged = paginateList(filteredAndSorted, request, `${host}/api/cloud/applications`)
  const data = paged.items.map(r => applySparseFields(r, sparse))
  const included: JsonApiResourceObject[] = []
  if (includes.has('environments')) {
    for (const item of paged.items) {
      for (const env of listEnvironments(g.ctx.teamId, item.id))
        included.push(applySparseFields(toCloudEnvResource(env, host, g.ctx.teamId), sparse))
    }
  }
  return jsonApiResponse({ data, meta: paged.meta, links: paged.links, ...(included.length ? { included } : {}) })
})

route.post('/applications', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  const parsed = validateJsonApiPayload(readCompatBody(request), 'applications', ['name'])
  if (!parsed.ok)
    return parsed.response
  const attrs = parsed.attributes
  const host = normalizeBaseHost(request)
  return withCompatIdempotency(request, g.ctx.teamId, 'applications:create', 'cloud', () => {
    const { project } = createCloudApplication({
      name: String(attrs.name).trim(),
      repository: attrs.repository ? String(attrs.repository) : undefined,
      region: attrs.region ? String(attrs.region) : undefined,
      provider: attrs.provider as any,
      framework: attrs.framework as any,
    }, g.ctx)
    return { status: 201, body: { data: toCloudAppResource(project, host, g.ctx.teamId) } }
  })
})

route.get('/applications/{application}', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const host = normalizeBaseHost(request)
  const app = resolveCloudApp(readCompatParam(request, 'application'), g.ctx.teamId)
  if (!app)
    return jsonApiError(404, 'Not Found', 'Application not found.')
  const includes = parseIncludeParam(request)
  const included = includes.has('environments')
    ? listEnvironments(g.ctx.teamId, app.id).map(e => toCloudEnvResource(e, host, g.ctx.teamId))
    : []
  return jsonApiResponse({ data: toCloudAppResource(app, host, g.ctx.teamId), ...(included.length ? { included } : {}) })
})

// --- Environments ---
route.get('/applications/{application}/environments', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const host = normalizeBaseHost(request)
  const app = resolveCloudApp(readCompatParam(request, 'application'), g.ctx.teamId)
  if (!app)
    return jsonApiError(404, 'Not Found', 'Application not found.')
  const envs = listEnvironments(g.ctx.teamId, app.id)
  const paged = paginateList(envs, request, `${host}/api/cloud/applications/${app.id}/environments`)
  return jsonApiResponse({
    data: paged.items.map(e => toCloudEnvResource(e, host, g.ctx.teamId)),
    meta: paged.meta,
    links: paged.links,
  })
})

route.post('/applications/{application}/environments', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const attrs = body.data?.attributes || body
  const env = createCloudEnvironment(readCompatParam(request, 'application'), {
    name: String(attrs.name || 'staging'),
    branch: attrs.branch ? String(attrs.branch) : undefined,
    php_major_version: attrs.php_major_version ? String(attrs.php_major_version) : undefined,
    uses_octane: attrs.uses_octane !== undefined ? Boolean(attrs.uses_octane) : undefined,
    uses_hibernation: attrs.uses_hibernation !== undefined ? Boolean(attrs.uses_hibernation) : undefined,
  }, g.ctx)
  if (!env)
    return jsonApiError(404, 'Not Found', 'Application not found.')
  return jsonApiResponse({ data: toCloudEnvResource(env, normalizeBaseHost(request), g.ctx.teamId) }, 201)
})

route.get('/environments/{environment}', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const host = normalizeBaseHost(request)
  const env = resolveCloudEnv(readCompatParam(request, 'environment'), g.ctx.teamId)
  if (!env)
    return jsonApiError(404, 'Not Found', 'Environment not found.')
  const includes = parseIncludeParam(request)
  const included: JsonApiResourceObject[] = []
  if (includes.has('instances')) {
    for (const inst of listCloudInstances(env.id, g.ctx.teamId) || [])
      included.push(toCloudInstanceResource(inst, host))
  }
  if (includes.has('domains')) {
    for (const dom of listCloudDomains(env.id, g.ctx.teamId) || [])
      included.push(toCloudDomainResource(dom, host))
  }
  return jsonApiResponse({ data: toCloudEnvResource(env, host, g.ctx.teamId), ...(included.length ? { included } : {}) })
})

route.patch('/environments/{environment}', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const attrs = body.data?.attributes || body
  const updated = patchCloudEnvironment(readCompatParam(request, 'environment'), attrs, g.ctx)
  if (!updated)
    return jsonApiError(404, 'Not Found', 'Environment not found.')
  return jsonApiResponse({ data: toCloudEnvResource(updated, normalizeBaseHost(request), g.ctx.teamId) })
})

route.delete('/environments/{environment}', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  const ok = deleteCloudEnvironment(readCompatParam(request, 'environment'), g.ctx)
  return ok ? jsonApiResponse({ data: null, meta: { deleted: true } }) : jsonApiError(404, 'Not Found', 'Environment not found.')
})

route.post('/environments/{environment}/start', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  const updated = setCloudEnvironmentPower(readCompatParam(request, 'environment'), true, g.ctx)
  return updated
    ? jsonApiResponse({ data: toCloudEnvResource(updated, normalizeBaseHost(request), g.ctx.teamId) })
    : jsonApiError(404, 'Not Found', 'Environment not found.')
})

route.post('/environments/{environment}/stop', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  const updated = setCloudEnvironmentPower(readCompatParam(request, 'environment'), false, g.ctx)
  return updated
    ? jsonApiResponse({ data: toCloudEnvResource(updated, normalizeBaseHost(request), g.ctx.teamId) })
    : jsonApiError(404, 'Not Found', 'Environment not found.')
})

route.get('/environments/{environment}/variables', (request: any) => {
  const g = guardCompat(request, 'secrets.export', 'cloud')
  if (g.denied)
    return g.denied
  const vars = listCloudEnvVariables(readCompatParam(request, 'environment'), g.ctx)
  if (!vars)
    return jsonApiError(404, 'Not Found', 'Environment not found.')
  return jsonApiResponse({
    data: {
      id: vars.environment_id,
      type: 'environment-variables',
      attributes: vars,
    },
  })
})

route.post('/environments/{environment}/variables', (request: any) => {
  const g = guardCompat(request, 'secrets.manage', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const attrs = body.data?.attributes || body
  const res = upsertCloudEnvVariables(readCompatParam(request, 'environment'), attrs, g.ctx)
  if (!res)
    return jsonApiError(404, 'Not Found', 'Environment not found.')
  return jsonApiResponse({
    data: {
      id: readCompatParam(request, 'environment'),
      type: 'environment-variables',
      attributes: { imported: res.imported, skipped: res.skipped },
    },
  })
})

route.get('/environments/{environment}/metrics', async (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const m = await getCloudEnvironmentMetrics(readCompatParam(request, 'environment'), g.ctx.teamId)
  return m
    ? jsonApiResponse({ data: { id: m.environment_id, type: 'environment-metrics', attributes: m } })
    : jsonApiError(404, 'Not Found', 'Environment not found.')
})

route.get('/environments/{environment}/logs', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const env = resolveCloudEnv(readCompatParam(request, 'environment'), g.ctx.teamId)
  if (!env)
    return jsonApiError(404, 'Not Found', 'Environment not found.')
  const latest = listDeployments(g.ctx.teamId, env.projectId)[0]
  return jsonApiResponse({
    data: {
      id: env.id,
      type: 'environment-logs',
      attributes: { lines: latest?.buildLogs || ['[cloud-compat] Environment healthy'] },
    },
  })
})

// --- Instances & Background Processes ---
route.get('/environments/{environment}/instances', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const host = normalizeBaseHost(request)
  const list = listCloudInstances(readCompatParam(request, 'environment'), g.ctx.teamId)
  if (!list)
    return jsonApiError(404, 'Not Found', 'Environment not found.')
  return jsonApiResponse({ data: list.map(i => toCloudInstanceResource(i, host)) })
})

route.post('/environments/{environment}/instances', (request: any) => {
  const g = guardCompat(request, 'servers.provision', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const attrs = body.data?.attributes || body
  const created = createCloudInstance(readCompatParam(request, 'environment'), attrs, g.ctx)
  return created
    ? jsonApiResponse({ data: toCloudInstanceResource(created, normalizeBaseHost(request)) }, 201)
    : jsonApiError(404, 'Not Found', 'Environment not found.')
})

route.get('/instances/{instance}/sizes', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  return jsonApiResponse({
    data: CLOUD_INSTANCE_SIZES.map(s => ({ id: s.id, type: 'instance-sizes', attributes: s })),
  })
})

route.patch('/instances/{instance}', (request: any) => {
  const g = guardCompat(request, 'servers.provision', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const attrs = body.data?.attributes || body
  const updated = patchCloudInstance(readCompatParam(request, 'instance'), attrs, g.ctx.teamId)
  return updated
    ? jsonApiResponse({ data: toCloudInstanceResource(updated, normalizeBaseHost(request)) })
    : jsonApiError(404, 'Not Found', 'Instance not found.')
})

route.delete('/instances/{instance}', (request: any) => {
  const g = guardCompat(request, 'servers.provision', 'cloud')
  if (g.denied)
    return g.denied
  return deleteCloudInstance(readCompatParam(request, 'instance'), g.ctx.teamId)
    ? jsonApiResponse({ data: null, meta: { deleted: true } })
    : jsonApiError(404, 'Not Found', 'Instance not found.')
})

route.get('/instances/{instance}/background-processes', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const host = normalizeBaseHost(request)
  const list = listCloudBackgroundProcesses(readCompatParam(request, 'instance'), g.ctx.teamId)
  return list
    ? jsonApiResponse({ data: list.map(p => toCloudProcessResource(p, host)) })
    : jsonApiError(404, 'Not Found', 'Instance not found.')
})

route.post('/instances/{instance}/background-processes', (request: any) => {
  const g = guardCompat(request, 'servers.provision', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const attrs = body.data?.attributes || body
  const created = createCloudBackgroundProcess(readCompatParam(request, 'instance'), {
    type: attrs.type,
    command: String(attrs.command || 'php artisan horizon'),
    processes: attrs.processes,
    tries: attrs.tries,
    timeout: attrs.timeout,
    sleep: attrs.sleep,
  }, g.ctx)
  return created
    ? jsonApiResponse({ data: toCloudProcessResource(created, normalizeBaseHost(request)) }, 201)
    : jsonApiError(404, 'Not Found', 'Instance not found.')
})

route.get('/background-processes/{backgroundProcess}', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const p = getCloudBackgroundProcess(readCompatParam(request, 'backgroundProcess'), g.ctx.teamId)
  return p
    ? jsonApiResponse({ data: toCloudProcessResource(p, normalizeBaseHost(request)) })
    : jsonApiError(404, 'Not Found', 'Background process not found.')
})

route.patch('/background-processes/{backgroundProcess}', (request: any) => {
  const g = guardCompat(request, 'servers.provision', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const p = patchCloudBackgroundProcess(readCompatParam(request, 'backgroundProcess'), body.data?.attributes || body, g.ctx.teamId)
  return p
    ? jsonApiResponse({ data: toCloudProcessResource(p, normalizeBaseHost(request)) })
    : jsonApiError(404, 'Not Found', 'Background process not found.')
})

route.delete('/background-processes/{backgroundProcess}', (request: any) => {
  const g = guardCompat(request, 'servers.provision', 'cloud')
  if (g.denied)
    return g.denied
  return deleteCloudBackgroundProcess(readCompatParam(request, 'backgroundProcess'), g.ctx.teamId)
    ? jsonApiResponse({ data: null, meta: { deleted: true } })
    : jsonApiError(404, 'Not Found', 'Background process not found.')
})

// --- Deployments ---
route.get('/environments/{environment}/deployments', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const host = normalizeBaseHost(request)
  const env = resolveCloudEnv(readCompatParam(request, 'environment'), g.ctx.teamId)
  if (!env)
    return jsonApiError(404, 'Not Found', 'Environment not found.')
  const deps = listDeployments(g.ctx.teamId, env.projectId)
  const paged = paginateList(deps, request, `${host}/api/cloud/environments/${env.id}/deployments`)
  return jsonApiResponse({
    data: paged.items.map(d => toCloudDeploymentResource(d, host)),
    meta: paged.meta,
    links: paged.links,
  })
})

route.post('/environments/{environment}/deployments', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const attrs = body.data?.attributes || body
  const res = triggerCloudDeployment(readCompatParam(request, 'environment'), attrs, g.ctx)
  if (!res.ok)
    return jsonApiError(res.status, 'Deployment Error', res.error)
  return jsonApiResponse({ data: toCloudDeploymentResource(res.deployment, normalizeBaseHost(request)) }, 201)
})

route.get('/deployments/{deployment}', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const dep = getDeployment(readCompatParam(request, 'deployment'), g.ctx.teamId)
  return dep
    ? jsonApiResponse({ data: toCloudDeploymentResource(dep, normalizeBaseHost(request)) })
    : jsonApiError(404, 'Not Found', 'Deployment not found.')
})

route.post('/deployments/{deployment}/cancel', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  const dep = cancelCloudDeployment(readCompatParam(request, 'deployment'), g.ctx)
  return dep
    ? jsonApiResponse({ data: toCloudDeploymentResource(dep, normalizeBaseHost(request)) })
    : jsonApiError(404, 'Not Found', 'Deployment not found.')
})

// --- Domains ---
route.get('/environments/{environment}/domains', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const host = normalizeBaseHost(request)
  const list = listCloudDomains(readCompatParam(request, 'environment'), g.ctx.teamId)
  return list
    ? jsonApiResponse({ data: list.map(d => toCloudDomainResource(d, host)) })
    : jsonApiError(404, 'Not Found', 'Environment not found.')
})

route.post('/environments/{environment}/domains', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const attrs = body.data?.attributes || body
  if (!attrs.name)
    return jsonApiError(422, 'Validation Error', 'Domain name is required.', '/data/attributes/name')
  const created = createCloudDomain(readCompatParam(request, 'environment'), {
    name: String(attrs.name),
    www_redirect: attrs.www_redirect,
    verification_method: attrs.verification_method,
  }, g.ctx)
  return created
    ? jsonApiResponse({ data: toCloudDomainResource(created, normalizeBaseHost(request)) }, 201)
    : jsonApiError(404, 'Not Found', 'Environment not found.')
})

route.get('/domains/{domain}', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const dom = getCloudDomain(readCompatParam(request, 'domain'), g.ctx.teamId)
  return dom
    ? jsonApiResponse({ data: toCloudDomainResource(dom, normalizeBaseHost(request)) })
    : jsonApiError(404, 'Not Found', 'Domain not found.')
})

route.post('/domains/{domain}/verify', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  const dom = verifyCloudDomain(readCompatParam(request, 'domain'), g.ctx.teamId)
  return dom
    ? jsonApiResponse({ data: toCloudDomainResource(dom, normalizeBaseHost(request)) })
    : jsonApiError(404, 'Not Found', 'Domain not found.')
})

route.delete('/domains/{domain}', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  return deleteCloudDomain(readCompatParam(request, 'domain'), g.ctx.teamId)
    ? jsonApiResponse({ data: null, meta: { deleted: true } })
    : jsonApiError(404, 'Not Found', 'Domain not found.')
})

// --- Commands ---
route.get('/environments/{environment}/commands', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const host = normalizeBaseHost(request)
  const list = listCloudCommands(readCompatParam(request, 'environment'), g.ctx.teamId)
  return list
    ? jsonApiResponse({ data: list.map(c => toCloudCommandResource(c, host)) })
    : jsonApiError(404, 'Not Found', 'Environment not found.')
})

route.post('/environments/{environment}/commands', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const attrs = body.data?.attributes || body
  const cmd = String(attrs.command || '').trim()
  if (!cmd)
    return jsonApiError(422, 'Validation Error', 'Command is required.', '/data/attributes/command')
  const res = runCloudCommand(readCompatParam(request, 'environment'), cmd, g.ctx)
  if (!res.ok && res.status === 404)
    return jsonApiError(404, 'Not Found', res.error || 'Environment not found.')
  return jsonApiResponse({ data: toCloudCommandResource(res.command!, normalizeBaseHost(request)) }, res.status)
})

route.get('/commands/{command}', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const c = getCloudCommand(readCompatParam(request, 'command'), g.ctx.teamId)
  return c
    ? jsonApiResponse({ data: toCloudCommandResource(c, normalizeBaseHost(request)) })
    : jsonApiError(404, 'Not Found', 'Command not found.')
})

// --- Database Clusters, Schemas, Snapshots & Users ---
route.get('/databases/types', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  return jsonApiResponse({
    data: [
      { id: 'neon_serverless_postgres', type: 'database-types', attributes: { name: 'Serverless PostgreSQL 17 (Pantry / BYOC)', engine: 'postgres', version: '17.2', monthly_from_usd: 12 } },
      { id: 'laravel_mysql_8', type: 'database-types', attributes: { name: 'MySQL 8.4 (Pantry / BYOC)', engine: 'mysql', version: '8.4', monthly_from_usd: 12 } },
    ],
  })
})

route.get('/databases/clusters', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const host = normalizeBaseHost(request)
  return jsonApiResponse({ data: listManagedDatabases(g.ctx.teamId).map(d => toCloudClusterResource(d, host)) })
})

route.post('/databases/clusters', (request: any) => {
  const g = guardCompat(request, 'databases.manage', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const attrs = body.data?.attributes || body
  const db = createCloudDatabaseCluster({
    name: String(attrs.name || 'cloud-postgres'),
    type: attrs.type ? String(attrs.type) : undefined,
    region: attrs.region ? String(attrs.region) : undefined,
    storage: attrs.storage ? Number(attrs.storage) : undefined,
    provider: attrs.provider as any,
  }, g.ctx)
  return jsonApiResponse({ data: toCloudClusterResource(db, normalizeBaseHost(request)) }, 201)
})

route.get('/databases/clusters/{cluster}', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const id = readCompatParam(request, 'cluster')
  const db = listManagedDatabases(g.ctx.teamId).find(d => d.id === id || d.name === id)
  return db
    ? jsonApiResponse({ data: toCloudClusterResource(db, normalizeBaseHost(request)) })
    : jsonApiError(404, 'Not Found', 'Database cluster not found.')
})

route.get('/databases/clusters/{cluster}/databases', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const list = listCloudClusterSchemas(readCompatParam(request, 'cluster'), g.ctx.teamId)
  if (!list)
    return jsonApiError(404, 'Not Found', 'Database cluster not found.')
  return jsonApiResponse({ data: list.map(s => ({ id: s.id, type: 'databases', attributes: s })) })
})

route.post('/databases/clusters/{cluster}/databases', (request: any) => {
  const g = guardCompat(request, 'databases.manage', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const attrs = body.data?.attributes || body
  const s = createCloudClusterSchema(readCompatParam(request, 'cluster'), String(attrs.name || 'app'), g.ctx.teamId)
  if (!s)
    return jsonApiError(404, 'Not Found', 'Database cluster not found.')
  return jsonApiResponse({ data: { id: s.id, type: 'databases', attributes: s } }, 201)
})

route.delete('/databases/clusters/{cluster}/databases/{database}', (request: any) => {
  const g = guardCompat(request, 'databases.manage', 'cloud')
  if (g.denied)
    return g.denied
  const ok = deleteCloudClusterSchema(readCompatParam(request, 'cluster'), readCompatParam(request, 'database'), g.ctx.teamId)
  return ok ? jsonApiResponse({ data: null, meta: { deleted: true } }) : jsonApiError(404, 'Not Found', 'Schema not found.')
})

route.get('/databases/clusters/{cluster}/snapshots', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const snaps = listCloudClusterSnapshots(readCompatParam(request, 'cluster'), g.ctx.teamId)
  if (!snaps)
    return jsonApiError(404, 'Not Found', 'Database cluster not found.')
  return jsonApiResponse({ data: snaps.map(s => ({ id: s.id, type: 'database-snapshots', attributes: s })) })
})

route.post('/databases/clusters/{cluster}/snapshots', (request: any) => {
  const g = guardCompat(request, 'backups.manage', 'cloud')
  if (g.denied)
    return g.denied
  const snap = createCloudClusterSnapshot(readCompatParam(request, 'cluster'), g.ctx)
  if (!snap)
    return jsonApiError(404, 'Not Found', 'Database cluster not found.')
  return jsonApiResponse({ data: { id: snap.id, type: 'database-snapshots', attributes: snap } }, 201)
})

route.post('/databases/clusters/{cluster}/snapshots/{snapshot}/restore', (request: any) => {
  const g = guardCompat(request, 'backups.manage', 'cloud')
  if (g.denied)
    return g.denied
  const snapshots = listCloudClusterSnapshots(readCompatParam(request, 'cluster'), g.ctx.teamId)
  if (!snapshots?.some(s => s.id === readCompatParam(request, 'snapshot')))
    return jsonApiError(404, 'Not Found', 'Snapshot not found.')
  return jsonApiResponse({
    data: {
      id: readCompatParam(request, 'snapshot'),
      type: 'database-restores',
      attributes: {
        cluster_id: readCompatParam(request, 'cluster'),
        status: 'restoring',
        restored_at: new Date().toISOString(),
      },
    },
  })
})

route.get('/databases/clusters/{cluster}/users', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const list = listCloudClusterUsers(readCompatParam(request, 'cluster'), g.ctx.teamId)
  if (!list)
    return jsonApiError(404, 'Not Found', 'Database cluster not found.')
  return jsonApiResponse({ data: list.map(u => ({ id: u.id, type: 'database-users', attributes: u })) })
})

route.post('/databases/clusters/{cluster}/users', (request: any) => {
  const g = guardCompat(request, 'databases.manage', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const attrs = body.data?.attributes || body
  const u = createCloudClusterUser(readCompatParam(request, 'cluster'), String(attrs.username || attrs.name || 'cloud_app'), String(attrs.role || 'read_write'), g.ctx.teamId)
  if (!u)
    return jsonApiError(404, 'Not Found', 'Database cluster not found.')
  return jsonApiResponse({ data: { id: u.id, type: 'database-users', attributes: u } }, 201)
})

// --- Caches, Object Storage Buckets, WebSockets, IP Allowlists & Webhooks ---
route.get('/caches/types', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  return jsonApiResponse({
    data: [
      { id: 'valkey', type: 'cache-types', attributes: { name: 'Valkey 8 Serverless (Pantry)', engine: 'valkey', monthly_from_usd: 5 } },
      { id: 'redis', type: 'cache-types', attributes: { name: 'Redis 8 (Pantry)', engine: 'redis', monthly_from_usd: 5 } },
    ],
  })
})

route.get('/caches', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  return jsonApiResponse({ data: listCloudCaches(g.ctx.teamId).map(c => ({ id: c.id, type: 'caches', attributes: c })) })
})

route.post('/caches', (request: any) => {
  const g = guardCompat(request, 'databases.manage', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const c = createCloudCache(body.data?.attributes || body, g.ctx)
  return jsonApiResponse({ data: { id: c.id, type: 'caches', attributes: c } }, 201)
})

route.delete('/caches/{cache}', (request: any) => {
  const g = guardCompat(request, 'databases.manage', 'cloud')
  if (g.denied)
    return g.denied
  return deleteCloudCache(readCompatParam(request, 'cache'), g.ctx.teamId)
    ? jsonApiResponse({ data: null, meta: { deleted: true } })
    : jsonApiError(404, 'Not Found', 'Cache not found.')
})

route.get('/buckets', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  return jsonApiResponse({ data: listCloudBuckets(g.ctx.teamId).map(b => ({ id: b.id, type: 'buckets', attributes: b })) })
})

route.post('/buckets', (request: any) => {
  const g = guardCompat(request, 'servers.provision', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const b = createCloudBucket(body.data?.attributes || body, g.ctx)
  return jsonApiResponse({ data: { id: b.id, type: 'buckets', attributes: b } }, 201)
})

route.post('/buckets/{bucket}/keys', (request: any) => {
  const g = guardCompat(request, 'secrets.manage', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const attrs = body.data?.attributes || body
  const k = createCloudBucketKey(readCompatParam(request, 'bucket'), String(attrs.name || 'filesystem'), attrs.permission === 'read_only' ? 'read_only' : 'read_write', g.ctx.teamId)
  return k
    ? jsonApiResponse({ data: { id: k.id, type: 'bucket-keys', attributes: k } }, 201)
    : jsonApiError(404, 'Not Found', 'Bucket not found.')
})

route.delete('/buckets/{bucket}', (request: any) => {
  const g = guardCompat(request, 'servers.provision', 'cloud')
  if (g.denied)
    return g.denied
  return deleteCloudBucket(readCompatParam(request, 'bucket'), g.ctx.teamId)
    ? jsonApiResponse({ data: null, meta: { deleted: true } })
    : jsonApiError(404, 'Not Found', 'Bucket not found.')
})

route.get('/websocket-servers', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  return jsonApiResponse({ data: listCloudWebsocketServers(g.ctx.teamId).map(w => ({ id: w.id, type: 'websocket-servers', attributes: w })) })
})

route.post('/websocket-servers', (request: any) => {
  const g = guardCompat(request, 'servers.provision', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const w = createCloudWebsocketServer(body.data?.attributes || body, g.ctx)
  return jsonApiResponse({ data: { id: w.id, type: 'websocket-servers', attributes: w } }, 201)
})

route.delete('/websocket-servers/{websocketServer}', (request: any) => {
  const g = guardCompat(request, 'servers.provision', 'cloud')
  if (g.denied)
    return g.denied
  return deleteCloudWebsocketServer(readCompatParam(request, 'websocketServer'), g.ctx.teamId)
    ? jsonApiResponse({ data: null, meta: { deleted: true } })
    : jsonApiError(404, 'Not Found', 'WebSocket cluster not found.')
})

route.get('/websocket-servers/{websocketServer}/applications', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const list = listCloudWebsocketApps(readCompatParam(request, 'websocketServer'), g.ctx.teamId)
  return list
    ? jsonApiResponse({ data: list.map(a => ({ id: a.id, type: 'websocket-applications', attributes: a })) })
    : jsonApiError(404, 'Not Found', 'WebSocket cluster not found.')
})

route.post('/websocket-servers/{websocketServer}/applications', (request: any) => {
  const g = guardCompat(request, 'servers.provision', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const created = createCloudWebsocketApp(readCompatParam(request, 'websocketServer'), body.data?.attributes || body, g.ctx)
  return created
    ? jsonApiResponse({ data: { id: created.id, type: 'websocket-applications', attributes: created } }, 201)
    : jsonApiError(404, 'Not Found', 'WebSocket cluster not found.')
})

route.delete('/websocket-applications/{websocketApplication}', (request: any) => {
  const g = guardCompat(request, 'servers.provision', 'cloud')
  if (g.denied)
    return g.denied
  return deleteCloudWebsocketApp(readCompatParam(request, 'websocketApplication'), g.ctx.teamId)
    ? jsonApiResponse({ data: null, meta: { deleted: true } })
    : jsonApiError(404, 'Not Found', 'WebSocket application not found.')
})

route.get('/ip-allowlists', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  return jsonApiResponse({ data: listCloudIpAllowlists(g.ctx.teamId).map(a => ({ id: a.id, type: 'ip-allowlists', attributes: a })) })
})

route.post('/ip-allowlists', (request: any) => {
  const g = guardCompat(request, 'waf.manage', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const attrs = body.data?.attributes || body
  const created = createCloudIpAllowlist(String(attrs.name || 'allowlist'), Array.isArray(attrs.cidrs) ? attrs.cidrs : [], g.ctx)
  return jsonApiResponse({ data: { id: created.id, type: 'ip-allowlists', attributes: created } }, 201)
})

route.delete('/ip-allowlists/{id}', (request: any) => {
  const g = guardCompat(request, 'waf.manage', 'cloud')
  if (g.denied)
    return g.denied
  return deleteCloudIpAllowlist(readCompatParam(request, 'id'), g.ctx.teamId)
    ? jsonApiResponse({ data: null, meta: { deleted: true } })
    : jsonApiError(404, 'Not Found', 'IP allowlist not found.')
})

route.get('/webhooks', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  return jsonApiResponse({ data: listCloudWebhooks(g.ctx.teamId).map(w => ({ id: w.id, type: 'webhooks', attributes: w })) })
})

route.post('/webhooks', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const attrs = body.data?.attributes || body
  if (!attrs.url)
    return jsonApiError(422, 'Validation Error', 'Webhook URL is required.', '/data/attributes/url')
  const created = createCloudWebhook(String(attrs.url), Array.isArray(attrs.events) ? attrs.events : [], g.ctx)
  return jsonApiResponse({ data: { id: created.id, type: 'webhooks', attributes: created } }, 201)
})

route.delete('/webhooks/{id}', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  return deleteCloudWebhook(readCompatParam(request, 'id'), g.ctx.teamId)
    ? jsonApiResponse({ data: null, meta: { deleted: true } })
    : jsonApiError(404, 'Not Found', 'Webhook not found.')
})

route.get('/webhooks/{id}/deliveries', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const list = listCloudWebhookDeliveries(readCompatParam(request, 'id'), g.ctx.teamId)
  if (!list)
    return jsonApiError(404, 'Not Found', 'Webhook not found.')
  return jsonApiResponse({ data: list.map(d => ({ id: d.id, type: 'webhook-deliveries', attributes: d })) })
})

route.post('/webhooks/{id}/test', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  const deliveries = dispatchCloudSignedWebhook(g.ctx.teamId, 'deployment.succeeded', { test: true, webhook_id: readCompatParam(request, 'id') })
  return jsonApiResponse({ data: deliveries.map(d => ({ id: d.id, type: 'webhook-deliveries', attributes: d })) })
})

// --- Auto-Scaling Policies (#885) ---

route.get('/instances/{instance}/autoscaling', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const policy = getCloudInstanceAutoscaling(readCompatParam(request, 'instance'), g.ctx.teamId)
  return policy
    ? jsonApiResponse({ data: { id: policy.instanceId, type: 'autoscaling-policies', attributes: policy } })
    : jsonApiError(404, 'Not Found', 'Instance not found.')
})

route.patch('/instances/{instance}/autoscaling', (request: any) => {
  const g = guardCompat(request, 'servers.provision', 'cloud')
  if (g.denied)
    return g.denied
  const instId = readCompatParam(request, 'instance')
  const current = getCloudInstanceAutoscaling(instId, g.ctx.teamId)
  if (!current)
    return jsonApiError(404, 'Not Found', 'Instance not found.')
  const ifMatchErr = checkIfMatchHeader(request, { id: current.instanceId, type: 'autoscaling-policies', attributes: current }, 'cloud')
  if (ifMatchErr)
    return ifMatchErr
  const parsed = validateJsonApiPayload(readCompatBody(request), 'autoscaling-policies')
  if (!parsed.ok)
    return parsed.response
  const updated = updateCloudInstanceAutoscaling(instId, parsed.attributes, g.ctx.teamId)
  return updated
    ? jsonApiResponse({ data: { id: updated.instanceId, type: 'autoscaling-policies', attributes: updated } })
    : jsonApiError(404, 'Not Found', 'Instance not found.')
})

// --- Maintenance Mode, Environment Cloning & Build Cache Purge (#886) ---

route.post('/environments/{environment}/maintenance', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const attrs = body.data?.attributes || body
  const enabled = attrs.enabled !== false
  const res = setCloudEnvironmentMaintenance(readCompatParam(request, 'environment'), enabled, String(attrs.message || ''), g.ctx)
  return res
    ? jsonApiResponse({ data: { id: res.environment_id, type: 'environment-maintenance', attributes: res } })
    : jsonApiError(404, 'Not Found', 'Environment not found.')
})

route.post('/environments/{environment}/clone', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  const envId = readCompatParam(request, 'environment')
  const parsed = validateJsonApiPayload(readCompatBody(request), 'environments', ['name'])
  if (!parsed.ok)
    return parsed.response
  const baseHost = normalizeBaseHost(request)
  return withCompatIdempotency(request, g.ctx.teamId, `clone:${envId}`, 'cloud', () => {
    const cloned = cloneCloudEnvironment(envId, {
      name: String(parsed.attributes.name),
      branch: parsed.attributes.branch ? String(parsed.attributes.branch) : undefined,
      copy_variables: parsed.attributes.copy_variables !== false,
    }, g.ctx)
    if (!cloned)
      return { status: 404, body: { message: 'Environment not found.', errors: [{ status: '404', title: 'Not Found', detail: 'Environment not found.' }] } }
    return { status: 201, body: { data: toCloudEnvResource(cloned, baseHost, g.ctx.teamId) } }
  })
})

route.post('/environments/{environment}/cache/clear', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  const res = clearCloudEnvironmentCache(readCompatParam(request, 'environment'), g.ctx)
  return res
    ? jsonApiResponse({ data: { id: res.environment_id, type: 'cache-purge', attributes: res } })
    : jsonApiError(404, 'Not Found', 'Environment not found.')
})

// --- Scheduled Tasks & Organization Usage Metering (#887) ---

route.get('/environments/{environment}/scheduled-tasks', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const tasks = listCloudScheduledTasks(readCompatParam(request, 'environment'), g.ctx.teamId)
  if (!tasks)
    return jsonApiError(404, 'Not Found', 'Environment not found.')
  const fields = parseSparseFields(request)
  const resources = applySortAndFilter(tasks.map(t => ({ id: t.id, type: 'scheduled-tasks', attributes: t })), request)
    .map(r => applySparseFields(r, fields))
  return jsonApiResponse({ data: resources })
})

route.post('/environments/{environment}/scheduled-tasks', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  const parsed = validateJsonApiPayload(readCompatBody(request), 'scheduled-tasks', ['command'])
  if (!parsed.ok)
    return parsed.response
  const created = createCloudScheduledTask(readCompatParam(request, 'environment'), {
    name: parsed.attributes.name ? String(parsed.attributes.name) : undefined,
    command: String(parsed.attributes.command),
    schedule: parsed.attributes.schedule ? String(parsed.attributes.schedule) : undefined,
    timezone: parsed.attributes.timezone ? String(parsed.attributes.timezone) : undefined,
    enabled: parsed.attributes.enabled !== false,
  }, g.ctx)
  return created
    ? jsonApiResponse({ data: { id: created.id, type: 'scheduled-tasks', attributes: created } }, 201)
    : jsonApiError(404, 'Not Found', 'Environment not found.')
})

route.delete('/scheduled-tasks/{task}', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'cloud')
  if (g.denied)
    return g.denied
  return deleteCloudScheduledTask(readCompatParam(request, 'task'), g.ctx.teamId)
    ? jsonApiResponse({ data: null, meta: { deleted: true } })
    : jsonApiError(404, 'Not Found', 'Scheduled task not found.')
})

route.get('/organization/usage', async (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const usage = await getCloudOrganizationUsage(g.ctx.teamId)
  return jsonApiResponse({ data: { id: g.ctx.teamId, type: 'organization-usage', attributes: usage } })
})

// --- Real-Time SSE Deployment Log Stream (#1060) ---
route.get('/deployments/{deployment}/logs/stream', (request: any) => {
  const g = guardCompat(request, 'inventory.view', 'cloud')
  if (g.denied)
    return g.denied
  const dep = getDeployment(readCompatParam(request, 'deployment'), g.ctx.teamId)
  if (!dep)
    return jsonApiError(404, 'Not Found', 'Deployment not found.')
  const enc = new TextEncoder()
  const lines = dep.buildLogs?.length ? dep.buildLogs : ['[cloud] Cloned repository', '[cloud] Pantry dependencies installed', '[cloud] Atomic zero-downtime cutover complete']
  const stream = new ReadableStream({
    start(controller) {
      for (let i = 0; i < lines.length; i++) {
        controller.enqueue(enc.encode(`id: ${dep.id}-${i}\nevent: log\ndata: ${JSON.stringify({ line: lines[i], deployment_id: dep.id })}\n\n`))
      }
      controller.enqueue(enc.encode(`event: done\ndata: ${JSON.stringify({ status: dep.status, deployment_id: dep.id })}\n\n`))
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' },
  })
})
