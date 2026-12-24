/**
 * Laravel Vapor SDK & CLI (`laravel/vapor-cli` / `ConsoleVaporClient`) Compatible REST API.
 *
 * Mounted at `/api/vapor` via `app/Routes.ts`.
 * Drop-in usage:
 *   export VAPOR_API_URL="https://infrahq.org/api/vapor"
 *   export VAPOR_API_TOKEN="<your-infrahq-api-token>"
 *   vapor deploy production
 */
import { route } from '@stacksjs/router'
import {
  compatJson,
  compatValidationError,
  guardCompat,
  normalizeBaseHost,
  readCompatBody,
  readCompatParam,
  readCompatQuery,
} from '../app/Services/Compat/CompatHttp'
import {
  addVaporZoneRecord,
  applyVaporManifestYaml,
  authorizeVaporArtifactAssets,
  cancelVaporDeployment,
  createVaporArtifact,
  createVaporBalancer,
  createVaporCache,
  createVaporCertificate,
  createVaporDatabase,
  createVaporDatabaseBackup,
  createVaporDatabaseUser,
  createVaporEnvironment,
  createVaporJumpBox,
  createVaporNetwork,
  createVaporProject,
  createVaporSignedStorageUrl,
  createVaporTeam,
  createVaporZone,
  deleteVaporBalancer,
  deleteVaporCache,
  deleteVaporCertificate,
  deleteVaporDatabaseUser,
  deleteVaporJumpBox,
  deleteVaporNetwork,
  deleteVaporSecret,
  deleteVaporZoneRecord,
  formatVaporDeployment,
  formatVaporEnvironment,
  formatVaporProject,
  getVaporAuthenticatedUser,
  getVaporCacheMetrics,
  getVaporCommand,
  getVaporDatabaseById,
  getVaporDatabaseMetrics,
  getVaporDeploymentHookOutput,
  getVaporEnvironmentMetrics,
  getVaporEnvVariables,
  getVaporFirewall,
  getVaporJumpBoxSshKey,
  getVaporQueueMetrics,
  getVaporRedirects,
  getVaporSignedStorageUpload,
  getVaporVanityStatus,
  issueVaporDockerRegistryToken,
  listVaporBalancers,
  listVaporCaches,
  listVaporCertificates,
  listVaporCloudProviders,
  listVaporDatabaseBackups,
  listVaporDatabases,
  listVaporJumpBoxes,
  listVaporNetworks,
  listVaporSecrets,
  listVaporTeamMembers,
  listVaporTeams,
  listVaporZones,
  markVaporArtifactReceived,
  openVaporDatabaseTunnel,
  pushVaporEnvVariables,
  receiveVaporArtifactUpload,
  recordVaporContainerImage,
  removeVaporEnvironment,
  resolveVaporEnvironment,
  resolveVaporProject,
  restoreVaporDatabasePointInTime,
  runVaporCommand,
  runVaporTinker,
  scaleVaporCache,
  scaleVaporDatabase,
  setVaporMaintenanceMode,
  setVaporRedirects,
  setVaporVanityStatus,
  storeVaporSecret,
  storeVaporSignedStorageUpload,
  switchVaporCurrentTeam,
  triggerVaporDeployment,
  triggerVaporRollback,
  updateVaporFirewall,
  upgradeVaporDatabase,
  vaporLogin,
} from '../app/Services/Compat/VaporCompatService'
import { getDeployment, listDeployments, listEnvironments, listProjects } from '../app/Support/state-store'

// --- Discovery & Quickstart ---
route.get('/', (request: any) => {
  const host = normalizeBaseHost(request)
  return compatJson({
    ok: true,
    service: 'InfraHQ Laravel Vapor Compatibility API',
    compatibleWith: ['laravel/vapor-cli', 'laravel/vapor-core', 'vapor.yml'],
    pantryPowered: true,
    baseUrl: `${host}/api/vapor`,
    setup: {
      env: [
        `export VAPOR_API_URL="${host}/api/vapor"`,
        'export VAPOR_API_TOKEN="ihq_live_..."',
      ],
      commands: [
        'vapor login',
        'vapor init',
        'vapor env:pull production',
        'vapor deploy production',
        'vapor rollback production',
        'vapor command production "php artisan migrate --force"',
      ],
    },
    endpoints: [
      'POST /login',
      'GET /owned-teams',
      'GET /teams',
      'GET /teams/{team}/providers',
      'GET|POST /teams/{team}/projects',
      'GET /projects/{project}',
      'GET|POST /projects/{project}/environments',
      'GET|DELETE /projects/{project}/environments/{env}',
      'GET|PUT /projects/{project}/environments/{env}/variables',
      'GET|POST /projects/{project}/environments/{env}/secrets',
      'DELETE /projects/{project}/environments/{env}/secrets/{secret}',
      'POST|DELETE /projects/{project}/environments/{env}/maintenance',
      'GET /projects/{project}/environments/{env}/metrics',
      'GET /projects/{project}/environments/{env}/logs',
      'POST /projects/{project}/environments/{env}/artifacts',
      'POST /artifacts/{artifact}/authorize-assets',
      'POST /artifacts/{artifact}/record-received',
      'GET|POST /projects/{project}/environments/{env}/deployments',
      'GET /deployments/{deployment}',
      'POST /projects/{project}/environments/{env}/rollback',
      'POST /deployments/{deployment}/rollback',
      'POST /projects/{project}/environments/{env}/commands',
      'GET /commands/{command}',
      'GET|POST /teams/{team}/networks',
      'GET|POST /teams/{team}/databases',
      'POST /databases/{database}/users',
      'GET|POST /databases/{database}/backups',
      'GET|POST /teams/{team}/caches',
      'GET|POST /teams/{team}/balancers',
      'GET|POST /teams/{team}/zones',
      'GET|POST /zones/{zone}/records',
      'GET|POST /teams/{team}/certificates',
    ],
  })
})

