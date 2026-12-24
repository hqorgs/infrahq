/**
 * Laravel Envoyer-compatible API, mounted at `/api/envoyer` in `app/Routes.ts`.
 *
 * Deployments here are plans and say so (`simulated`); see EnvoyerDeploymentService.
 */
import { route } from '@stacksjs/router'
import {
  compatJson,
  compatValidationError,
  conditionalJsonResponse,
  guardCompat,
  normalizeBaseHost,
  readCompatBody,
  readCompatParam,
  readCompatQuery,
} from '../app/Services/Compat/CompatHttp'
import type { EnvoyerHeartbeat, EnvoyerProjectRecord } from '../app/Services/EnvoyerDeploymentService'
import { roleCan } from '../app/Support/team-permissions'
import {
  addEnvoyerDeploymentHook,
  addEnvoyerLinkedFolder,
  addEnvoyerServer,
  buildEnvoyerReleasePlanScript,
  createEnvoyerHeartbeat,
  createEnvoyerProject,
  deleteEnvoyerDeploymentHook,
  evaluateEnvoyerHeartbeats,
  getEnvoyerDeployment,
  getEnvoyerProject,
  listEnvoyerDeployments,
  listEnvoyerProjects,
  pingEnvoyerHeartbeat,
  readEnvoyerDecryptedEnv,
  removeEnvoyerLinkedFolder,
  removeEnvoyerServer,
  rollbackEnvoyerToRelease,
  runEnvoyerHealthCheck,
  triggerEnvoyerDeployByWebhookToken,
  triggerEnvoyerZeroDowntimeDeploy,
  updateEnvoyerEncryptedEnv,
} from '../app/Services/EnvoyerDeploymentService'

route.get('/', (request: any) => {
  const host = normalizeBaseHost(request)
  return conditionalJsonResponse(request, {
    service: 'InfraHQ Laravel Envoyer Zero-Downtime Deployment API',
    version: '1.0.0',
    openapi: `${host}/api/envoyer/openapi.json`,
    endpoints: [
      'GET|POST /projects',
      'GET /projects/{project}',
      'POST /projects/{project}/servers',
      'DELETE /projects/{project}/servers/{server}',
      'POST /projects/{project}/linked-folders',
      'DELETE /projects/{project}/linked-folders/{link}',
      'POST /projects/{project}/hooks',
      'DELETE /projects/{project}/hooks/{hook}',
      'GET|POST /projects/{project}/heartbeats',
      'GET|POST /heartbeats/{token}',
      'GET|PUT /projects/{project}/env',
      'POST /projects/{project}/health-check',
      'GET|POST /projects/{project}/deployments',
      'POST /projects/{project}/deployments/{deployment}/rollback',
      'GET /deployments/{deployment}',
      'GET /deployments/{deployment}/stream',
      'POST /deploy/{token}',
    ],
  })
})

route.get('/openapi.json', (request: any) => {
  const host = normalizeBaseHost(request)
  return conditionalJsonResponse(request, {
    openapi: '3.1.0',
    info: { title: 'InfraHQ - Laravel Envoyer Zero-Downtime API', version: '1.0.0' },
    servers: [{ url: `${host}/api/envoyer` }],
    paths: {
      '/projects': { get: { summary: 'List Envoyer zero-downtime projects' }, post: { summary: 'Create Envoyer project' } },
      '/projects/{project}': { get: { summary: 'Get project with servers, hooks, linked folders, heartbeats & health regions' } },
      '/projects/{project}/servers': { post: { summary: 'Attach BYOC server to zero-downtime release fleet' } },
      '/projects/{project}/linked-folders': { post: { summary: 'Link shared folder/file across atomic releases' } },
      '/projects/{project}/hooks': { post: { summary: 'Add before/after stage deployment hook' } },
      '/projects/{project}/heartbeats': { get: { summary: 'Evaluate cron heartbeat statuses' }, post: { summary: 'Create cron heartbeat monitor' } },
      '/heartbeats/{token}': { get: { summary: 'Ping dead-man switch cron heartbeat (unauthenticated)' }, post: { summary: 'Ping cron heartbeat' } },
      '/projects/{project}/env': { get: { summary: 'Read decrypted project .env' }, put: { summary: 'Encrypt and save the .env' } },
      '/projects/{project}/health-check': { post: { summary: 'Request the health check address now' } },
      '/projects/{project}/deployments': { get: { summary: 'List zero-downtime releases' }, post: { summary: 'Record a release and the steps it takes (simulated)' } },
      '/projects/{project}/deployments/{deployment}/rollback': { post: { summary: 'Record a rollback to an earlier release (simulated)' } },
      '/deployments/{deployment}/stream': { get: { summary: 'Live SSE step output stream' } },
      '/deploy/{token}': { post: { summary: 'Trigger push-to-deploy via secret webhook token' } },
    },
  })
})

