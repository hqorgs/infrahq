/**
 * Accounts, sessions, workspace membership, invitations and temporary role elevation.
 */
import * as crypto from 'node:crypto'
import type { AuthContext, InfraRole } from '../Support/team-permissions'
import type { AppUserRecord, TeamInviteRecord } from '../Support/state-store'
import { generateId, generateOpaqueToken, hashApiToken } from '../Support/crypto'
import { isLocalEnvironment } from '../Support/environment'
import {
  createTeamRecord,
  decideJitAccessGrant,
  deleteAppSessionByTokenHash,
  findAppSessionByTokenHash,
  findAppUserByEmail,
  findAppUserById,
  findPendingInviteByTokenHash,
  findTeamMember,
  getActiveJitRole,
  getPendingJitGrant,
  insertAppSession,
  insertAppUser,
  insertJitAccessGrant,
  listJitAccessGrants,
  listTeamsForUser,
  markInviteAccepted,
  markSessionStepUpVerified,
  recordAuditLog,
  updateSessionTeam,
  upsertTeamMember,
  withStateTransaction,
} from '../Support/state-store'
import { isTotpEnabled, verifySecondFactor } from './AccountSecurityService'

const SESSION_TTL_SEC = 7 * 86_400
export const MIN_PASSWORD_LENGTH = 10
const STEP_UP_TTL_MS = 5 * 60_000
const ROLE_ORDER: InfraRole[] = ['viewer', 'operator', 'admin', 'owner']

export const SESSION_COOKIE_NAME = 'ihq_session'

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex')
  const derived = crypto.scryptSync(password, salt, 64).toString('hex')
  return `scrypt:${salt}:${derived}`
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':')
  if (parts[0] !== 'scrypt' || parts.length !== 3)
    return false
  const [, salt, expectedHex] = parts as [string, string, string]
  const derived = crypto.scryptSync(password, salt, 64)
  const expected = Buffer.from(expectedHex, 'hex')
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected)
}