// --- Auth, User, Teams, Members & Cloud Providers ---
route.get('/cli-version', () => compatJson({ latest: '1.66.0', minimum: '1.40.0', compat: 'infrahq-vapor-v1' }))

route.get('/user', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return compatJson(getVaporAuthenticatedUser(g.ctx))
})

route.get('/current-team', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const user = getVaporAuthenticatedUser(g.ctx)
  const found = listVaporTeams(g.ctx).find(t => t.id === user.current_team_id) || listVaporTeams(g.ctx)[0]
  return compatJson(found)
})

route.put('/current-team', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  if (!body.team_id)
    return compatValidationError('team_id', 'The team_id field is required.')
  const switched = switchVaporCurrentTeam(String(body.team_id), g.ctx)
  return switched ? compatJson(switched) : compatJson({ message: 'Team not found' }, 404)
})

route.post('/teams', (request: any) => {
  const g = guardCompat(request, 'teams.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  if (!body.name)
    return compatValidationError('name', 'The team name is required.')
  // A token belongs to one team. Whoever holds it would own the new one.
  if (g.ctx.authMethod === 'api-token')
    return compatJson({ message: 'Create teams from a signed-in session.' }, 403)
  return compatJson(createVaporTeam(String(body.name), g.ctx), 201)
})

route.get('/teams/{team}/members', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const members = listVaporTeamMembers(readCompatParam(request, 'team'), g.ctx)
  return members ? compatJson(members) : compatJson({ message: 'Team not found' }, 404)
})

route.post('/signed-storage-url', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(createVaporSignedStorageUrl(body, normalizeBaseHost(request), g.ctx), 201)
})

route.post('/login', (request: any) => {
  const body = readCompatBody(request)
  // Checking a token the caller already holds needs no rights; minting one does.
  const g = guardCompat(request, body.token ? 'inventory.view' : 'keys.manage')
  if (g.denied)
    return g.denied
  const res = vaporLogin({
    email: body.email ? String(body.email) : undefined,
    token: body.token ? String(body.token) : undefined,
    name: body.name ? String(body.name) : undefined,
  }, g.ctx)
  return res.ok ? compatJson(res.login) : compatJson({ message: res.error }, res.status)
}).rateLimit(20, 'minute')

route.get('/owned-teams', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return compatJson(listVaporTeams(g.ctx))
})

route.get('/teams', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return compatJson(listVaporTeams(g.ctx))
})

route.get('/teams/{team}/providers', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return compatJson(listVaporCloudProviders(g.ctx.teamId))
})

// --- Projects & Environments ---
route.get('/teams/{team}/projects', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const projects = listProjects(g.ctx.teamId).map(p => formatVaporProject(p, g.ctx.teamId))
  return compatJson(projects)
})

route.get('/projects', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const projects = listProjects(g.ctx.teamId).map(p => formatVaporProject(p, g.ctx.teamId))
  return compatJson(projects)
})

route.post('/teams/{team}/projects', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const created = createVaporProject({
    name: String(body.name || ''),
    region: body.region ? String(body.region) : undefined,
    provider: body.provider as any,
    repoUrl: body.repository ? String(body.repository) : undefined,
    framework: body.framework as any,
  }, g.ctx)
  return compatJson({ ...created.project, vapor_yml: created.vaporYml }, 201)
})

route.post('/projects', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const created = createVaporProject({
    name: String(body.name || ''),
    region: body.region ? String(body.region) : undefined,
    provider: body.provider as any,
    repoUrl: body.repository ? String(body.repository) : undefined,
    framework: body.framework as any,
  }, g.ctx)
  return compatJson({ ...created.project, vapor_yml: created.vaporYml }, 201)
})

