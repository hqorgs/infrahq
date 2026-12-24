import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import routesRegistry from '../app/Routes'
import {
  buildCloudOpenApiSpec,
  cancelCloudDeployment,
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
  deleteCloudWebhook,
  deleteCloudWebsocketApp,
  deleteCloudWebsocketServer,
  getCloudCommand,
  getCloudEnvironmentMetrics,
  getCloudOrganizationResource,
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
  listCloudWebhooks,
  listCloudWebsocketApps,
  listCloudWebsocketServers,
  patchCloudBackgroundProcess,
  patchCloudEnvironment,
  patchCloudInstance,
  runCloudCommand,
  setCloudEnvironmentPower,
  toCloudAppResource,
  toCloudDeploymentResource,
  toCloudEnvResource,
  triggerCloudDeployment,
  upsertCloudEnvVariables,
  verifyCloudDomain,
} from '../app/Services/Compat/CloudCompatService'
import { jsonApiError, jsonApiResponse, paginateList, parseIncludeParam } from '../app/Services/Compat/CompatHttp'
import type { AuthContext } from '../app/Support/team-permissions'

const CTX: AuthContext = {
  teamId: 'team-cloud-compat',
  actorEmail: 'cloud@infrahq.org',
  role: 'owner',
  source: 'session',
}