export function buildSessionSetCookieHeader(rawSessionToken: string, maxAgeSec = SESSION_TTL_SEC): string {
  const secure = isLocalEnvironment() ? '' : '; Secure'
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawSessionToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`
}

export function extractSessionCookie(cookieHeader: string): string {
  if (!cookieHeader)
    return ''
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=')
    if (idx === -1)
      continue
    const k = part.slice(0, idx).trim()
    if (k === SESSION_COOKIE_NAME)
      return decodeURIComponent(part.slice(idx + 1).trim())
  }
  return ''
}

interface SignedIn {
  ok: true
  user: { id: string, email: string, name: string }
  teamId: string
  role: InfraRole
  sessionToken: string
  setCookie: string
}

interface Refused { ok: false, status: number, error: string, mfaRequired?: boolean }

/** An invitation is for one address: whoever finds the link cannot use it as someone else. */
function readInvite(token: string, email: string): TeamInviteRecord | Refused {
  const invite = findPendingInviteByTokenHash(hashApiToken(token.trim()))
  if (!invite)
    return { ok: false, status: 400, error: 'This invitation is invalid or has expired. Ask for a new one.' }
  if (invite.email.toLowerCase() !== email.toLowerCase())
    return { ok: false, status: 403, error: 'This invitation was sent to a different email address.' }
  return invite
}

function joinWithInvite(invite: TeamInviteRecord, user: { id: string, email: string }): boolean {
  if (!markInviteAccepted(invite.id))
    return false
  // Accepting an old invitation must not take away a role someone already has.
  const current = findTeamMember(invite.teamId, user.id)
  if (!current || ROLE_ORDER.indexOf(invite.role) > ROLE_ORDER.indexOf(current.role))
    upsertTeamMember({ id: generateId('tm'), teamId: invite.teamId, userId: user.id, email: user.email, role: invite.role, joinedAt: new Date().toISOString() })
  recordAuditLog({ teamId: invite.teamId, actor: user.email, role: invite.role, action: 'team.invite.accepted', targetType: 'team_invite', targetId: invite.id, metadata: { role: invite.role } })
  return true
}

function openSession(user: AppUserRecord, teamId: string, options: { stepUp?: boolean } = {}): string {
  const rawSession = generateOpaqueToken('ihq_sess')
  const id = generateId('sess')
  insertAppSession({
    id,
    userId: user.id,
    teamId,
    tokenHash: hashApiToken(rawSession),
    expiresAt: new Date(Date.now() + SESSION_TTL_SEC * 1000).toISOString(),
    createdAt: new Date().toISOString(),
  })
  if (options.stepUp)
    markSessionStepUpVerified(id)
  return rawSession
}

function signedIn(user: AppUserRecord, teamId: string, sessionToken: string): SignedIn {
  return {
    ok: true,
    user: { id: user.id, email: user.email, name: user.name },
    teamId,
    role: roleInTeam(teamId, user)?.role ?? 'viewer',
    sessionToken,
    setCookie: buildSessionSetCookieHeader(sessionToken),
  }
}

/** The role someone has in a workspace right now, or null when they are not a member. */
function roleInTeam(teamId: string, user: { id: string, email: string }): { role: InfraRole, baseRole: InfraRole } | null {
  const membership = findTeamMember(teamId, user.id)
  if (!membership)
    return null
  const elevated = getActiveJitRole(teamId, user.email)
  const role = elevated && ROLE_ORDER.indexOf(elevated) > ROLE_ORDER.indexOf(membership.role) ? elevated : membership.role
  return { role, baseRole: membership.role }
}

export function registerUserAccount(input: {
  name: string
  email: string
  password: string
  workspaceName?: string
  inviteToken?: string
}): SignedIn | Refused {
  const email = input.email.trim().toLowerCase()
  const name = input.name.trim() || email.split('@')[0]!
  if (!/^[^\s@]+@[^\s@]+$/.test(email))
    return { ok: false, status: 400, error: 'Valid email address is required' }
  if (input.password.length < MIN_PASSWORD_LENGTH)
    return { ok: false, status: 400, error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` }
  const invite = input.inviteToken?.trim() ? readInvite(input.inviteToken, email) : null
  if (invite && 'ok' in invite)
    return invite
  if (findAppUserByEmail(email))
    return { ok: false, status: 409, error: invite ? 'You already have an account. Sign in to accept this invitation.' : 'An account with this email already exists' }

  const user: AppUserRecord = { id: generateId('usr'), email, name, passwordHash: hashPassword(input.password), createdAt: new Date().toISOString() }
  const teamId = withStateTransaction(() => {
    insertAppUser(user)
    if (!invite)
      return createTeamRecord({ name: input.workspaceName?.trim() || `${name} Workspace`, createdBy: user.id, ownerEmail: email }).id
    if (!joinWithInvite(invite, user))
      throw new Error('This invitation was just used.')
    return invite.teamId
  })
  const sessionToken = openSession(user, teamId)

  const result = signedIn(user, teamId, sessionToken)
  recordAuditLog({
    teamId,
    actor: email,
    role: result.role,
    action: 'auth.registered',
    targetType: 'user',
    targetId: user.id,
    metadata: { invited: Boolean(invite) },
  })
  void import('./SelfTelemetryService').then(({ sendViaCommsHq, trackOwnUsageEvent }) => {
    void trackOwnUsageEvent('auth.registered', { invited: Boolean(invite) }, { teamId })
    void sendViaCommsHq({
      to: email,
      subject: 'Welcome to InfraHQ',
      text: `Your InfraHQ workspace (${teamId}) is ready. Sign in to connect clouds, provision HQ Suite services, and deploy.`,
    })
  })
  return result
}

/** Checked when no account matches, so the answer takes as long as when one does. */
let decoyHash = ''