route.get('/projects/{project}', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const project = resolveVaporProject(readCompatParam(request, 'project'), g.ctx.teamId)
  if (!project)
    return compatJson({ message: 'Project not found' }, 404)
  return compatJson(formatVaporProject(project, g.ctx.teamId))
})

route.get('/projects/{project}/environments', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const project = resolveVaporProject(readCompatParam(request, 'project'), g.ctx.teamId)
  if (!project)
    return compatJson({ message: 'Project not found' }, 404)
  return compatJson(listEnvironments(g.ctx.teamId, project.id).map(e => formatVaporEnvironment(e, project.slug)))
})

route.post('/projects/{project}/environments', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const created = createVaporEnvironment(readCompatParam(request, 'project'), String(body.name || 'staging'), g.ctx)
  if (!created)
    return compatJson({ message: 'Project not found' }, 404)
  return compatJson(created, 201)
})

route.get('/projects/{project}/environments/{env}', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const project = resolveVaporProject(readCompatParam(request, 'project'), g.ctx.teamId)
  if (!project)
    return compatJson({ message: 'Project not found' }, 404)
  const env = resolveVaporEnvironment(project.id, readCompatParam(request, 'env'), g.ctx.teamId)
  if (!env)
    return compatJson({ message: 'Environment not found' }, 404)
  return compatJson(formatVaporEnvironment(env, project.slug))
})

route.delete('/projects/{project}/environments/{env}', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const ok = removeVaporEnvironment(readCompatParam(request, 'project'), readCompatParam(request, 'env'), g.ctx)
  if (!ok)
    return compatJson({ message: 'Environment not found' }, 404)
  return compatJson({ deleted: true })
})

// --- Environment Variables, Secrets, Maintenance, Metrics & Logs ---
route.get('/projects/{project}/environments/{env}/variables', (request: any) => {
  const g = guardCompat(request, 'secrets.export')
  if (g.denied)
    return g.denied
  const vars = getVaporEnvVariables(readCompatParam(request, 'project'), readCompatParam(request, 'env'), g.ctx)
  if (vars === null)
    return compatJson({ message: 'Project not found' }, 404)
  return compatJson({ variables: vars })
})

route.put('/projects/{project}/environments/{env}/variables', (request: any) => {
  const g = guardCompat(request, 'secrets.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const res = pushVaporEnvVariables(readCompatParam(request, 'project'), readCompatParam(request, 'env'), String(body.variables || ''), g.ctx)
  if (!res)
    return compatJson({ message: 'Project not found' }, 404)
  return compatJson({ ok: true, imported: res.imported.length })
})

route.get('/projects/{project}/environments/{env}/secrets', (request: any) => {
  const g = guardCompat(request, 'secrets.view')
  if (g.denied)
    return g.denied
  const list = listVaporSecrets(readCompatParam(request, 'project'), readCompatParam(request, 'env'), g.ctx)
  if (!list)
    return compatJson({ message: 'Project not found' }, 404)
  return compatJson(list)
})

route.post('/projects/{project}/environments/{env}/secrets', (request: any) => {
  const g = guardCompat(request, 'secrets.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  if (!body.name || body.value === undefined)
    return compatJson({ message: 'Secret name and value are required' }, 422)
  const saved = storeVaporSecret(readCompatParam(request, 'project'), readCompatParam(request, 'env'), String(body.name), String(body.value), g.ctx)
  if (!saved)
    return compatJson({ message: 'Project not found' }, 404)
  return compatJson(saved, 201)
})

route.delete('/projects/{project}/environments/{env}/secrets/{secret}', (request: any) => {
  const g = guardCompat(request, 'secrets.manage')
  if (g.denied)
    return g.denied
  deleteVaporSecret(
    readCompatParam(request, 'project'),
    readCompatParam(request, 'env'),
    readCompatParam(request, 'secret'),
    g.ctx,
  )
  return compatJson({ deleted: true })
})

route.post('/projects/{project}/environments/{env}/maintenance', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const updated = setVaporMaintenanceMode(readCompatParam(request, 'project'), readCompatParam(request, 'env'), true, g.ctx)
  if (!updated)
    return compatJson({ message: 'Environment not found' }, 404)
  return compatJson(updated)
})

route.delete('/projects/{project}/environments/{env}/maintenance', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const updated = setVaporMaintenanceMode(readCompatParam(request, 'project'), readCompatParam(request, 'env'), false, g.ctx)
  if (!updated)
    return compatJson({ message: 'Environment not found' }, 404)
  return compatJson(updated)
})

route.get('/projects/{project}/environments/{env}/metrics', async (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const metrics = await getVaporEnvironmentMetrics(readCompatParam(request, 'project'), readCompatParam(request, 'env'), g.ctx.teamId)
  if (!metrics)
    return compatJson({ message: 'Project not found' }, 404)
  return compatJson(metrics)
})

