import type { ProviderType } from '../../app/Support/state-store'
import { response, route } from '@stacksjs/router'
import { enforceWorkspaceQuota } from '../../app/Services/BillingService'
import {
  bulkImportDotEnvSecrets,
  captureFormSubmission,
  compileEdgeRulesForTarget,
  createDeployFreeze,
  createEdgeRule,
  createOrUpdatePrPreview,
  createProject,
  diffProjectSecretsParity,
  endDeployFreeze,
  exportProjectDotEnv,
  getDeploymentHubSnapshot,
  getSecretHistory,
  removeProjectSecret,
  rollbackDeployment,
  rollbackSecretVersion,
  setProjectSecret,
  teardownPrPreview,
  testEdgeRuleMatch,
  triggerDeployment,
  updateEnvironmentRuntime,
} from '../../app/Services/DeploymentEngineService'
import { receiveGitWebhook } from '../../app/Services/GitWebhookService'
import { getPreviewAllowedIps, setPreviewAllowedIps } from '../../app/Services/PreviewAuthService'
import { diagnoseDeploymentById } from '../../app/Services/ServerlessAndAiService'
import { guard, jsonStatus, readBody, readParam, readRawBody } from '../../app/Support/http'
import { getRealtimeChannelHistory, subscribeRealtimeChannel } from '../../app/Support/realtime-bus'
import {
  findProjectByDeployHook,
  getDeployment,
  getEnvironment,
  listDeployments,
  listEdgeRules,
  listEnvSecrets,
  listFormSubmissions,
  listProjects,
  updateProjectAddons,
} from '../../app/Support/state-store'
import { readRequestHeader, roleCan } from '../../app/Support/team-permissions'

// --- Vercel/Netlify Git Projects, Previews, Deployments, SSE Logs, Secrets, Edge & Freezes ---

route.get('/deployments-hub', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  return response.json({ data: getDeploymentHubSnapshot(g.ctx.teamId) })
})

route.get('/projects', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  return response.json({ data: listProjects(g.ctx.teamId) })
})

route.post('/projects', (request: any) => {
  const g = guard(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const quota = enforceWorkspaceQuota(g.ctx.teamId, 'projects')
  if (!quota.allowed)
    return response.json({ ok: false, error: quota.error, upgradeUrl: quota.upgradeUrl }, 402)
  const body = readBody(request)
  if (!body.name || !body.repoUrl)
    return response.json({ ok: false, error: 'Project name and repoUrl are required' }, 400)
  const created = createProject({
    name: String(body.name),
    slug: body.slug ? String(body.slug) : undefined,
    repoUrl: String(body.repoUrl),
    gitProvider: body.gitProvider || 'github',
    defaultBranch: body.defaultBranch ? String(body.defaultBranch) : undefined,
    framework: body.framework || 'stacks',
    deployTarget: body.deployTarget || 'vps',
    provider: (body.provider || 'hetzner') as ProviderType,
    region: body.region ? String(body.region) : undefined,
    customDomain: body.customDomain ? String(body.customDomain) : undefined,
    hqAddons: Array.isArray(body.hqAddons) ? body.hqAddons.map(String) : undefined,
  }, g.ctx)
  return response.json({ ok: true, data: created }, 201)
}).rateLimit(20, 'minute')

route.patch('/projects/{id}/addons', (request: any) => {
  const g = guard(request, 'integrations.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  const addons = Array.isArray(body.addons) ? body.addons.map(String) : []
  if (!updateProjectAddons(id, addons, g.ctx.teamId))
    return response.json({ ok: false, error: 'Project not found' }, 404)
  return response.json({ ok: true, id, addons })
})

route.get('/deployments', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const projectId = request?.get?.('projectId') ?? undefined
  return response.json({ data: listDeployments(g.ctx.teamId, projectId, 50) })
})

route.post('/deployments', (request: any) => {
  const g = guard(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.projectId)
    return response.json({ ok: false, error: 'projectId is required' }, 400)
  const res = triggerDeployment({
    projectId: String(body.projectId),
    environmentId: body.environmentId ? String(body.environmentId) : undefined,
    branch: body.branch ? String(body.branch) : undefined,
    commitSha: body.commitSha ? String(body.commitSha) : undefined,
    commitMessage: body.commitMessage ? String(body.commitMessage) : undefined,
    canaryPct: body.canaryPct !== undefined ? Number(body.canaryPct) : undefined,
    breakGlassReason: body.breakGlassReason ? String(body.breakGlassReason) : undefined,
  }, g.ctx)
  if (!res.ok)
    return jsonStatus({ ok: false, error: res.error, freeze: res.freeze, approval: res.approval }, res.status)
  return response.json(res, 201)
})

route.post('/deployments/{id}/rollback', (request: any) => {
  const g = guard(request, 'deployments.rollback')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  const res = rollbackDeployment(id, g.ctx, body.reason ? String(body.reason) : undefined)
  if (!res.ok)
    return jsonStatus({ ok: false, error: res.error }, res.status)
  return response.json(res)
})

route.get('/deployments/{id}', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const deployment = getDeployment(readParam(request, 'id'), g.ctx.teamId)
  return deployment ? response.json({ data: deployment }) : response.json({ ok: false, error: 'Deployment not found' }, 404)
})