export function authenticateUser(input: {
  email: string
  password: string
  teamId?: string
  /** The code from an authenticator app, or a recovery code. */
  code?: string
  inviteToken?: string
}): SignedIn | Refused {
  const user = findAppUserByEmail(input.email.trim().toLowerCase())
  decoyHash ||= hashPassword(crypto.randomUUID())
  const passwordOk = verifyPassword(input.password, user?.passwordHash || decoyHash)
  if (!user || !passwordOk)
    return { ok: false, status: 401, error: 'Invalid email or password' }

  const usesTotp = isTotpEnabled(user.id)
  if (usesTotp) {
    if (!input.code?.trim())
      return { ok: false, status: 401, error: 'Enter the code from your authenticator app.', mfaRequired: true }
    const second = verifySecondFactor(user.id, input.code)
    if (!second.ok)
      return { ...second, mfaRequired: true }
  }
  return enterWorkspace(user, { teamId: input.teamId, inviteToken: input.inviteToken, method: usesTotp ? 'password+totp' : 'password' })
}

/** Signs in someone a passkey already vouched for, which counts as both factors. */
export function signInVerifiedUser(userId: string, options: { teamId?: string, inviteToken?: string } = {}): SignedIn | Refused {
  const user = findAppUserById(userId)
  return user ? enterWorkspace(user, { ...options, method: 'passkey' }) : { ok: false, status: 401, error: 'This account no longer exists.' }
}

function enterWorkspace(user: AppUserRecord, options: { teamId?: string, inviteToken?: string, method: 'password' | 'password+totp' | 'passkey' }): SignedIn | Refused {
  let teamId = options.teamId
  if (options.inviteToken?.trim()) {
    const joined = acceptInvite(options.inviteToken, user)
    if (!joined.ok)
      return joined
    teamId = joined.teamId
  }
  if (teamId && !findTeamMember(teamId, user.id))
    return { ok: false, status: 403, error: 'You are not a member of that workspace.' }
  // Someone who left their last workspace gets a new one rather than a dead end.
  teamId ||= listTeamsForUser(user.id)[0]?.id
    ?? createTeamRecord({ name: `${user.name} Workspace`, createdBy: user.id, ownerEmail: user.email }).id

  const result = signedIn(user, teamId, openSession(user, teamId, { stepUp: options.method !== 'password' }))
  recordAuditLog({
    teamId,
    actor: user.email,
    role: result.role,
    action: 'auth.login',
    targetType: 'user',
    targetId: user.id,
    metadata: { method: options.method },
  })
  return result
}

/** Adds an existing account to the workspace that invited it. */
export function acceptInvite(token: string, user: { id: string, email: string }): { ok: true, teamId: string } | Refused {
  const invite = readInvite(token, user.email)
  if ('ok' in invite)
    return invite
  if (!withStateTransaction(() => joinWithInvite(invite, user)))
    return { ok: false, status: 409, error: 'This invitation was just used.' }
  return { ok: true, teamId: invite.teamId }
}

/** Points this session at another workspace its owner belongs to. */
export function switchSessionTeam(cookieHeader: string, teamId: string): { ok: true, teamId: string, role: InfraRole } | Refused {
  const session = resolveSessionCookieAuth(cookieHeader)
  if (!session)
    return { ok: false, status: 401, error: 'Sign in first.' }
  const access = roleInTeam(teamId, { id: session.userId, email: session.email })
  if (!access)
    return { ok: false, status: 403, error: 'You are not a member of that workspace.' }
  updateSessionTeam(session.sessionId, teamId)
  return { ok: true, teamId, role: access.role }
}

export interface SessionAuth {
  sessionId: string
  userId: string
  email: string
  name: string
  teamId: string
  role: InfraRole
  /** The role held permanently, without any temporary elevation. */
  baseRole: InfraRole
  mfaEnabled: boolean
  stepUpRecent: boolean
}

