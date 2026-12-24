/**
 * InfraHQ Round 3 Platform, Auth, SRE, FinOps, Edge KV/Flags, GPU, Sovereign EU,
 * Supply-Chain Security, Self-Observability Metrics, and SVG Badge Routes.
 * Mounted at `/api` via `app/Routes.ts`.
 */
import { response, route } from '@stacksjs/router'
import { retryInfraJob } from '../app/Jobs/JobDispatcher'
import {
  buildVpnClientMeshProfile,
  createAutoHealingRunbook,
  createEphemeralDemoSandbox,
  evaluatePolicyRunbooks,
  generateIncidentPostmortem,
  generateLeastPrivilegeIamTemplate,
  importTerraformStateJson,
  listTeamGpuFleet,
  planMultiCloudFailover,
  planRollingBroadcast,
  provisionGpuInferenceNode,
} from '../app/Services/AdvancedOpsService'
import { diagnoseDeploymentWithAi, queryOpsCopilot } from '../app/Services/AiCopilotService'
import { beginTotpEnrollment, confirmTotpEnrollment, disableTotp } from '../app/Services/AccountSecurityService'
import {
  acceptInvite,
  authenticateUser,
  decideJitElevation,
  listTeamJitGrants,
  logoutSessionCookie,
  registerUserAccount,
  requestJitElevation,
  resolveSessionCookieAuth,
  type SessionAuth,
  signInVerifiedUser,
  stepUpSession,
  switchSessionTeam,
} from '../app/Services/AuthSessionService'
import { beginPasskeyLogin, beginPasskeyRegistration, finishPasskeyRegistration, listPasskeys, removePasskey, verifyPasskeyLogin } from '../app/Services/PasskeyService'
import { receiveGitWebhook } from '../app/Services/GitWebhookService'
import {
  captureTunnelWebhookRequest,
  createLocalDevTunnel,
  evaluateProjectFeatureFlag,
  generateShadowTrafficRpxConfig,
  getEdgeKvValues,
  getUnderAttackStatus,
  replayCapturedTunnelRequest,
  setEdgeKvValue,
  setProjectFeatureFlag,
  setUnderAttackMode,
} from '../app/Services/EdgePlatformService'
import { scanPayloadWithGuardian } from '../app/Services/GuardianMalwareService'
import {
  analyzeArm64SpotSavings,
  computeUnitEconomics,
  fetchCloudProviderStatuses,
  getFleetSnapshot,
} from '../app/Services/InfraInventoryService'
import {
  enforceSovereignRegion,
  evaluatePreviewBundleBudget,
  generateCycloneDxSbom,
  generateGdprDpaSummary,
  getSovereignSettings,
  lintMigrationSafety,
  scanArtifactsForLeakedSecrets,
  setSovereignEuMode,
} from '../app/Services/MigrationAndSecurityGateService'
import {
  evaluatePreviewForwardAuth,
  resolveSkewPinnedDeployment,
  signPreviewUnlockToken,
} from '../app/Services/PreviewAuthService'
import { canMailResetLinks, mailPasswordResetLink, resetPassword } from '../app/Services/PasswordResetService'
import { beginSso, finishSso } from '../app/Services/SsoService'
import { publicStatusPage } from '../app/Services/PublicStatusService'
import { requestIp } from '../app/Support/client-ip'
import { safeNextPage } from '../resources/functions/api'
import { guard, jsonStatus, readBody, readParam } from '../app/Support/http'
import { activeRealtimeChannelStats } from '../app/Support/realtime-bus'
import {
  getDeployment,
  getEnvironment,
  listBackgroundJobs,
  listDemoSandboxes,
  listDevTunnels,
  listFeatureFlags,
  listPolicyRunbooks,
  listPostmortems,
  listTeamsForUser,
  listTunnelRequests,
} from '../app/Support/state-store'
import { readRequestHeader } from '../app/Support/team-permissions'

// --- Accounts, Sessions, Second Factors & Temporary Elevation ---