route.get('/deployments/{id}/diagnose', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const diag = diagnoseDeploymentById(id, g.ctx.teamId)
  if (!diag)
    return response.json({ ok: false, error: 'Deployment not found' }, 404)
  return response.json({ ok: true, data: diag })
})

route.get('/deployments/{id}/logs/stream', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const dep = getDeployment(id, g.ctx.teamId)
  if (!dep)
    return response.json({ ok: false, error: 'Deployment not found' }, 404)

  const lastEventId = readRequestHeader(request, 'last-event-id') || undefined
  const encoder = new TextEncoder()
  const channel = `deploy:${dep.id}:logs`
  const terminal = dep.status === 'live' || dep.status === 'failed' || dep.status === 'rolled_back' || dep.status === 'cancelled'

  const stream = new ReadableStream({
    start(controller) {
      const history = getRealtimeChannelHistory(channel, lastEventId)
      if (history.length > 0) {
        for (const msg of history) {
          controller.enqueue(encoder.encode(`id: ${msg.id}\nevent: ${msg.event}\ndata: ${JSON.stringify(msg.data)}\n\n`))
        }
      }
      else {
        dep.buildLogs.forEach((line, i) => {
          controller.enqueue(encoder.encode(`id: ${i + 1}\nevent: log\ndata: ${JSON.stringify({ line, status: dep.status })}\n\n`))
        })
      }

      if (terminal) {
        controller.enqueue(encoder.encode(`event: done\ndata: ${JSON.stringify({ id: dep.id, status: dep.status, durationMs: dep.durationMs })}\n\n`))
        controller.close()
        return
      }

      const unsubscribe = subscribeRealtimeChannel(channel, (msg) => {
        try {
          controller.enqueue(encoder.encode(`id: ${msg.id}\nevent: ${msg.event}\ndata: ${JSON.stringify(msg.data)}\n\n`))
          if (msg.event === 'done') {
            unsubscribe()
            controller.close()
          }
        }
        catch {
          unsubscribe()
        }
      })
    },
  })

  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
    },
  })
})

route.post('/previews', (request: any) => {
  const g = guard(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.projectId || !body.prNumber)
    return response.json({ ok: false, error: 'projectId and prNumber are required' }, 400)
  const res = createOrUpdatePrPreview({
    projectId: String(body.projectId),
    prNumber: Number(body.prNumber),
    branch: String(body.branch || `pr-${body.prNumber}`),
    commitSha: String(body.commitSha || 'prhead01'),
    commitMessage: body.commitMessage ? String(body.commitMessage) : undefined,
    forkDatabaseId: body.forkDatabaseId ? String(body.forkDatabaseId) : undefined,
  }, g.ctx)
  if (!res.ok)
    return jsonStatus({ ok: false, error: res.error }, res.status)
  return response.json(res, 201)
})