// --- Projects ---

/**
 * A project as its reader may see it. The deploy and ping addresses are
 * secrets that act on their own, so only those who may deploy are given them.
 */
function presentProject(project: EnvoyerProjectRecord, role: string, host: string) {
  const { encryptedEnv, deployToken, heartbeats, ...rest } = project
  const mayDeploy = roleCan(role, 'deployments.create')
  return {
    ...rest,
    hasEnv: Boolean(encryptedEnv),
    ...(mayDeploy ? { deployToken, deployWebhookUrl: `${host}/api/envoyer/deploy/${deployToken}` } : {}),
    heartbeats: heartbeats.map(h => presentHeartbeat(h, mayDeploy, host)),
  }
}

function presentHeartbeat({ token, ...heartbeat }: EnvoyerHeartbeat, mayDeploy: boolean, host: string) {
  return mayDeploy ? { ...heartbeat, token, pingUrl: `${host}/api/envoyer/heartbeats/${token}` } : heartbeat
}

route.get('/projects', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const host = normalizeBaseHost(request)
  return compatJson({ projects: listEnvoyerProjects(g.ctx.teamId).map(p => presentProject(p, g.ctx.role, host)) })
})

route.post('/projects', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  if (!body.name)
    return compatValidationError('name', 'Project name is required.')
  const created = createEnvoyerProject({
    name: String(body.name),
    repository: String(body.repository || ''),
    branch: body.branch ? String(body.branch) : 'main',
    framework: body.framework as any,
    healthCheckUrl: body.healthCheckUrl ? String(body.healthCheckUrl) : undefined,
    retainReleases: body.retainReleases ? Number(body.retainReleases) : 5,
    deploymentStrategy: body.deploymentStrategy === 'rolling' ? 'rolling' : 'parallel',
  }, g.ctx)
  return compatJson({ project: presentProject(created, g.ctx.role, normalizeBaseHost(request)) }, 201)
})

route.get('/projects/{project}', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const proj = getEnvoyerProject(readCompatParam(request, 'project'), g.ctx.teamId)
  if (!proj)
    return compatJson({ message: 'Envoyer project not found' }, 404)
  const host = normalizeBaseHost(request)
  const sampleScript = proj.servers[0]
    ? buildEnvoyerReleasePlanScript(proj, proj.servers[0], proj.currentReleaseId || 'latest', 'HEAD')
    : ''
  return compatJson({
    project: {
      ...presentProject(proj, g.ctx.role, host),
      sampleReleaseScript: sampleScript,
    },
    deployments: listEnvoyerDeployments(proj.id, g.ctx.teamId).slice(0, 20),
  })
})

// --- Servers ---
route.post('/projects/{project}/servers', (request: any) => {
  const g = guardCompat(request, 'servers.provision')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  if (!body.name || !body.host)
    return compatValidationError('host', 'Server name and host IP/hostname are required.')
  const srv = addEnvoyerServer(readCompatParam(request, 'project'), body as any, g.ctx)
  return srv ? compatJson({ server: srv }, 201) : compatJson({ message: 'Project not found' }, 404)
})

route.delete('/projects/{project}/servers/{server}', (request: any) => {
  const g = guardCompat(request, 'servers.provision')
  if (g.denied)
    return g.denied
  return removeEnvoyerServer(readCompatParam(request, 'project'), readCompatParam(request, 'server'), g.ctx.teamId)
    ? compatJson({ deleted: true })
    : compatJson({ message: 'Server or project not found' }, 404)
})