/** The signed-in person behind a request. Account settings are theirs alone, so no API token will do. */
function readSession(request: any): SessionAuth | null {
  return resolveSessionCookieAuth(readRequestHeader(request, 'cookie'))
}

/** For what belongs to the account and not to one workspace: its second factors and its invitations. */
function readAccountSession(request: any): SessionAuth | Response {
  const session = readSession(request)
  if (!session)
    return signInRequired()
  return session.viaSso
    ? jsonStatus({ ok: false, error: 'You signed in with SSO. Sign in with your password to change this.' }, 403)
    : session
}

function signInRequired(): Response {
  return jsonStatus({ ok: false, error: 'Sign in first.' }, 401)
}

function text(value: unknown): string | undefined {
  return value === undefined || value === null || value === '' ? undefined : String(value)
}

function answerSignIn(res: ReturnType<typeof authenticateUser>, status = 200): Response {
  if (!res.ok)
    return jsonStatus({ ok: false, error: res.error, mfaRequired: res.mfaRequired }, res.status)
  return jsonStatus(
    { ok: true, user: res.user, teamId: res.teamId, role: res.role },
    status,
    { 'set-cookie': res.setCookie, 'cache-control': 'no-store' },
  )
}

route.post('/auth/register', (request: any) => {
  const body = readBody(request)
  return answerSignIn(registerUserAccount({
    name: String(body.name || ''),
    email: String(body.email || ''),
    password: String(body.password || ''),
    workspaceName: text(body.workspaceName),
    inviteToken: text(body.inviteToken),
  }), 201)
}).skipCsrf().rateLimit(15, 'minute')

route.post('/auth/login', (request: any) => {
  const body = readBody(request)
  return answerSignIn(authenticateUser({
    email: String(body.email || ''),
    password: String(body.password || ''),
    teamId: text(body.teamId),
    code: text(body.code),
    inviteToken: text(body.inviteToken),
  }))
}).skipCsrf().rateLimit(20, 'minute')

route.post('/auth/password/forgot', (request: any) => {
  const emailed = canMailResetLinks()
  // Not waited for, and the answer never says whether the address has an account.
  if (emailed)
    void mailPasswordResetLink(String(readBody(request).email || '')).catch(() => {})
  return response.json({ ok: true, emailed })
}).skipCsrf().rateLimit(5, 'minute')

route.post('/auth/password/reset', (request: any) => {
  const body = readBody(request)
  const res = resetPassword(String(body.token || ''), String(body.password || ''))
  return jsonStatus(res, res.ok ? 200 : res.status, { 'cache-control': 'no-store' })
}).skipCsrf().rateLimit(10, 'minute')

route.post('/auth/sso/start', async (request: any) => {
  const body = readBody(request)
  const res = await beginSso(String(body.email || ''), safeNextPage(text(body.next)))
  return res.ok
    ? jsonStatus({ ok: true, url: res.url }, 200, { 'set-cookie': res.setCookie, 'cache-control': 'no-store' })
    : jsonStatus(res, res.status)
}).skipCsrf().rateLimit(20, 'minute')