route.delete('/previews/{projectId}/{prNumber}', (request: any) => {
  const g = guard(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const projectId = readParam(request, 'projectId')
  const prNumber = Number(readParam(request, 'prNumber'))
  const res = teardownPrPreview(projectId, prNumber, g.ctx)
  if (!res.ok)
    return response.json(res, 404)
  return response.json(res)
})

// Signed by the provider, so no session or token is asked for.
route.post('/webhooks/git', async (request: any) => {
  const bitbucket = readRequestHeader(request, 'x-event-key')
  const result = receiveGitWebhook({
    provider: bitbucket ? 'bitbucket' : 'github',
    rawBody: await readRawBody(request),
    proof: readRequestHeader(request, bitbucket ? 'x-hub-signature' : 'x-hub-signature-256'),
    secret: (bitbucket && process.env.BITBUCKET_WEBHOOK_SECRET) || process.env.GITHUB_WEBHOOK_SECRET || '',
    event: bitbucket || readRequestHeader(request, 'x-github-event'),
  })
  return jsonStatus(result, result.status)
}).skipCsrf().rateLimit(120, 'minute')

route.post('/hooks/deploy/{token}', (request: any) => {
  const token = readParam(request, 'token')
  const project = findProjectByDeployHook(token)
  if (!project)
    return response.json({ ok: false, error: 'Invalid deploy hook token' }, 404)
  const res = triggerDeployment({
    projectId: project.id,
    commitMessage: 'Triggered via InfraHQ Deploy Hook',
    trigger: 'hook',
  }, {
    authenticated: true,
    userId: `hook:${project.id}`,
    actorEmail: 'deploy-hook@infrahq.org',
    teamId: project.teamId,
    role: 'operator',
    authMethod: 'api-token',
    scopes: ['*'],
  })
  if (!res.ok)
    return jsonStatus({ ok: false, error: res.error }, res.status)
  return response.json(res, 201)
}).skipCsrf().rateLimit(30, 'minute')

route.patch('/environments/{id}', (request: any) => {
  const g = guard(request, 'deployments.promote')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  const invalid = Object.entries(ENVIRONMENT_CHOICES).find(([field, choices]) => body[field] !== undefined && !choices.includes(body[field]))
  if (invalid)
    return jsonStatus({ ok: false, error: `${invalid[0]} must be one of ${invalid[1].join(', ')}` }, 422)
  // Whoever deploys must not be able to lift the approval they are waiting for.
  if (body.requireApproval !== undefined && !roleCan(g.ctx.role, 'deployments.approve'))
    return jsonStatus({ ok: false, error: 'Only someone who may approve deployments can change whether they need approval.' }, 403)
  if (!getEnvironment(id, g.ctx.teamId))
    return response.json({ ok: false, error: 'Environment not found' }, 404)
  if (body.allowedIps !== undefined) {
    const allowed = setPreviewAllowedIps(id, g.ctx.teamId, Array.isArray(body.allowedIps) ? body.allowedIps.map(String) : [])
    if (!allowed.ok)
      return jsonStatus(allowed, 422)
  }
  const res = updateEnvironmentRuntime(id, {
    status: body.status,
    scaleMin: body.scaleMin !== undefined ? Number(body.scaleMin) : undefined,
    scaleMax: body.scaleMax !== undefined ? Number(body.scaleMax) : undefined,
    hibernationIdleMinutes: body.hibernationIdleMinutes !== undefined ? Number(body.hibernationIdleMinutes) : undefined,
    protectionMode: body.protectionMode,
    requireApproval: body.requireApproval !== undefined ? Boolean(body.requireApproval) : undefined,
    customDomain: body.customDomain,
  }, g.ctx)
  if (!res.ok)
    return response.json(res, 404)
  return response.json({ ...res, allowedIps: getPreviewAllowedIps(id, g.ctx.teamId) })
})

const ENVIRONMENT_CHOICES: Record<string, string[]> = {
  status: ['active', 'hibernating', 'maintenance', 'stopped'],
  protectionMode: ['none', 'password', 'team-sso', 'ip-allowlist'],
}

route.get('/projects/{id}/secrets', (request: any) => {
  const g = guard(request, 'secrets.view')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const secrets = listEnvSecrets(id, g.ctx.teamId).map(s => ({
    id: s.id,
    teamId: s.teamId,
    projectId: s.projectId,
    scope: s.scope,
    key: s.key,
    maskedValue: s.maskedValue,
    version: s.version,
    updatedBy: s.updatedBy,
    updatedAt: s.updatedAt,
  }))
  return response.json({ data: secrets, parity: diffProjectSecretsParity(id, g.ctx.teamId) })
})

route.post('/projects/{id}/secrets', (request: any) => {
  const g = guard(request, 'secrets.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  const res = setProjectSecret(id, body.scope || 'production', String(body.key || ''), String(body.value || ''), g.ctx)
  if (!res.ok)
    return response.json(res, 400)
  return response.json(res, 201)
})

route.delete('/projects/{id}/secrets/{scope}/{key}', (request: any) => {
  const g = guard(request, 'secrets.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const scope = readParam(request, 'scope') as 'production' | 'staging' | 'preview' | 'shared'
  const key = readParam(request, 'key')
  if (!removeProjectSecret(id, scope, key, g.ctx))
    return response.json({ ok: false, error: 'Secret not found' }, 404)
  return response.json({ ok: true })
})

route.get('/projects/{id}/secrets/env', (request: any) => {
  const g = guard(request, 'secrets.export')
  if (g.denied)
    return g.denied
  if (readRequestHeader(request, 'x-infrahq-confirm-export') !== '1' && request?.get?.('confirm') !== '1') {
    return response.json({ ok: false, error: 'Plaintext .env export requires explicit confirmation header X-InfraHQ-Confirm-Export: 1' }, 400)
  }
  const id = readParam(request, 'id')
  const scope = (request?.get?.('scope') || 'production') as 'production' | 'staging' | 'preview'
  return new Response(exportProjectDotEnv(id, scope, g.ctx), {
    status: 200,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
}).rateLimit(10, 'minute')

route.post('/projects/{id}/secrets/import', (request: any) => {
  const g = guard(request, 'secrets.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  const scope = (body.scope || 'production') as 'production' | 'staging' | 'preview' | 'shared'
  const res = bulkImportDotEnvSecrets(id, scope, String(body.dotenv || ''), g.ctx)
  return response.json({ ok: true, data: res }, 201)
})

route.get('/projects/{id}/secrets/{scope}/{key}/versions', (request: any) => {
  const g = guard(request, 'secrets.view')
  if (g.denied)
    return g.denied
  return response.json({ data: getSecretHistory(readParam(request, 'id'), readParam(request, 'scope'), readParam(request, 'key'), g.ctx.teamId) })
})

route.post('/projects/{id}/secrets/{scope}/{key}/rollback', (request: any) => {
  const g = guard(request, 'secrets.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const version = Number(body.version || 0)
  if (!Number.isInteger(version) || version < 1)
    return response.json({ ok: false, error: 'Valid target version integer is required' }, 400)
  const ok = rollbackSecretVersion(
    readParam(request, 'id'),
    readParam(request, 'scope') as 'production' | 'staging' | 'preview' | 'shared',
    readParam(request, 'key'),
    version,
    g.ctx,
  )
  if (!ok)
    return response.json({ ok: false, error: 'Secret version not found' }, 404)
  return response.json({ ok: true })
})

route.get('/projects/{id}/edge-rules', (request: any) => {
  const g = guard(request, 'domains.view')
  if (g.denied)
    return g.denied
  return response.json({ data: listEdgeRules(readParam(request, 'id'), g.ctx.teamId) })
})

route.post('/projects/{id}/edge-rules', (request: any) => {
  const g = guard(request, 'waf.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const rule = createEdgeRule(readParam(request, 'id'), {
    kind: body.kind || 'redirect',
    sourcePattern: String(body.sourcePattern || '/old'),
    target: String(body.target || '/new'),
    statusCode: body.statusCode !== undefined ? Number(body.statusCode) : undefined,
    config: body.config,
  }, g.ctx)
  return response.json({ ok: true, data: rule }, 201)
})

route.get('/projects/{id}/edge-rules/compile', (request: any) => {
  const g = guard(request, 'domains.view')
  if (g.denied)
    return g.denied
  const target = (request?.get?.('target') || 'rpx') as 'rpx' | 'cloudflare' | 'cloudfront'
  return response.json({ ok: true, data: compileEdgeRulesForTarget(readParam(request, 'id'), g.ctx.teamId, target) })
})

route.post('/projects/{id}/edge-rules/test', (request: any) => {
  const g = guard(request, 'domains.view')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  return response.json({ ok: true, data: testEdgeRuleMatch(readParam(request, 'id'), g.ctx.teamId, String(body.path || '/')) })
})

route.post('/projects/{id}/forms/{formName}', (request: any) => {
  const id = readParam(request, 'id')
  const formName = readParam(request, 'formName')
  const res = captureFormSubmission(id, formName, readBody(request))
  return jsonStatus(res, res.status)
}).skipCsrf().rateLimit(30, 'minute')

route.get('/projects/{id}/forms', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  return response.json({ data: listFormSubmissions(readParam(request, 'id'), g.ctx.teamId) })
})

route.get('/freezes', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  return response.json({ data: getDeploymentHubSnapshot(g.ctx.teamId).freezes })
})

route.post('/freezes', (request: any) => {
  const g = guard(request, 'deployments.freeze')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const endsAt = String(body.endsAt || new Date(Date.now() + 24 * 3_600_000).toISOString())
  const freeze = createDeployFreeze({
    projectId: body.projectId ? String(body.projectId) : undefined,
    reason: String(body.reason || 'Scheduled production deploy freeze'),
    startsAt: body.startsAt ? String(body.startsAt) : undefined,
    endsAt,
    allowOwnerOverride: body.allowOwnerOverride !== false,
  }, g.ctx)
  return response.json({ ok: true, data: freeze }, 201)
})

route.delete('/freezes/{id}', (request: any) => {
  const g = guard(request, 'deployments.freeze')
  if (g.denied)
    return g.denied
  if (!endDeployFreeze(readParam(request, 'id'), g.ctx))
    return response.json({ ok: false, error: 'Deploy freeze not found' }, 404)
  return response.json({ ok: true })
})