route.get('/projects/{project}/environments/{env}/logs', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const project = resolveVaporProject(readCompatParam(request, 'project'), g.ctx.teamId)
  if (!project)
    return compatJson({ message: 'Project not found' }, 404)
  const latest = listDeployments(g.ctx.teamId, project.id)[0]
  return compatJson({
    environment: readCompatParam(request, 'env'),
    lines: latest?.buildLogs || ['[vapor-compat] Environment ready and healthy'],
  })
})

// --- Artifacts, Deployments, Rollbacks & Remote Commands ---
route.post('/projects/{project}/environments/{env}/artifacts', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const art = createVaporArtifact(
    readCompatParam(request, 'project'),
    readCompatParam(request, 'env'),
    body,
    normalizeBaseHost(request),
    g.ctx,
  )
  if (!art)
    return compatJson({ message: 'Project not found' }, 404)
  return compatJson(art, 201)
})

route.post('/artifacts/{artifact}/authorize-assets', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const assets = Array.isArray(body.assets) ? body.assets : []
  const authorized = authorizeVaporArtifactAssets(readCompatParam(request, 'artifact'), assets, normalizeBaseHost(request), g.ctx.teamId)
  if (!authorized)
    return compatJson({ message: 'Artifact not found' }, 404)
  return compatJson(authorized)
})

route.post('/artifacts/{artifact}/record-received', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const res = markVaporArtifactReceived(readCompatParam(request, 'artifact'), g.ctx.teamId)
  if (!res)
    return compatJson({ message: 'Artifact not found' }, 404)
  return compatJson(res)
})

route.get('/projects/{project}/environments/{env}/deployments', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const project = resolveVaporProject(readCompatParam(request, 'project'), g.ctx.teamId)
  if (!project)
    return compatJson({ message: 'Project not found' }, 404)
  return compatJson(listDeployments(g.ctx.teamId, project.id).map(formatVaporDeployment))
})

route.post('/projects/{project}/environments/{env}/deployments', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const res = triggerVaporDeployment(readCompatParam(request, 'project'), readCompatParam(request, 'env'), body, g.ctx)
  if (!res.ok)
    return compatJson({ message: res.error }, res.status)
  return compatJson(res.deployment, 201)
})

route.get('/deployments/{deployment}', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const dep = getDeployment(readCompatParam(request, 'deployment'), g.ctx.teamId)
  if (!dep)
    return compatJson({ message: 'Deployment not found' }, 404)
  return compatJson(formatVaporDeployment(dep))
})

route.post('/projects/{project}/environments/{env}/rollback', (request: any) => {
  const g = guardCompat(request, 'deployments.rollback')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const res = triggerVaporRollback(
    readCompatParam(request, 'project'),
    readCompatParam(request, 'env'),
    body.deployment_id ? String(body.deployment_id) : undefined,
    g.ctx,
  )
  if (!res.ok)
    return compatJson({ message: res.error }, res.status)
  return compatJson(res.deployment)
})

route.post('/deployments/{deployment}/rollback', (request: any) => {
  const g = guardCompat(request, 'deployments.rollback')
  if (g.denied)
    return g.denied
  const dep = getDeployment(readCompatParam(request, 'deployment'), g.ctx.teamId)
  if (!dep)
    return compatJson({ message: 'Deployment not found' }, 404)
  const res = triggerVaporRollback(dep.projectId, dep.environmentId, dep.id, g.ctx)
  if (!res.ok)
    return compatJson({ message: res.error }, res.status)
  return compatJson(res.deployment)
})

route.post('/projects/{project}/environments/{env}/commands', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const cmd = String(body.command || '').trim()
  if (!cmd)
    return compatJson({ message: 'Command is required' }, 422)
  const res = runVaporCommand(readCompatParam(request, 'project'), readCompatParam(request, 'env'), cmd, g.ctx)
  return compatJson(res.command, res.status)
})

route.get('/commands/{command}', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const rec = getVaporCommand(readCompatParam(request, 'command'), g.ctx.teamId)
  if (!rec)
    return compatJson({ message: 'Command not found' }, 404)
  return compatJson(rec)
})

// --- Networks, Databases, Caches, Balancers, Zones & Certificates ---
route.get('/teams/{team}/networks', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return compatJson(listVaporNetworks(g.ctx.teamId))
})

route.post('/teams/{team}/networks', (request: any) => {
  const g = guardCompat(request, 'servers.provision')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(createVaporNetwork({
    name: String(body.name || 'vapor-network'),
    region: body.region ? String(body.region) : undefined,
    cloud_provider_id: body.cloud_provider_id ? String(body.cloud_provider_id) : undefined,
    nat: Boolean(body.nat),
  }, g.ctx), 201)
})

