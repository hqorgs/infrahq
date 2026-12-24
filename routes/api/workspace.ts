import type { SupportedCurrency } from '../../app/Billing/limits'
import type { AuthContext } from '../../app/Support/team-permissions'
import { response, route } from '@stacksjs/router'
import { INFRA_PLAN_LIST } from '../../app/Billing/limits'
import { getTeamJobsOverview } from '../../app/Jobs/JobDispatcher'
import { enforceWorkspaceQuota, getWorkspaceBillingSnapshot, handleStripeWebhookEvent, startPlanChange } from '../../app/Services/BillingService'
import { listPendingDeployApprovals, requestDeployApproval, resolveDeployApproval, rollbackDeployment } from '../../app/Services/DeploymentEngineService'
import { processInboundHqWebhook } from '../../app/Services/HqFederationClient'
import { buildServiceTopologyGraph } from '../../app/Services/InfraInventoryService'
import { enrollServerInPrivateMesh } from '../../app/Services/MeshNetworkService'
import { exchangeWorkloadToken, getOidcTrust, oidcAudience, setOidcTrust } from '../../app/Services/OidcTrustService'
import { issueSshCertificate } from '../../app/Services/SshCertificateService'
import { generateId, generateOpaqueToken, hashApiToken } from '../../app/Support/crypto'
import {
  guard,
  jsonStatus,
  readBody,
  readParam,
  readRawBody,
  stepUpNeeded,
} from '../../app/Support/http'
import {
  createTeamInvite,
  createTeamRecord,
  findCronByHeartbeatToken,
  listCronHeartbeats,
  listMeshPeers,
  listServers,
  listTeamInvites,
  listTeamMembers,
  normalizeTeamSlug,
  recordAuditLog,
  recordCronHeartbeat,
  registerPushToken,
  removeTeamMember,
  revokeTeamInvite,
  teamSlugExists,
  updateTeamMemberRole,
} from '../../app/Support/state-store'
import { canIssueTokenWith, listTeamsVisibleTo, readRequestHeader, ROLE_RANK } from '../../app/Support/team-permissions'

// --- Enterprise Teams, Billing, Approvals, OIDC, Mesh, SSH CA, Heartbeats, Topology, Jobs & HQ Regression Webhook ---

route.get('/topology', async (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: await buildServiceTopologyGraph(g.ctx.teamId) })
})