// --- Linked Folders & Files ---
route.post('/projects/{project}/linked-folders', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  if (!body.from || !body.to)
    return compatValidationError('from', 'Both from and to paths are required.')
  const rec = addEnvoyerLinkedFolder(readCompatParam(request, 'project'), body as any, g.ctx.teamId)
  return rec ? compatJson({ link: rec }, 201) : compatJson({ message: 'Project not found' }, 404)
})

route.delete('/projects/{project}/linked-folders/{link}', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  return removeEnvoyerLinkedFolder(readCompatParam(request, 'project'), readCompatParam(request, 'link'), g.ctx.teamId)
    ? compatJson({ deleted: true })
    : compatJson({ message: 'Linked folder not found' }, 404)
})

// --- Custom Deployment Hooks (before / after clone, install, activate, purge) ---
route.post('/projects/{project}/hooks', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  if (!body.script || !body.stage || !body.timing)
    return compatValidationError('script', 'Hook stage, timing (before|after), and script are required.')
  if (!['clone', 'install', 'activate', 'purge'].includes(body.stage))
    return compatValidationError('stage', 'The stage must be clone, install, activate or purge.')
  if (!['before', 'after'].includes(body.timing))
    return compatValidationError('timing', 'The timing must be before or after.')
  const hook = addEnvoyerDeploymentHook(readCompatParam(request, 'project'), {
    name: String(body.name || `${body.timing} ${body.stage}`),
    stage: body.stage,
    timing: body.timing,
    script: String(body.script),
    runAs: body.runAs ? String(body.runAs) : 'infrahq',
    serverIds: Array.isArray(body.serverIds) ? body.serverIds.map(String) : [],
    continueOnError: Boolean(body.continueOnError),
  }, g.ctx)
  return hook ? compatJson({ hook }, 201) : compatJson({ message: 'Project not found' }, 404)
})

route.delete('/projects/{project}/hooks/{hook}', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  return deleteEnvoyerDeploymentHook(readCompatParam(request, 'project'), readCompatParam(request, 'hook'), g.ctx.teamId)
    ? compatJson({ deleted: true })
    : compatJson({ message: 'Hook not found' }, 404)
})

// --- Cron Heartbeats (Dead-Man's-Switch Monitors) ---
route.get('/projects/{project}/heartbeats', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const host = normalizeBaseHost(request)
  const list = evaluateEnvoyerHeartbeats(readCompatParam(request, 'project'), g.ctx.teamId)
  return compatJson({ heartbeats: list.map(h => presentHeartbeat(h, roleCan(g.ctx.role, 'deployments.create'), host)) })
})

route.post('/projects/{project}/heartbeats', (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const hb = createEnvoyerHeartbeat(readCompatParam(request, 'project'), {
    name: String(body.name || 'Scheduled Job'),
    intervalMinutes: (Number(body.intervalMinutes || 60) as any),
    graceMinutes: Number(body.graceMinutes || 5),
  }, g.ctx)
  if (!hb)
    return compatJson({ message: 'Project not found' }, 404)
  const host = normalizeBaseHost(request)
  return compatJson({ heartbeat: { ...hb, pingUrl: `${host}/api/envoyer/heartbeats/${hb.token}` } }, 201)
})

// Unauthenticated heartbeat ping endpoint (the secret token in the URL is the credential)
function handleHeartbeatPing(request: any) {
  const res = pingEnvoyerHeartbeat(readCompatParam(request, 'token'))
  return res.ok
    ? compatJson({ ok: true, heartbeatId: res.heartbeat.id, status: res.heartbeat.status, totalPings: res.heartbeat.totalPings })
    : compatJson({ message: 'Heartbeat not found' }, 404)
}
route.get('/heartbeats/{token}', handleHeartbeatPing).rateLimit(120, 'minute')
route.post('/heartbeats/{token}', handleHeartbeatPing).skipCsrf().rateLimit(120, 'minute')