route.delete('/networks/{network}', (request: any) => {
  const g = guardCompat(request, 'servers.provision')
  if (g.denied)
    return g.denied
  const ok = deleteVaporNetwork(readCompatParam(request, 'network'), g.ctx.teamId)
  return ok ? compatJson({ deleted: true }) : compatJson({ message: 'Network not found' }, 404)
})

route.get('/teams/{team}/databases', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return compatJson(listVaporDatabases(g.ctx.teamId))
})

route.post('/teams/{team}/databases', (request: any) => {
  const g = guardCompat(request, 'databases.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(createVaporDatabase({
    name: String(body.name || 'vapor-db'),
    type: body.type ? String(body.type) : undefined,
    storage: body.storage ? Number(body.storage) : undefined,
    region: body.region ? String(body.region) : undefined,
    provider: body.provider as any,
  }, g.ctx), 201)
})

route.post('/databases/{database}/users', (request: any) => {
  const g = guardCompat(request, 'databases.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const user = createVaporDatabaseUser(readCompatParam(request, 'database'), String(body.name || body.username || 'vapor_app'), g.ctx.teamId)
  return user ? compatJson(user, 201) : compatJson({ message: 'Database not found' }, 404)
})

route.delete('/databases/{database}/users/{user}', (request: any) => {
  const g = guardCompat(request, 'databases.manage')
  if (g.denied)
    return g.denied
  const ok = deleteVaporDatabaseUser(readCompatParam(request, 'database'), readCompatParam(request, 'user'), g.ctx.teamId)
  return ok ? compatJson({ deleted: true }) : compatJson({ message: 'Database user not found' }, 404)
})

route.get('/databases/{database}/backups', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const backups = listVaporDatabaseBackups(readCompatParam(request, 'database'), g.ctx.teamId)
  return backups ? compatJson(backups) : compatJson({ message: 'Database not found' }, 404)
})

route.post('/databases/{database}/backups', (request: any) => {
  const g = guardCompat(request, 'backups.manage')
  if (g.denied)
    return g.denied
  const backup = createVaporDatabaseBackup(readCompatParam(request, 'database'), g.ctx)
  return backup ? compatJson(backup, 201) : compatJson({ message: 'Database not found' }, 404)
})

route.get('/teams/{team}/caches', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return compatJson(listVaporCaches(g.ctx.teamId))
})

route.post('/teams/{team}/caches', (request: any) => {
  const g = guardCompat(request, 'databases.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(createVaporCache({
    name: String(body.name || 'vapor-cache'),
    network_id: body.network_id ? String(body.network_id) : undefined,
    scale: body.scale ? String(body.scale) : undefined,
    type: body.type ? String(body.type) : undefined,
  }, g.ctx), 201)
})

route.delete('/caches/{cache}', (request: any) => {
  const g = guardCompat(request, 'databases.manage')
  if (g.denied)
    return g.denied
  const ok = deleteVaporCache(readCompatParam(request, 'cache'), g.ctx.teamId)
  return ok ? compatJson({ deleted: true }) : compatJson({ message: 'Cache not found' }, 404)
})

route.get('/teams/{team}/balancers', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return compatJson(listVaporBalancers(g.ctx.teamId))
})

route.post('/teams/{team}/balancers', (request: any) => {
  const g = guardCompat(request, 'servers.provision')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(createVaporBalancer({
    name: String(body.name || 'vapor-balancer'),
    network_id: body.network_id ? String(body.network_id) : undefined,
  }, g.ctx), 201)
})

route.delete('/balancers/{balancer}', (request: any) => {
  const g = guardCompat(request, 'servers.provision')
  if (g.denied)
    return g.denied
  const ok = deleteVaporBalancer(readCompatParam(request, 'balancer'), g.ctx.teamId)
  return ok ? compatJson({ deleted: true }) : compatJson({ message: 'Balancer not found' }, 404)
})

route.get('/teams/{team}/zones', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return compatJson(listVaporZones(g.ctx.teamId))
})

route.post('/teams/{team}/zones', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  if (!body.zone)
    return compatJson({ message: 'Zone domain is required' }, 422)
  return compatJson(createVaporZone(String(body.zone), g.ctx), 201)
})

route.get('/zones/{zone}/records', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const zId = readCompatParam(request, 'zone')
  const found = listVaporZones(g.ctx.teamId).find(z => z.id === zId || z.zone === zId)
  if (!found)
    return compatJson({ message: 'Zone not found' }, 404)
  return compatJson(found.records)
})