route.get('/jobs', (request: any) => {
  const g = guard(request, 'audit.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: getTeamJobsOverview(g.ctx.teamId) })
})

route.post('/servers/{id}/ssh-cert', (request: any) => {
  const g = guard(request, 'servers.ssh')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const srv = listServers(g.ctx.teamId).find(s => s.id === id)
  if (!srv)
    return response.json({ ok: false, error: 'Server not found' }, 404)
  const body = readBody(request)
  const res = issueSshCertificate({
    server: srv,
    teamId: g.ctx.teamId,
    actorEmail: g.ctx.actorEmail,
    publicKey: String(body.publicKey || ''),
    ttlHours: body.ttlHours !== undefined ? Number(body.ttlHours) : 4,
  })
  if (!res.ok)
    return jsonStatus({ ok: false, error: res.error }, res.status)
  const cert = res.certificate
  recordAuditLog({
    teamId: g.ctx.teamId,
    actor: g.ctx.actorEmail,
    role: g.ctx.role,
    action: 'ssh.cert.minted',
    targetType: 'server',
    targetId: srv.id,
    metadata: { certId: cert.certId, principal: cert.principal, validBefore: cert.validBefore },
  })
  return response.json({ ok: true, data: cert }, 201)
}).rateLimit(20, 'minute')

route.get('/mesh', (request: any) => {
  const g = guard(request, 'servers.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: listMeshPeers(g.ctx.teamId) })
})

route.post('/servers/{id}/mesh', (request: any) => {
  const g = guard(request, 'mesh.manage')
  if (g.denied)
    return g.denied
  const res = enrollServerInPrivateMesh(readParam(request, 'id'), g.ctx)
  if (!res.ok)
    return response.json(res, 404)
  return response.json(res, 201)
})

route.post('/heartbeat/{token}', (request: any) => {
  const token = readParam(request, 'token')
  const cron = findCronByHeartbeatToken(token)
  if (!cron)
    return response.json({ ok: false, error: 'Unknown cron heartbeat token' }, 404)
  const body = readBody(request)
  const exitCode = Number(body.exitCode ?? 0)
  const hb = {
    id: generateId('hb'),
    teamId: cron.teamId,
    cronId: cron.id,
    status: (exitCode === 0 ? 'ok' : 'failed') as 'ok' | 'failed',
    durationMs: Math.max(0, Number(body.durationMs ?? 0)),
    exitCode,
    receivedAt: new Date().toISOString(),
  }
  recordCronHeartbeat(hb)
  return response.json({ ok: true, data: hb })
}).skipCsrf().rateLimit(120, 'minute')

route.get('/heartbeats', (request: any) => {
  const g = guard(request, 'servers.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: listCronHeartbeats(g.ctx.teamId, request?.get?.('cronId') || undefined, 40) })
})

route.get('/teams', (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, activeTeamId: g.ctx.teamId, data: listTeamsVisibleTo(g.ctx) })
})

route.post('/teams', (request: any) => {
  const g = guard(request, 'teams.manage')
  if (g.denied)
    return g.denied
  // The workspace belongs to whoever creates it, and a token is nobody.
  if (g.ctx.authMethod === 'api-token' || g.ctx.authMethod === 'oidc')
    return response.json({ ok: false, error: 'Sign in to create a workspace.' }, 403)
  const body = readBody(request)
  if (!body.name)
    return response.json({ ok: false, error: 'Team name is required' }, 400)
  if (body.slug && teamSlugExists(normalizeTeamSlug(String(body.slug))))
    return response.json({ ok: false, error: 'A team with that slug already exists' }, 409)
  const team = createTeamRecord({
    name: String(body.name),
    slug: body.slug ? String(body.slug) : undefined,
    createdBy: g.ctx.userId,
    ownerEmail: g.ctx.actorEmail,
  })
  return response.json({ ok: true, data: team }, 201)
})

route.get('/team/members', (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return response.json({
    ok: true,
    teamId: g.ctx.teamId,
    members: listTeamMembers(g.ctx.teamId),
    invites: listTeamInvites(g.ctx.teamId),
  })
})

route.post('/team/invites', (request: any) => {
  const g = guard(request, 'members.manage')
  if (g.denied)
    return g.denied
  const quota = enforceWorkspaceQuota(g.ctx.teamId, 'seats')
  if (!quota.allowed)
    return response.json({ ok: false, error: quota.error, upgradeUrl: quota.upgradeUrl }, 402)
  const body = readBody(request)
  const email = String(body.email || '').trim().toLowerCase()
  if (!email || !email.includes('@'))
    return response.json({ ok: false, error: 'Valid email address is required' }, 400)
  const roleCheck = canIssueTokenWith(g.ctx, String(body.role || 'operator'), ['*'])
  if (!roleCheck.ok)
    return response.json({ ok: false, error: roleCheck.error }, 403)
  const rawToken = generateOpaqueToken('ihq_inv')
  const invite = createTeamInvite({
    teamId: g.ctx.teamId,
    email,
    role: roleCheck.role,
    tokenHash: hashApiToken(rawToken),
    invitedBy: g.ctx.actorEmail,
    expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
  })
  recordAuditLog({
    teamId: g.ctx.teamId,
    actor: g.ctx.actorEmail,
    role: g.ctx.role,
    action: 'team.invite.created',
    targetType: 'team_invite',
    targetId: invite.id,
    metadata: { email, role: roleCheck.role },
  })
  return response.json({ ok: true, data: invite, acceptUrl: `/auth/register?invite=${encodeURIComponent(rawToken)}` }, 201)
})

/** Nobody changes or removes a member who ranks above them. */
function outranks(ctx: AuthContext, memberId: string): Response | null {
  const member = listTeamMembers(ctx.teamId).find(m => m.id === memberId)
  if (!member)
    return jsonStatus({ ok: false, error: 'Team member not found' }, 404)
  if (ROLE_RANK[member.role] > ROLE_RANK[ctx.role])
    return jsonStatus({ ok: false, error: `Only an ${member.role} can change another ${member.role}.` }, 403)
  return null
}

route.patch('/team/members/{id}', (request: any) => {
  const g = guard(request, 'members.manage')
  if (g.denied)
    return g.denied
  if (g.ctx.stepUpRequired)
    return stepUpNeeded()
  const memberId = readParam(request, 'id')
  const refused = outranks(g.ctx, memberId)
  if (refused)
    return refused
  const roleCheck = canIssueTokenWith(g.ctx, String(readBody(request).role || 'viewer'), ['*'])
  if (!roleCheck.ok)
    return response.json({ ok: false, error: roleCheck.error }, 403)
  const res = updateTeamMemberRole(memberId, g.ctx.teamId, roleCheck.role)
  if (!res.ok)
    return response.json(res, 400)
  recordAuditLog({ teamId: g.ctx.teamId, actor: g.ctx.actorEmail, role: g.ctx.role, action: 'team.member.role_changed', targetType: 'team_member', targetId: memberId, metadata: { role: roleCheck.role } })
  return response.json({ ok: true })
})

route.delete('/team/members/{id}', (request: any) => {
  const g = guard(request, 'members.manage')
  if (g.denied)
    return g.denied
  if (g.ctx.stepUpRequired)
    return stepUpNeeded()
  const memberId = readParam(request, 'id')
  const refused = outranks(g.ctx, memberId)
  if (refused)
    return refused
  const res = removeTeamMember(memberId, g.ctx.teamId)
  if (!res.ok)
    return response.json(res, 400)
  recordAuditLog({ teamId: g.ctx.teamId, actor: g.ctx.actorEmail, role: g.ctx.role, action: 'team.member.removed', targetType: 'team_member', targetId: memberId, metadata: {} })
  return response.json({ ok: true })
})

route.delete('/team/invites/{id}', (request: any) => {
  const g = guard(request, 'members.manage')
  if (g.denied)
    return g.denied
  if (!revokeTeamInvite(readParam(request, 'id'), g.ctx.teamId))
    return response.json({ ok: false, error: 'Invite not found' }, 404)
  return response.json({ ok: true })
})

route.get('/billing', (request: any) => {
  const g = guard(request, 'spend.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: getWorkspaceBillingSnapshot(g.ctx.teamId), plans: INFRA_PLAN_LIST })
})

route.post('/billing/checkout', async (request: any) => {
  const g = guard(request, 'billing.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const plan = String(body.plan || 'starter')
  const currency = (['EUR', 'GBP'].includes(body.currency) ? body.currency : 'USD') as SupportedCurrency
  const res = await startPlanChange(plan, currency, g.ctx)
  return jsonStatus(res, res.ok ? 201 : res.status)
}).rateLimit(10, 'minute')

route.post('/webhooks/stripe', async (request: any) => {
  const raw = await readRawBody(request)
  const sig = readRequestHeader(request, 'stripe-signature')
  const res = handleStripeWebhookEvent(raw, sig)
  return jsonStatus(res, res.status)
}).skipCsrf().rateLimit(120, 'minute')

route.get('/approvals', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: listPendingDeployApprovals(g.ctx.teamId) })
})