// --- Encrypted `.env` ---
route.get('/projects/{project}/env', (request: any) => {
  const g = guardCompat(request, 'secrets.manage')
  if (g.denied)
    return g.denied
  const content = readEnvoyerDecryptedEnv(readCompatParam(request, 'project'), g.ctx.teamId)
  if (content === null)
    return compatJson({ message: 'Project not found' }, 404)
  return new Response(content, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } })
})

route.put('/projects/{project}/env', (request: any) => {
  const g = guardCompat(request, 'secrets.manage')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const res = updateEnvoyerEncryptedEnv(
    readCompatParam(request, 'project'),
    String(body.content || ''),
    Array.isArray(body.serverIds) ? body.serverIds.map(String) : [],
    g.ctx,
  )
  return res.ok ? compatJson(res) : compatJson({ message: res.error }, 404)
})

// --- Health Checks ---
route.post('/projects/{project}/health-check', async (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const res = await runEnvoyerHealthCheck(readCompatParam(request, 'project'), g.ctx.teamId)
  return compatJson(res)
})

// --- Zero-Downtime Atomic Deployments & Instant Symlink Rollback ---
route.get('/projects/{project}/deployments', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return compatJson({ deployments: listEnvoyerDeployments(readCompatParam(request, 'project'), g.ctx.teamId) })
})

route.post('/projects/{project}/deployments', async (request: any) => {
  const g = guardCompat(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readCompatBody(request)
  const res = await triggerEnvoyerZeroDowntimeDeploy(readCompatParam(request, 'project'), {
    branch: body.branch ? String(body.branch) : undefined,
    commitSha: body.commitSha ? String(body.commitSha) : undefined,
    commitMessage: body.commitMessage ? String(body.commitMessage) : undefined,
  }, g.ctx)
  return res.ok ? compatJson({ deployment: res.deployment }, 201) : compatJson({ message: res.error }, res.status)
})

route.post('/projects/{project}/deployments/{deployment}/rollback', async (request: any) => {
  const g = guardCompat(request, 'deployments.rollback')
  if (g.denied)
    return g.denied
  const res = await rollbackEnvoyerToRelease(
    readCompatParam(request, 'project'),
    readCompatParam(request, 'deployment'),
    g.ctx,
  )
  return res.ok ? compatJson({ deployment: res.deployment }, 201) : compatJson({ message: res.error }, res.status)
})

route.get('/deployments/{deployment}', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const dep = getEnvoyerDeployment(readCompatParam(request, 'deployment'), g.ctx.teamId)
  return dep ? compatJson({ deployment: dep }) : compatJson({ message: 'Deployment not found' }, 404)
})

route.get('/deployments/{deployment}/stream', (request: any) => {
  const g = guardCompat(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const dep = getEnvoyerDeployment(readCompatParam(request, 'deployment'), g.ctx.teamId)
  if (!dep)
    return compatJson({ message: 'Deployment not found' }, 404)
  const enc = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const s of dep.steps) {
        controller.enqueue(enc.encode(`event: step\ndata: ${JSON.stringify({ id: s.id, name: s.name, stage: s.stage, server: s.serverName, status: s.status, output: s.output, durationMs: s.durationMs })}\n\n`))
      }
      controller.enqueue(enc.encode(`event: done\ndata: ${JSON.stringify({ id: dep.id, status: dep.status, activeSymlinkPath: dep.activeSymlinkPath, durationMs: dep.durationMs })}\n\n`))
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' } })
})

// Secret Push-to-Deploy Webhook Trigger
route.post('/deploy/{token}', async (request: any) => {
  const body = readCompatBody(request)
  const branch = readCompatQuery(request, 'branch') || (body.branch ? String(body.branch) : undefined)
  const res = await triggerEnvoyerDeployByWebhookToken(readCompatParam(request, 'token'), {
    branch,
    commitSha: body.commitSha ? String(body.commitSha) : undefined,
    commitMessage: body.commitMessage ? String(body.commitMessage) : 'Triggered via Envoyer Push-to-Deploy webhook',
  })
  return res.ok ? compatJson({ deployment: res.deployment }, 201) : compatJson({ message: res.error }, res.status)
}).skipCsrf().rateLimit(30, 'minute')