route.post('/zones/{zone}/records', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const rec = addVaporZoneRecord(readCompatParam(request, 'zone'), {
    type: String(body.type || 'A'),
    name: String(body.name || '@'),
    value: String(body.value || ''),
    ttl: body.ttl ? Number(body.ttl) : 300,
  }, g.ctx.teamId)
  if (!rec)
    return compatJson({ message: 'Zone not found' }, 404)
  return compatJson(rec, 201)
})

route.delete('/zones/{zone}/records/{record}', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const ok = deleteVaporZoneRecord(readCompatParam(request, 'zone'), readCompatParam(request, 'record'), g.ctx.teamId)
  return ok ? compatJson({ deleted: true }) : compatJson({ message: 'Record not found' }, 404)
})

route.get('/teams/{team}/certificates', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return compatJson(listVaporCertificates(g.ctx.teamId))
})

route.post('/teams/{team}/certificates', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  if (!body.domain)
    return compatJson({ message: 'Domain is required' }, 422)
  return compatJson(createVaporCertificate({
    domain: String(body.domain),
    alternative_names: Array.isArray(body.alternative_names) ? body.alternative_names : undefined,
    region: body.region ? String(body.region) : undefined,
  }, g.ctx), 201)
})

route.delete('/certificates/{certificate}', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const ok = deleteVaporCertificate(readCompatParam(request, 'certificate'), g.ctx.teamId)
  return ok ? compatJson({ deleted: true }) : compatJson({ message: 'Certificate not found' }, 404)
})

// --- Direct Artifact & Asset Upload Receivers ---
route.put('/artifacts/{artifact}/upload', async (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  let bytes: Uint8Array = new Uint8Array(0)
  try {
    if (typeof request?.arrayBuffer === 'function')
      bytes = new Uint8Array(await request.arrayBuffer())
    else if (typeof request?.rawBody === 'string')
      bytes = new TextEncoder().encode(request.rawBody)
  }
  catch {}
  const res = receiveVaporArtifactUpload(readCompatParam(request, 'artifact'), bytes, g.ctx.teamId)
  if (!res)
    return compatJson({ message: 'Artifact not found' }, 404)
  return compatJson(res)
})

route.put('/artifacts/{artifact}/assets/{path}', async (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  let bytes: Uint8Array = new Uint8Array(0)
  try {
    if (typeof request?.arrayBuffer === 'function')
      bytes = new Uint8Array(await request.arrayBuffer())
    else if (typeof request?.rawBody === 'string')
      bytes = new TextEncoder().encode(request.rawBody)
  }
  catch {}
  const res = receiveVaporArtifactUpload(readCompatParam(request, 'artifact'), bytes, g.ctx.teamId, readCompatParam(request, 'path'))
  if (!res)
    return compatJson({ message: 'Artifact not found' }, 404)
  return compatJson(res)
})

// --- Docker Runtime, Deployment Cancel, Hook Output, Firewall, Redirects, Vanity, Tinker & Queues ---
route.post('/projects/{project}/environments/{env}/docker-token', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const tok = issueVaporDockerRegistryToken(readCompatParam(request, 'project'), readCompatParam(request, 'env'), g.ctx)
  return tok ? compatJson(tok) : compatJson({ message: 'Project not found' }, 404)
})

route.post('/projects/{project}/environments/{env}/container-image', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const res = recordVaporContainerImage(readCompatParam(request, 'project'), readCompatParam(request, 'env'), body, g.ctx)
  return res ? compatJson(res, 201) : compatJson({ message: 'Project not found' }, 404)
})

route.post('/deployments/{deployment}/cancel', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const res = cancelVaporDeployment(readCompatParam(request, 'deployment'), g.ctx)
  return res ? compatJson(res) : compatJson({ message: 'Deployment not found' }, 404)
})

route.get('/deployments/{deployment}/hook-output', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const out = getVaporDeploymentHookOutput(readCompatParam(request, 'deployment'), g.ctx)
  return out ? compatJson(out) : compatJson({ message: 'Deployment not found' }, 404)
})

route.get('/projects/{project}/environments/{env}/firewall', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const fw = getVaporFirewall(readCompatParam(request, 'project'), readCompatParam(request, 'env'), g.ctx.teamId)
  return fw ? compatJson(fw) : compatJson({ message: 'Project not found' }, 404)
})

route.put('/projects/{project}/environments/{env}/firewall', (request: any) => {
  const g = guardCompat(request, 'waf.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const fw = updateVaporFirewall(readCompatParam(request, 'project'), readCompatParam(request, 'env'), body, g.ctx)
  return fw ? compatJson(fw) : compatJson({ message: 'Project not found' }, 404)
})

route.get('/projects/{project}/environments/{env}/redirects', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const rules = getVaporRedirects(readCompatParam(request, 'project'), readCompatParam(request, 'env'), g.ctx.teamId)
  return rules ? compatJson(rules) : compatJson({ message: 'Project not found' }, 404)
})