route.post('/approvals', (request: any) => {
  const g = guard(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.projectId || !body.environmentId)
    return response.json({ ok: false, error: 'projectId and environmentId are required' }, 400)
  const apr = requestDeployApproval({
    projectId: String(body.projectId),
    environmentId: String(body.environmentId),
    branch: String(body.branch || 'main'),
    commitSha: body.commitSha ? String(body.commitSha) : undefined,
    commitMessage: body.commitMessage ? String(body.commitMessage) : undefined,
  }, g.ctx)
  if (!apr.ok)
    return jsonStatus(apr, apr.status)
  return response.json({ ok: true, data: apr.approval }, 201)
})

route.post('/approvals/{id}/decide', (request: any) => {
  const g = guard(request, 'deployments.approve')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const decision = body.decision === 'rejected' ? 'rejected' : 'approved'
  const res = resolveDeployApproval(readParam(request, 'id'), decision, g.ctx)
  if (!res.ok)
    return jsonStatus(res, res.status)
  return response.json(res)
})

route.post('/auth/oidc/exchange', async (request: any) => {
  const body = readBody(request)
  const res = await exchangeWorkloadToken(String(body.token || ''), body.project ? String(body.project) : undefined)
  return jsonStatus(res, res.ok ? 201 : res.status)
}).skipCsrf().rateLimit(30, 'minute')

route.get('/projects/{id}/ci-trust', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const trust = getOidcTrust(readParam(request, 'id'), g.ctx.teamId)
  return trust ? response.json({ ok: true, data: trust, audience: oidcAudience() }) : response.json({ ok: false, error: 'Project not found' }, 404)
})

route.put('/projects/{id}/ci-trust', (request: any) => {
  // It lets whoever can push to those branches deploy, much like handing out a token.
  const g = guard(request, 'accounts.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const res = setOidcTrust(readParam(request, 'id'), { enabled: body.enabled === true, branches: Array.isArray(body.branches) ? body.branches.map(String) : undefined }, g.ctx)
  return jsonStatus(res, res.ok ? 200 : res.status)
})

route.post('/devices/push-token', (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const token = String(body.token || '').trim()
  if (token.length < 16)
    return response.json({ ok: false, error: 'Valid APNs/FCM device push token is required' }, 400)
  const platform = (body.platform === 'android' || body.platform === 'macos' ? body.platform : 'ios') as 'ios' | 'android' | 'macos'
  const rec = registerPushToken({ teamId: g.ctx.teamId, userId: g.ctx.userId, platform, token })
  return response.json({ ok: true, data: rec }, 201)
})

route.post('/webhooks/hq', async (request: any) => {
  const raw = await readRawBody(request)
  const sig = readRequestHeader(request, 'x-infrahq-signature') || readRequestHeader(request, 'x-hq-signature')
  const secret = process.env.INFRAHQ_HQ_WEBHOOK_SECRET || process.env.APP_KEY || ''
  const res = processInboundHqWebhook({
    rawBody: raw,
    signatureHeader: sig,
    secret,
    onRegressionRollback: (deploymentId, reason, teamId) => {
      const rb = rollbackDeployment(deploymentId, {
        authenticated: true,
        userId: 'hq:bughq',
        actorEmail: 'bughq-regression-bot@hqorgs.com',
        teamId,
        role: 'operator',
        authMethod: 'api-token',
        scopes: ['*'],
      }, reason)
      return rb.ok ? { ok: true, rollbackDeploymentId: rb.rollback.id } : { ok: false, error: rb.error }
    },
  })
  return jsonStatus(res, res.status)
}).skipCsrf().rateLimit(60, 'minute')