route.get('/auth/sso/callback', async (request: any) => {
  const query = new URL(request.url).searchParams
  const res = await finishSso({ state: query.get('state') ?? '', code: query.get('code') ?? '', cookieHeader: readRequestHeader(request, 'cookie') })
  const headers = new Headers({ 'location': res.ok ? res.next : `/auth/login?sso=${res.reason}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'set-cookie': res.clearCookie })
  if (res.ok)
    headers.append('set-cookie', res.setCookie)
  return new Response(null, { status: 302, headers })
}).rateLimit(30, 'minute')

route.post('/auth/logout', (request: any) => {
  const clearCookie = logoutSessionCookie(readRequestHeader(request, 'cookie'))
  return jsonStatus({ ok: true }, 200, { 'set-cookie': clearCookie })
}).skipCsrf()

route.get('/auth/me', (request: any) => {
  const sess = readSession(request)
  if (!sess)
    return response.json({ authenticated: false }, 200)
  return response.json({
    authenticated: true,
    user: { id: sess.userId, email: sess.email, name: sess.name },
    teamId: sess.teamId,
    role: sess.role,
    stepUpRecent: sess.stepUpRecent,
    mfaEnabled: sess.mfaEnabled,
    passkeys: listPasskeys(sess.userId),
    teams: listTeamsForUser(sess.userId).filter(team => !sess.viaSso || team.id === sess.teamId),
  })
})

route.post('/auth/switch-team', (request: any) => {
  const res = switchSessionTeam(readRequestHeader(request, 'cookie'), String(readBody(request).teamId || ''))
  return jsonStatus(res, res.ok ? 200 : res.status)
})

route.post('/auth/invites/accept', (request: any) => {
  const sess = readAccountSession(request)
  if (sess instanceof Response)
    return sess
  const res = acceptInvite(String(readBody(request).inviteToken || ''), { id: sess.userId, email: sess.email })
  if (res.ok)
    switchSessionTeam(readRequestHeader(request, 'cookie'), res.teamId)
  return jsonStatus(res, res.ok ? 200 : res.status)
}).rateLimit(20, 'minute')

route.post('/auth/step-up', (request: any) => {
  const sess = readSession(request)
  if (!sess)
    return signInRequired()
  const body = readBody(request)
  const res = stepUpSession(sess, { code: text(body.code), password: text(body.password) })
  return jsonStatus(res, res.ok ? 200 : res.status)
}).rateLimit(10, 'minute')

route.post('/auth/totp/setup', (request: any) => {
  const sess = readAccountSession(request)
  if (sess instanceof Response)
    return sess
  // Someone who walked up to an open browser must not be able to lock its owner out.
  const confirmed = stepUpSession(sess, { password: text(readBody(request).password) })
  if (!sess.mfaEnabled && !confirmed.ok)
    return jsonStatus(confirmed, confirmed.status)
  const res = beginTotpEnrollment(sess)
  return jsonStatus(res, res.ok ? 200 : res.status, { 'cache-control': 'no-store' })
}).rateLimit(10, 'minute')

route.post('/auth/totp/confirm', (request: any) => {
  const sess = readAccountSession(request)
  if (sess instanceof Response)
    return sess
  const res = confirmTotpEnrollment(sess, String(readBody(request).code || ''))
  return jsonStatus(res, res.ok ? 200 : res.status, { 'cache-control': 'no-store' })
}).rateLimit(10, 'minute')

route.post('/auth/totp/disable', (request: any) => {
  const sess = readAccountSession(request)
  if (sess instanceof Response)
    return sess
  const res = disableTotp(sess, String(readBody(request).code || ''))
  return jsonStatus(res, res.ok ? 200 : res.status)
}).rateLimit(10, 'minute')

route.post('/auth/passkeys/setup', (request: any) => {
  const sess = readAccountSession(request)
  if (sess instanceof Response)
    return sess
  const body = readBody(request)
  if (!sess.stepUpRecent) {
    const confirmed = stepUpSession(sess, { code: text(body.code), password: text(body.password) })
    if (!confirmed.ok)
      return jsonStatus(confirmed, confirmed.status)
  }
  return response.json({ ok: true, data: beginPasskeyRegistration(sess) })
}).rateLimit(10, 'minute')

route.post('/auth/passkeys', async (request: any) => {
  const sess = readAccountSession(request)
  if (sess instanceof Response)
    return sess
  const body = readBody(request)
  const res = await finishPasskeyRegistration(sess, { challengeId: String(body.challengeId || ''), credential: body.credential, label: text(body.label) })
  return jsonStatus(res, res.ok ? 201 : res.status)
}).rateLimit(10, 'minute')

route.delete('/auth/passkeys/{id}', (request: any) => {
  const sess = readAccountSession(request)
  if (sess instanceof Response)
    return sess
  return removePasskey(sess, readParam(request, 'id'))
    ? response.json({ ok: true })
    : jsonStatus({ ok: false, error: 'Passkey not found' }, 404)
})

route.post('/auth/passkey/challenge', () => response.json({ ok: true, data: beginPasskeyLogin() }))
  .skipCsrf()
  .rateLimit(20, 'minute')

route.post('/auth/passkey/login', async (request: any) => {
  const body = readBody(request)
  const verified = await verifyPasskeyLogin({ challengeId: String(body.challengeId || ''), credential: body.credential })
  if (!verified.ok)
    return jsonStatus(verified, verified.status)
  return answerSignIn(signInVerifiedUser(verified.userId, { teamId: text(body.teamId), inviteToken: text(body.inviteToken) }))
}).skipCsrf().rateLimit(20, 'minute')

route.get('/access/jit', (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: listTeamJitGrants(g.ctx.teamId) })
})

route.post('/access/jit', (request: any) => {
  const g = guard(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.reason)
    return response.json({ ok: false, error: 'Elevation reason is required' }, 400)
  const grant = requestJitElevation({
    requestedRole: body.requestedRole === 'owner' ? 'owner' : 'admin',
    reason: String(body.reason),
    durationMinutes: body.durationMinutes !== undefined ? Number(body.durationMinutes) : 60,
  }, g.ctx)
  return response.json({ ok: true, data: grant }, 201)
})

route.post('/access/jit/{id}/decide', (request: any) => {
  const g = guard(request, 'members.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const decision = body.decision === 'rejected' ? 'rejected' : 'approved'
  const res = decideJitElevation(readParam(request, 'id'), decision, g.ctx)
  if (!res.ok)
    return jsonStatus(res, res.status)
  return response.json(res)
})

// --- Background Job Retry, AI Copilot & Build Doctor v2 ---

route.post('/jobs/{id}/retry', async (request: any) => {
  const g = guard(request, 'audit.view')
  if (g.denied)
    return g.denied
  const res = await retryInfraJob(readParam(request, 'id'), g.ctx.teamId)
  if (!res.ok)
    return response.json(res, 404)
  return response.json(res)
})

route.post('/copilot/query', async (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const q = String(body.question || '').trim()
  if (!q)
    return response.json({ ok: false, error: 'question is required' }, 400)
  const answer = await queryOpsCopilot(q, g.ctx.teamId)
  return response.json({ ok: true, data: answer })
}).rateLimit(30, 'minute')

route.get('/deployments/{id}/diagnose-ai', async (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const dep = getDeployment(readParam(request, 'id'), g.ctx.teamId)
  if (!dep)
    return response.json({ ok: false, error: 'Deployment not found' }, 404)
  const diag = await diagnoseDeploymentWithAi(dep.id, dep.buildLogs, dep.commitSha)
  return response.json({ ok: true, data: diag })
})

// --- Preview Forward-Auth, Skew Protection & GitLab/Bitbucket Webhooks ---

route.get('/internal/preview-auth', (request: any) => {
  const envId = String(request?.get?.('envId') || readRequestHeader(request, 'x-infrahq-env-id'))
  const teamId = String(request?.get?.('teamId') || 'team-default')
  const token = readRequestHeader(request, 'x-infrahq-preview-token')
  const authSess = resolveSessionCookieAuth(readRequestHeader(request, 'cookie'))
  const res = evaluatePreviewForwardAuth({
    environmentId: envId,
    teamId,
    unlockToken: token,
    authenticatedTeamId: authSess?.teamId,
    clientIp: requestIp(request),
  })
  return jsonStatus(res, res.status)
})

route.post('/previews/{envId}/unlock-token', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const envId = readParam(request, 'envId')
  if (!getEnvironment(envId, g.ctx.teamId))
    return jsonStatus({ ok: false, error: 'Preview environment not found' }, 404)
  const token = signPreviewUnlockToken(envId, g.ctx.actorEmail)
  return response.json({ ok: true, token })
})

route.get('/projects/{id}/skew-resolve', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const requestedDepId = readRequestHeader(request, 'x-infrahq-deployment-id') || request?.get?.('deploymentId') || undefined
  const res = resolveSkewPinnedDeployment({
    projectId: readParam(request, 'id'),
    teamId: g.ctx.teamId,
    requestedDeploymentId: requestedDepId,
  })
  return jsonStatus({ ok: true, data: res }, 200, res.headers)
})

route.post('/webhooks/gitlab', async (request: any) => {
  const result = receiveGitWebhook({
    provider: 'gitlab',
    rawBody: typeof request?.rawBody === 'string' ? request.rawBody : JSON.stringify(readBody(request)),
    proof: readRequestHeader(request, 'x-gitlab-token'),
    secret: process.env.GITLAB_WEBHOOK_SECRET || process.env.GITHUB_WEBHOOK_SECRET || '',
    event: readRequestHeader(request, 'x-gitlab-event'),
  })
  return jsonStatus(result, result.status)
}).skipCsrf().rateLimit(120, 'minute')

// --- Supply-Chain Gates: SQL Linter, Secret Scanner, Guardian Malware, SBOM/SLSA, Bundle Budget, Sovereign EU ---

route.post('/migrations/lint', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  return response.json({ ok: true, data: lintMigrationSafety(String(body.sql || body.source || '')) })
})

route.post('/security/scan-secrets', (request: any) => {
  const g = guard(request, 'posture.view')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const files = Array.isArray(body.files) ? body.files : [{ path: 'bundle.js', content: String(body.content || '') }]
  return response.json({ ok: true, data: scanArtifactsForLeakedSecrets(files) })
})

route.post('/security/scan-malware', (request: any) => {
  const g = guard(request, 'posture.view')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  return response.json({ ok: true, data: scanPayloadWithGuardian(String(body.content || ''), String(body.filename || 'artifact.bin')) })
})

// Only the build knows what went into it, so CI sends its resolved packages.
route.post('/deployments/{id}/sbom', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const dep = getDeployment(readParam(request, 'id'), g.ctx.teamId)
  if (!dep)
    return response.json({ ok: false, error: 'Deployment not found' }, 404)
  const given = readBody(request).dependencies
  if (!given || typeof given !== 'object' || Array.isArray(given) || Object.keys(given).length === 0)
    return response.json({ ok: false, error: 'Send the packages the build resolved as `dependencies`: { "name": "version" }.' }, 422)
  const dependencies = Object.fromEntries(Object.entries(given).slice(0, 20_000).map(([name, version]) => [name, String(version)]))
  return response.json({ ok: true, sbom: generateCycloneDxSbom({ projectName: dep.projectId, version: dep.commitSha, dependencies }) })
})

route.post('/previews/bundle-budget', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  return response.json({
    ok: true,
    data: evaluatePreviewBundleBudget({
      currentGzipKb: Number(body.currentGzipKb ?? 120),
      baselineGzipKb: Number(body.baselineGzipKb ?? 115),
      maxDeltaKb: body.maxDeltaKb !== undefined ? Number(body.maxDeltaKb) : 25,
    }),
  })
})

route.get('/sovereign', (request: any) => {
  const g = guard(request, 'posture.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: getSovereignSettings(g.ctx.teamId), dpa: generateGdprDpaSummary(g.ctx.teamId) })
})

route.post('/sovereign', (request: any) => {
  const g = guard(request, 'accounts.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const next = setSovereignEuMode(Boolean(body.euOnly), g.ctx)
  return response.json({ ok: true, data: next, regionCheckSample: enforceSovereignRegion(g.ctx.teamId, String(body.testRegion || 'fsn1')) })
})

// --- FinOps Unit Economics, ARM64 Advisor & Upstream Cloud Status ---

route.get('/finops/unit-economics', async (request: any) => {
  const g = guard(request, 'spend.view')
  if (g.denied)
    return g.denied
  const snap = await getFleetSnapshot({ teamId: g.ctx.teamId })
  return response.json({
    ok: true,
    unitEconomics: computeUnitEconomics(snap),
    arm64Advisor: analyzeArm64SpotSavings(snap),
  })
})

route.get('/provider-status', async () => {
  const statuses = await fetchCloudProviderStatuses()
  return response.json({ ok: true, data: statuses })
})

// --- Edge KV, Feature Flags, Shadow Traffic, Tunnels & DDoS Under-Attack ---

route.get('/projects/{id}/edge-kv', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: getEdgeKvValues(readParam(request, 'id'), g.ctx.teamId, request?.get?.('namespace') || undefined) })
})

route.post('/projects/{id}/edge-kv', (request: any) => {
  const g = guard(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.key)
    return response.json({ ok: false, error: 'key is required' }, 400)
  return response.json({
    ok: true,
    data: setEdgeKvValue({ projectId: readParam(request, 'id'), namespace: body.namespace, key: String(body.key), value: body.value }, g.ctx),
  }, 201)
})

route.get('/projects/{id}/flags', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: listFeatureFlags(readParam(request, 'id'), g.ctx.teamId) })
})

route.post('/projects/{id}/flags', (request: any) => {
  const g = guard(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.key)
    return response.json({ ok: false, error: 'flag key is required' }, 400)
  return response.json({
    ok: true,
    data: setProjectFeatureFlag({
      projectId: readParam(request, 'id'),
      key: String(body.key),
      enabled: body.enabled !== false,
      rolloutPct: body.rolloutPct !== undefined ? Number(body.rolloutPct) : 100,
      rules: Array.isArray(body.rules) ? body.rules : [],
    }, g.ctx),
  }, 201)
})

route.post('/projects/{id}/flags/{key}/evaluate', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  return response.json({
    ok: true,
    data: evaluateProjectFeatureFlag({
      projectId: readParam(request, 'id'),
      teamId: g.ctx.teamId,
      key: readParam(request, 'key'),
      subjectKey: String(body.subjectKey || 'anonymous'),
      attributes: body.attributes || {},
    }),
  })
})

route.post('/shadow-traffic/preview', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.domain)
    return response.json({ ok: false, error: 'domain is required' }, 422)
  return response.json({
    ok: true,
    config: generateShadowTrafficRpxConfig({
      domain: String(body.domain),
      primaryPort: Number(body.primaryPort || 3570),
      shadowPort: Number(body.shadowPort || 3571),
      shadowPct: Number(body.shadowPct || 5),
    }),
  })
})

route.get('/tunnels', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  const tunnels = listDevTunnels(g.ctx.teamId)
  return response.json({
    ok: true,
    data: tunnels.map(t => ({ ...t, recentRequests: listTunnelRequests(t.id, g.ctx.teamId, 10) })),
  })
})

route.post('/tunnels', (request: any) => {
  const g = guard(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const tunnel = createLocalDevTunnel({
    localPort: Number(body.localPort || 3000),
    slug: body.slug ? String(body.slug) : undefined,
    requireSso: body.requireSso !== false,
  }, g.ctx)
  return response.json({ ok: true, simulated: true, note: 'The address is reserved. InfraHQ does not run a tunnel server yet, so nothing answers there.', data: tunnel }, 201)
})

route.post('/tunnels/{id}/capture', (request: any) => {
  const g = guard(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const rec = captureTunnelWebhookRequest(readParam(request, 'id'), {
    method: String(body.method || 'POST'),
    path: String(body.path || '/api/webhooks/stripe'),
    headers: body.headers || {},
    bodyText: String(body.bodyText || '{}'),
    statusCode: Number(body.statusCode || 200),
  }, g.ctx.teamId)
  return response.json({ ok: true, data: rec }, 201)
})

route.post('/tunnels/{id}/replay/{requestId}', (request: any) => {
  const g = guard(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const res = replayCapturedTunnelRequest(readParam(request, 'id'), readParam(request, 'requestId'), g.ctx)
  if (!res.ok)
    return response.json(res, 404)
  return response.json(res)
})

route.get('/projects/{id}/under-attack', (request: any) => {
  const g = guard(request, 'waf.manage')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, enabled: getUnderAttackStatus(readParam(request, 'id'), g.ctx.teamId) })
})

route.post('/projects/{id}/under-attack', (request: any) => {
  const g = guard(request, 'waf.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  return response.json({ ok: true, data: setUnderAttackMode(readParam(request, 'id'), Boolean(body.enabled), g.ctx) })
})

// --- GPU Fleet, Terraform Import, Runbooks, Rolling Broadcast, DR Failover, Post-Mortems, Sandboxes, IAM, VPN Mesh ---

route.get('/gpu', (request: any) => {
  const g = guard(request, 'servers.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: listTeamGpuFleet(g.ctx.teamId) })
})

route.post('/gpu', (request: any) => {
  const g = guard(request, 'servers.provision')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.name)
    return response.json({ ok: false, error: 'GPU node name is required' }, 400)
  return response.json({
    ok: true,
    simulated: true,
    data: provisionGpuInferenceNode({
      provider: body.provider || 'hetzner',
      name: String(body.name),
      gpuModel: body.gpuModel ? String(body.gpuModel) : undefined,
      vramGb: body.vramGb !== undefined ? Number(body.vramGb) : undefined,
      runtime: body.runtime || 'vllm',
      modelId: body.modelId ? String(body.modelId) : undefined,
      autoStopIdleMinutes: body.autoStopIdleMinutes !== undefined ? Number(body.autoStopIdleMinutes) : 15,
    }, g.ctx),
  }, 201)
})

route.post('/terraform/import', (request: any) => {
  const g = guard(request, 'accounts.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const res = importTerraformStateJson(String(body.stateJson || ''), g.ctx)
  if (!res.ok)
    return response.json(res, 400)
  return response.json(res)
})

route.get('/runbooks', (request: any) => {
  const g = guard(request, 'servers.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: listPolicyRunbooks(g.ctx.teamId) })
})

route.post('/runbooks', (request: any) => {
  const g = guard(request, 'servers.operate')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.name)
    return response.json({ ok: false, error: 'Runbook name is required' }, 400)
  return response.json({
    ok: true,
    data: createAutoHealingRunbook({
      name: String(body.name),
      triggerMetric: body.triggerMetric || 'disk_pct',
      threshold: Number(body.threshold ?? 85),
      actionKind: body.actionKind || 'prune_releases',
      cooldownMinutes: body.cooldownMinutes !== undefined ? Number(body.cooldownMinutes) : 15,
    }, g.ctx),
  }, 201)
})

route.post('/runbooks/evaluate', (request: any) => {
  const g = guard(request, 'servers.operate')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  return response.json({ ok: true, data: evaluatePolicyRunbooks(g.ctx.teamId, body.metrics || {}) })
})

route.post('/servers/broadcast', (request: any) => {
  const g = guard(request, 'servers.ssh')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.command)
    return response.json({ ok: false, error: 'command is required' }, 400)
  const res = planRollingBroadcast({
    serverIds: Array.isArray(body.serverIds) ? body.serverIds.map(String) : [],
    command: String(body.command),
    batchSize: body.batchSize !== undefined ? Number(body.batchSize) : 1,
  }, g.ctx)
  if (!res.ok)
    return response.json(res, 400)
  return response.json(res)
})

route.post('/dr/failover', (request: any) => {
  const g = guard(request, 'deployments.freeze')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const res = planMultiCloudFailover({
    projectId: String(body.projectId || ''),
    targetProvider: body.targetProvider || 'hetzner',
    targetRegion: String(body.targetRegion || 'fsn1'),
  }, g.ctx)
  if (!res.ok)
    return response.json(res, 404)
  return response.json(res)
})

route.get('/postmortems', (request: any) => {
  const g = guard(request, 'audit.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: listPostmortems(g.ctx.teamId) })
})

route.post('/postmortems', (request: any) => {
  const g = guard(request, 'incidents.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.title)
    return response.json({ ok: false, error: 'Incident title is required' }, 400)
  const pm = generateIncidentPostmortem({
    title: String(body.title),
    severity: body.severity || 'sev2',
    windowStart: String(body.windowStart || new Date(Date.now() - 3_600_000).toISOString()),
    windowEnd: String(body.windowEnd || new Date().toISOString()),
  }, g.ctx)
  return response.json({ ok: true, data: pm }, 201)
})

route.get('/sandboxes', (request: any) => {
  const g = guard(request, 'deployments.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: listDemoSandboxes(g.ctx.teamId) })
})

route.post('/sandboxes', (request: any) => {
  const g = guard(request, 'deployments.create')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const res = createEphemeralDemoSandbox({
    projectId: String(body.projectId || ''),
    name: String(body.name || 'Sales Demo'),
    branch: body.branch ? String(body.branch) : undefined,
    ttlHours: body.ttlHours !== undefined ? Number(body.ttlHours) : 48,
  }, g.ctx)
  if (!res.ok)
    return response.json(res, 404)
  return response.json(res, 201)
})

route.get('/iam/template', (request: any) => {
  const g = guard(request, 'accounts.manage')
  if (g.denied)
    return g.denied
  const provider = (request?.get?.('provider') || 'aws') as 'aws' | 'gcp' | 'hetzner'
  const allowWrite = request?.get?.('allowWrite') === '1'
  return response.json({ ok: true, data: generateLeastPrivilegeIamTemplate(provider, `infrahq-${g.ctx.teamId}`, allowWrite) })
})

route.get('/mesh/client-profile', (request: any) => {
  const g = guard(request, 'servers.ssh')
  if (g.denied)
    return g.denied
  const device = String(request?.get?.('device') || 'my-device')
  return response.json({ ok: true, data: buildVpnClientMeshProfile(g.ctx.teamId, device) })
})

// --- Self-Observability Prometheus `/api/metrics` (#376) & Embeddable SVG Badges (#382) ---

route.get('/metrics', (request: any) => {
  const g = guard(request, 'audit.view')
  if (g.denied)
    return g.denied
  const rt = activeRealtimeChannelStats()
  const jobs = listBackgroundJobs(g.ctx.teamId, 100)
  const dlqCount = jobs.filter(j => j.status === 'dlq').length
  const text = [
    '# HELP infrahq_realtime_channels Active realtime pub/sub channels',
    '# TYPE infrahq_realtime_channels gauge',
    `infrahq_realtime_channels ${rt.channels}`,
    '# HELP infrahq_realtime_subscribers Active SSE/WS stream subscribers',
    '# TYPE infrahq_realtime_subscribers gauge',
    `infrahq_realtime_subscribers ${rt.subscribers}`,
    '# HELP infrahq_jobs_total Tracked background jobs',
    '# TYPE infrahq_jobs_total gauge',
    `infrahq_jobs_total ${jobs.length}`,
    '# HELP infrahq_jobs_dlq Dead-letter queue jobs requiring attention',
    '# TYPE infrahq_jobs_dlq gauge',
    `infrahq_jobs_dlq ${dlqCount}`,
  ].join('\n')
  return new Response(`${text}\n`, { status: 200, headers: { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' } })
})

/** A README badge for a project whose status page is public. For any other it says it does not know. */
route.get('/badge/{slug}', (request: any) => {
  const slug = readParam(request, 'slug').replace(/[^a-z0-9._-]/gi, '')
  const page = publicStatusPage(slug)
  const state = page?.overallStatus ?? 'unknown'
  const status = `${slug || 'project'} · ${state}`
  const color = { operational: '#16a34a', degraded: '#dc2626', unknown: '#71717a' }[state]
  const width = Math.max(90, status.length * 7 + 14)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${62 + width}" height="20" role="img" aria-label="InfraHQ: ${status}"><rect width="62" height="20" rx="3" fill="#18181b"/><rect x="62" width="${width}" height="20" rx="3" fill="${color}"/><g fill="#fff" text-anchor="middle" font-family="ui-monospace,monospace" font-size="11"><text x="31" y="14">InfraHQ</text><text x="${62 + width / 2}" y="14">${status}</text></g></svg>`
  return new Response(svg, { status: 200, headers: { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'public, max-age=60' } })
})