describe('Laravel Cloud JSON:API 1.0 Compatibility Layer (/api/cloud)', () => {
  test('mounts routes/cloud.ts in app/Routes.ts, emits strict JSON:API envelopes, and exposes OpenAPI 3.1 spec', async () => {
    expect((routesRegistry as any).cloud).toEqual({ path: 'cloud', prefix: 'api/cloud' })

    const res = jsonApiResponse({ data: getCloudOrganizationResource(CTX, 'https://infrahq.org') })
    expect(res.headers.get('content-type')).toContain('application/vnd.api+json')
    expect(res.headers.get('x-infrahq-compat')).toBe('laravel-cloud')
    const json = await res.json() as any
    expect(json.data.type).toBe('organizations')
    expect(json.data.attributes.pantry_powered).toBe(true)

    const errRes = jsonApiError(422, 'Validation Error', 'Name required', '/data/attributes/name')
    expect(errRes.status).toBe(422)
    expect(errRes.headers.get('content-type')).toContain('application/vnd.api+json')
    const errJson = await errRes.json() as any
    expect(errJson.errors[0].source.pointer).toBe('/data/attributes/name')

    const includes = parseIncludeParam({ url: 'https://infrahq.org/api/cloud/applications?include=environments,instances' })
    expect(includes.has('environments')).toBe(true)
    expect(includes.has('instances')).toBe(true)

    const paged = paginateList([1, 2, 3, 4, 5], { url: 'https://infrahq.org/api/cloud/applications?page[number]=2&page[size]=2' }, 'https://infrahq.org/api/cloud/applications')
    expect(paged.items).toEqual([3, 4])
    expect(paged.meta.last_page).toBe(3)
    expect(paged.links.next).toContain('page[number]=3')

    const spec = buildCloudOpenApiSpec('https://infrahq.org')
    expect(spec.openapi).toBe('3.1.0')
    expect(spec.paths['/applications']).toBeTruthy()
    expect(spec.paths['/databases/clusters']).toBeTruthy()
    expect(spec.paths['/websocket-servers']).toBeTruthy()

    expect(CLOUD_REGIONS.length).toBeGreaterThanOrEqual(5)
    expect(CLOUD_INSTANCE_SIZES.length).toBeGreaterThanOrEqual(5)

    const settingsUi = readFileSync(join(process.cwd(), 'resources/views/dashboard/settings.stx'), 'utf8')
    expect(settingsUi).toContain('LARAVEL_CLOUD_API_URL')
    expect(settingsUi).toContain('/api/cloud/openapi.json')
  })

  test('manages full Application -> Environment -> Instances -> Background Processes -> Deployments -> Domains -> Commands lifecycle', async () => {
    const { project, productionEnv } = createCloudApplication({ name: 'SaaS Cloud App', provider: 'hetzner', region: 'fsn1' }, CTX)
    const appRes = toCloudAppResource(project, 'https://infrahq.org', CTX.teamId)
    expect(appRes.type).toBe('applications')
    expect(appRes.relationships?.environments).toBeTruthy()

    const stg = createCloudEnvironment(project.id, { name: 'staging', php_major_version: '8.4', uses_octane: true, uses_hibernation: true }, CTX)!
    expect(toCloudEnvResource(stg, 'https://infrahq.org', CTX.teamId).attributes.uses_hibernation).toBe(true)

    const patched = patchCloudEnvironment(stg.id, { php_major_version: '8.4', hibernation_timeout_seconds: 600 }, CTX)!
    expect(patched.hibernationIdleMinutes).toBe(10)

    // Stop (hibernate to $0) and start (wake)
    expect(setCloudEnvironmentPower(stg.id, false, CTX)?.status).toBe('hibernating')
    expect(setCloudEnvironmentPower(stg.id, true, CTX)?.status).toBe('active')

    // Environment variables
    const upserted = upsertCloudEnvVariables(productionEnv.id, { content: 'APP_ENV=production\nCACHE_STORE=redis\n' }, CTX)
    expect(upserted?.imported.length).toBe(2)
    expect(listCloudEnvVariables(productionEnv.id, CTX)?.content).toContain('CACHE_STORE=')

    // Instances & Background Processes
    const workerInst = createCloudInstance(productionEnv.id, { name: 'horizon-pool', type: 'worker', size: 'pro-4c-8g', min_replicas: 1, max_replicas: 6 }, CTX)!
    expect(listCloudInstances(productionEnv.id, CTX.teamId)?.length).toBeGreaterThanOrEqual(2)
    expect(patchCloudInstance(workerInst.id, { max_replicas: 10 }, CTX.teamId)?.maxReplicas).toBe(10)

    const proc = createCloudBackgroundProcess(workerInst.id, { type: 'horizon', command: 'php artisan horizon', processes: 2 }, CTX)!
    expect(listCloudBackgroundProcesses(workerInst.id, CTX.teamId)?.length).toBe(1)
    expect(patchCloudBackgroundProcess(proc.id, { processes: 4 }, CTX.teamId)?.processes).toBe(4)
    expect(deleteCloudBackgroundProcess(proc.id, CTX.teamId)).toBe(true)
    expect(deleteCloudInstance(workerInst.id, CTX.teamId)).toBe(true)

    // Deployments & cancel
    const dep = triggerCloudDeployment(productionEnv.id, { branch: 'main', message: 'Cloud API Ship' }, CTX)
    expect(dep.ok).toBe(true)
    if (dep.ok) {
      const depJson = toCloudDeploymentResource(dep.deployment, 'https://infrahq.org')
      expect(depJson.attributes.status).toBe('deployment.succeeded')
      expect(cancelCloudDeployment(dep.deployment.id, CTX)?.status).toBe('failed')
    }

    // Domains & verification
    const dom = createCloudDomain(productionEnv.id, { name: 'app.saas.dev', www_redirect: 'www_to_root' }, CTX)!
    expect(dom.status).toBe('pending')
    expect(verifyCloudDomain(dom.id, CTX.teamId)?.status).toBe('verified')
    expect(listCloudDomains(productionEnv.id, CTX.teamId)?.length).toBe(1)
    expect(deleteCloudDomain(dom.id, CTX.teamId)).toBe(true)

    // Guarded remote commands
    const okCmd = runCloudCommand(productionEnv.id, 'php artisan optimize', CTX)
    expect(okCmd).toMatchObject({ ok: false, status: 409 })
    expect(getCloudCommand(okCmd.command!.id, CTX.teamId)?.status).toBe('command.failure')
    expect(listCloudCommands(productionEnv.id, CTX.teamId)?.length).toBe(1)
    expect(runCloudCommand(productionEnv.id, 'rm -rf /', CTX)).toMatchObject({ ok: false, status: 422 })

    // Environment metrics & teardown
    const metrics = await getCloudEnvironmentMetrics(productionEnv.id, CTX.teamId)
    expect(metrics).toMatchObject({ requests_total: null, p95_latency_ms: null })
    expect(deleteCloudEnvironment(stg.id, CTX)).toBe(true)
  })

  test('manages Database Clusters, Schemas, Snapshots, Users, Caches, Buckets/Keys, WebSockets, IP Allowlists & Webhooks', () => {
    const cluster = createCloudDatabaseCluster({ name: 'cloud-pg-17', type: 'neon_serverless_postgres', storage: 50 }, CTX)
    expect(cluster.engine).toBe('postgres')

    const sch = createCloudClusterSchema(cluster.id, 'analytics', CTX.teamId)!
    expect(listCloudClusterSchemas(cluster.id, CTX.teamId)!.some(s => s.name === 'analytics')).toBe(true)
    expect(deleteCloudClusterSchema(cluster.id, sch.id, CTX.teamId)).toBe(true)

    const snap = createCloudClusterSnapshot(cluster.id, CTX)!
    expect(snap.status).toBe('simulated')
    expect(listCloudClusterSnapshots(cluster.id, CTX.teamId)!.length).toBeGreaterThanOrEqual(1)

    const dbUser = createCloudClusterUser(cluster.id, 'readonly_bi', 'read_only', CTX.teamId)!
    expect(dbUser.password).toMatch(/^cdb_/)
    expect(listCloudClusterUsers(cluster.id, CTX.teamId)!.length).toBe(1)

    const cache = createCloudCache({ name: 'cloud-valkey', type: 'valkey', size: '512mb' }, CTX)
    expect(listCloudCaches(CTX.teamId).some(c => c.id === cache.id)).toBe(true)
    expect(deleteCloudCache(cache.id, CTX.teamId)).toBe(true)

    const bucket = createCloudBucket({ name: 'user-uploads', visibility: 'private' }, CTX)
    expect(listCloudBuckets(CTX.teamId).some(b => b.id === bucket.id)).toBe(true)
    const key = createCloudBucketKey(bucket.id, 'laravel-s3', 'read_write', CTX.teamId)
    expect(key?.secretAccessKey).toMatch(/^ihq_r2_/)
    expect(deleteCloudBucket(bucket.id, CTX.teamId)).toBe(true)

    const ws = createCloudWebsocketServer({ name: 'reverb-eu' }, CTX)
    expect(listCloudWebsocketServers(CTX.teamId).some(w => w.id === ws.id)).toBe(true)
    const wsApp = createCloudWebsocketApp(ws.id, { name: 'chat-app', max_connections: 25000 }, CTX)!
    expect(wsApp.appSecret).toMatch(/^rvb_sec_/)
    expect(listCloudWebsocketApps(ws.id, CTX.teamId)?.length).toBe(1)
    expect(deleteCloudWebsocketApp(wsApp.id, CTX.teamId)).toBe(true)
    expect(deleteCloudWebsocketServer(ws.id, CTX.teamId)).toBe(true)

    const ipa = createCloudIpAllowlist('hq-office', ['203.0.113.0/24'], CTX)
    expect(listCloudIpAllowlists(CTX.teamId).some(a => a.id === ipa.id)).toBe(true)
    expect(deleteCloudIpAllowlist(ipa.id, CTX.teamId)).toBe(true)

    const wh = createCloudWebhook('https://hooks.acme.dev/cloud', ['deployment.succeeded'], CTX)
    expect(wh.secret).toMatch(/^whsec_/)
    expect(listCloudWebhooks(CTX.teamId).some(w => w.id === wh.id)).toBe(true)
    expect(deleteCloudWebhook(wh.id, CTX.teamId)).toBe(true)
  })
})