export function resolveSessionCookieAuth(cookieHeader: string): SessionAuth | null {
  const rawToken = extractSessionCookie(cookieHeader)
  if (!rawToken)
    return null
  const session = findAppSessionByTokenHash(hashApiToken(rawToken))
  if (!session || Date.parse(session.expiresAt) < Date.now())
    return null
  const user = findAppUserById(session.userId)
  // Being removed from the workspace ends access to it at once, whatever the session says.
  const access = user && roleInTeam(session.teamId, user)
  if (!user || !access)
    return null
  return {
    sessionId: session.id,
    userId: user.id,
    email: user.email,
    name: user.name,
    teamId: session.teamId,
    ...access,
    mfaEnabled: Boolean(user.totpSecretEncrypted),
    stepUpRecent: Boolean(session.stepUpVerifiedAt && Date.now() - Date.parse(session.stepUpVerifiedAt) < STEP_UP_TTL_MS),
  }
}

/** Confirms it is still the same person at the keyboard, before something sensitive. */
export function stepUpSession(session: SessionAuth, input: { code?: string, password?: string }): { ok: true } | Refused {
  if (session.mfaEnabled) {
    const check = verifySecondFactor(session.userId, input.code || '')
    if (!check.ok)
      return check
  }
  else if (!verifyPassword(input.password || '', findAppUserById(session.userId)?.passwordHash || '')) {
    return { ok: false, status: 401, error: 'That password is not right.' }
  }
  markSessionStepUpVerified(session.sessionId)
  return { ok: true }
}

export function logoutSessionCookie(cookieHeader: string): string {
  const rawToken = extractSessionCookie(cookieHeader)
  if (rawToken)
    deleteAppSessionByTokenHash(hashApiToken(rawToken))
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
}

/**
 * Just-In-Time (JIT) temporary privilege elevation (`#342`).
 */
export function requestJitElevation(
  input: { requestedRole: 'admin' | 'owner', reason: string, durationMinutes?: number },
  ctx: AuthContext,
) {
  const mins = Math.max(15, Math.min(240, Math.round(input.durationMinutes ?? 60)))
  const grant = {
    id: generateId('jit'),
    teamId: ctx.teamId,
    actorEmail: ctx.actorEmail,
    requestedRole: input.requestedRole,
    reason: input.reason.trim(),
    status: 'pending' as const,
    expiresAt: new Date(Date.now() + mins * 60_000).toISOString(),
    createdAt: new Date().toISOString(),
  }
  insertJitAccessGrant(grant)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'access.jit.requested',
    targetType: 'jit_grant',
    targetId: grant.id,
    metadata: { requestedRole: grant.requestedRole, durationMinutes: mins, reason: grant.reason },
  })
  return grant
}

export function decideJitElevation(id: string, decision: 'approved' | 'rejected', ctx: AuthContext) {
  const pending = getPendingJitGrant(id, ctx.teamId)
  if (!pending)
    return { ok: false as const, status: 404, error: 'Pending JIT elevation grant not found' }
  if (decision === 'approved') {
    if (ctx.authMethod === 'api-token' || ctx.authMethod === 'oidc')
      return { ok: false as const, status: 403, error: 'Only a signed-in person can approve an elevation.' }
    if (pending.actorEmail.toLowerCase() === ctx.actorEmail.toLowerCase())
      return { ok: false as const, status: 403, error: 'You cannot approve your own elevation. Ask someone else in the workspace.' }
    if (ROLE_ORDER.indexOf(ctx.role) < ROLE_ORDER.indexOf(pending.requestedRole))
      return { ok: false as const, status: 403, error: `Only an ${pending.requestedRole} can grant the ${pending.requestedRole} role.` }
  }
  const updated = decideJitAccessGrant(id, ctx.teamId, decision, ctx.actorEmail)
  if (!updated)
    return { ok: false as const, status: 404, error: 'Pending JIT elevation grant not found' }
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: `access.jit.${decision}`,
    targetType: 'jit_grant',
    targetId: id,
    metadata: { actorEmail: updated.actorEmail, requestedRole: updated.requestedRole, expiresAt: updated.expiresAt },
  })
  return { ok: true as const, grant: updated }
}

export function listTeamJitGrants(teamId = 'team-default') {
  return listJitAccessGrants(teamId)
}