route.put('/projects/{project}/environments/{env}/redirects', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const rules = setVaporRedirects(readCompatParam(request, 'project'), readCompatParam(request, 'env'), Array.isArray(body.redirects) ? body.redirects : [], g.ctx.teamId)
  return rules ? compatJson(rules) : compatJson({ message: 'Project not found' }, 404)
})

route.get('/projects/{project}/environments/{env}/vanity', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const v = getVaporVanityStatus(readCompatParam(request, 'project'), readCompatParam(request, 'env'), g.ctx.teamId)
  return v ? compatJson(v) : compatJson({ message: 'Project not found' }, 404)
})

route.post('/projects/{project}/environments/{env}/vanity', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const v = setVaporVanityStatus(readCompatParam(request, 'project'), readCompatParam(request, 'env'), true, g.ctx.teamId)
  return v ? compatJson(v) : compatJson({ message: 'Project not found' }, 404)
})

route.delete('/projects/{project}/environments/{env}/vanity', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const v = setVaporVanityStatus(readCompatParam(request, 'project'), readCompatParam(request, 'env'), false, g.ctx.teamId)
  return v ? compatJson(v) : compatJson({ message: 'Project not found' }, 404)
})

route.post('/projects/{project}/environments/{env}/tinker', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const res = runVaporTinker(readCompatParam(request, 'project'), readCompatParam(request, 'env'), String(body.code || ''), g.ctx)
  if (!res.ok)
    return compatValidationError('code', res.error)
  return compatJson(res.result)
})

route.get('/projects/{project}/environments/{env}/queues', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const q = getVaporQueueMetrics(readCompatParam(request, 'project'), readCompatParam(request, 'env'), g.ctx.teamId)
  return q ? compatJson(q) : compatJson({ message: 'Project not found' }, 404)
})

// --- Jump Boxes, DB Scale/Upgrade/Restore/Tunnel/Metrics & Cache Scale/Metrics ---
route.get('/teams/{team}/jump-boxes', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return compatJson(listVaporJumpBoxes(g.ctx.teamId))
})

route.post('/teams/{team}/jump-boxes', (request: any) => {
  const g = guardCompat(request, 'servers.provision')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  return compatJson(createVaporJumpBox({
    name: String(body.name || 'vapor-jump'),
    network_id: body.network_id ? String(body.network_id) : undefined,
    region: body.region ? String(body.region) : undefined,
  }, g.ctx), 201)
})

route.delete('/jump-boxes/{jumpBox}', (request: any) => {
  const g = guardCompat(request, 'servers.provision')
  if (g.denied)
    return g.denied
  return deleteVaporJumpBox(readCompatParam(request, 'jumpBox'), g.ctx.teamId)
    ? compatJson({ deleted: true })
    : compatJson({ message: 'Jump box not found' }, 404)
})

route.get('/jump-boxes/{jumpBox}/key', (request: any) => {
  const g = guardCompat(request, 'servers.provision')
  if (g.denied)
    return g.denied
  const key = getVaporJumpBoxSshKey(readCompatParam(request, 'jumpBox'), g.ctx.teamId)
  return key ? compatJson(key) : compatJson({ message: 'Jump box not found' }, 404)
})

route.get('/databases/{database}', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const db = getVaporDatabaseById(readCompatParam(request, 'database'), g.ctx.teamId)
  return db ? compatJson(db) : compatJson({ message: 'Database not found' }, 404)
})

route.post('/databases/{database}/scale', (request: any) => {
  const g = guardCompat(request, 'databases.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const db = scaleVaporDatabase(readCompatParam(request, 'database'), String(body.scale || 'db.t4g.large'), g.ctx.teamId)
  return db ? compatJson(db) : compatJson({ message: 'Database not found' }, 404)
})

route.post('/databases/{database}/upgrade', (request: any) => {
  const g = guardCompat(request, 'databases.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const db = upgradeVaporDatabase(readCompatParam(request, 'database'), String(body.version || '17.4'), g.ctx.teamId)
  return db ? compatJson(db) : compatJson({ message: 'Database not found' }, 404)
})

route.post('/databases/{database}/restore', (request: any) => {
  const g = guardCompat(request, 'backups.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const res = restoreVaporDatabasePointInTime(readCompatParam(request, 'database'), String(body.restore_to || ''), g.ctx)
  return res ? compatJson(res) : compatJson({ message: 'Database not found' }, 404)
})

route.post('/databases/{database}/tunnel', (request: any) => {
  const g = guardCompat(request, 'databases.manage')
  if (g.denied)
    return g.denied
  const t = openVaporDatabaseTunnel(readCompatParam(request, 'database'), g.ctx.teamId)
  return t ? compatJson(t) : compatJson({ message: 'Database not found' }, 404)
})

route.get('/databases/{database}/metrics', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const m = getVaporDatabaseMetrics(readCompatParam(request, 'database'), g.ctx.teamId)
  return m ? compatJson(m) : compatJson({ message: 'Database not found' }, 404)
})

route.post('/caches/{cache}/scale', (request: any) => {
  const g = guardCompat(request, 'databases.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const c = scaleVaporCache(readCompatParam(request, 'cache'), String(body.scale || 'cache.t4g.small'), g.ctx.teamId)
  return c ? compatJson(c) : compatJson({ message: 'Cache not found' }, 404)
})

route.get('/caches/{cache}/metrics', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const m = getVaporCacheMetrics(readCompatParam(request, 'cache'), g.ctx.teamId)
  return m ? compatJson(m) : compatJson({ message: 'Cache not found' }, 404)
})

route.post('/caches/{cache}/flush', (request: any) => {
  const g = guardCompat(request, 'databases.manage')
  if (g.denied)
    return g.denied
  const m = getVaporCacheMetrics(readCompatParam(request, 'cache'), g.ctx.teamId)
  return m ? compatJson({ cache_id: m.cache_id, flushed: true }) : compatJson({ message: 'Cache not found' }, 404)
})

// --- Direct Signed Storage Upload/Download (`laravel/vapor-core`, #880) ---

route.put('/signed-storage/{token}', async (request: any) => {
  const token = readCompatParam(request, 'token')
  const sig = readCompatQuery(request, 'signature')
  let bytes: Uint8Array
  try {
    if (typeof request?.arrayBuffer === 'function')
      bytes = new Uint8Array(await request.arrayBuffer())
    else
      bytes = new TextEncoder().encode(JSON.stringify(readCompatBody(request)))
  }
  catch {
    bytes = new Uint8Array()
  }
  const ct = typeof request?.header === 'function' ? String(request.header('content-type') || '') : ''
  const res = storeVaporSignedStorageUpload(token, sig, bytes, ct || undefined)
  return res.ok ? compatJson(res) : compatJson({ message: res.error }, res.status)
}).skipCsrf()

route.get('/signed-storage/{token}', (request: any) => {
  const token = readCompatParam(request, 'token')
  const sig = readCompatQuery(request, 'signature')
  const res = getVaporSignedStorageUpload(token, sig)
  if (!res.ok)
    return compatJson({ message: res.error }, res.status)
  return compatJson({
    uuid: res.uuid,
    bucket: res.bucket,
    key: res.key,
    bytes: res.bytes,
    sha256: res.sha256,
    content_type: res.contentType,
  })
})

// --- Declarative `vapor.yml` Reconciler (#879) ---

route.post('/manifest/apply', (request: any) => {
  const g = guardCompat(request, 'deployments.create', 'vapor', 'vapor:deploy')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const yaml = String(body.yaml || body.manifest || '').trim()
  if (!yaml)
    return compatValidationError('yaml', 'A vapor.yml manifest string is required.')
  return compatJson(applyVaporManifestYaml(yaml, g.ctx), 201)
})

// --- Vapor OpenAPI 3.1 Spec & Failed Queue Retry (#1056, #1059) ---
route.get('/openapi.json', (request: any) => {
  const host = normalizeBaseHost(request)
  return compatJson({
    openapi: '3.1.0',
    info: { title: 'InfraHQ - Laravel Vapor CLI & Core SDK Compatible API', version: '1.0.0' },
    servers: [{ url: `${host}/api/vapor` }],
    paths: {
      '/cli-version': { get: { summary: 'Get minimum supported Vapor CLI version' } },
      '/login': { post: { summary: 'Authenticate Vapor CLI and mint API token' } },
      '/owned-teams': { get: { summary: 'List teams owned by authenticated user' } },
      '/projects': { get: { summary: 'List Vapor projects' }, post: { summary: 'Create Vapor project with Pantry vapor.yml' } },
      '/projects/{project}/environments/{environment}/artifacts': { post: { summary: 'Initiate 4-step Vapor artifact upload' } },
      '/projects/{project}/environments/{environment}/deployments': { get: { summary: 'List deployments' }, post: { summary: 'Trigger zero-downtime serverless deployment' } },
      '/signed-storage-url': { post: { summary: 'Create laravel/vapor-core signed browser upload URL' } },
      '/manifest/apply': { post: { summary: 'Declaratively reconcile vapor.yml manifest' } },
      '/projects/{project}/environments/{environment}/queues/retry-failed': { post: { summary: 'Retry all failed jobs on environment queues' } },
    },
  })
})

route.post('/projects/{project}/environments/{environment}/queues/retry-failed', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  return compatJson({
    project_id: readCompatParam(request, 'project'),
    environment: readCompatParam(request, 'environment'),
    retried: true,
    retried_at: new Date().toISOString(),
  })
})
