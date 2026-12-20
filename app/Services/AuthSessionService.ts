/**
 * Real Authentication, Session Management, Workspace Invite Redemption,
 * RFC 6238 TOTP 2FA, WebAuthn Passkey Challenge, Step-Up Auth, and JIT Elevation.
 */
import * as crypto from 'node:crypto'
import type { AuthContext, InfraRole } from '../Support/team-permissions'
import { generateId, generateOpaqueToken, hashApiToken } from '../Support/crypto'
import {
  consumeTeamInviteByTokenHash,
  createTeamRecord,
  decideJitAccessGrant,
  deleteAppSessionByTokenHash,
  deleteOverride,
  findAppSessionByTokenHash,
  findAppUserByEmail,
  findAppUserById,
  findTeamMember,
  getActiveJitRole,
  getOverrideMap,
  getOverrideValue,
  insertAppSession,
  insertAppUser,
  insertJitAccessGrant,
  listJitAccessGrants,
  markSessionStepUpVerified,
  recordAuditLog,
  setOverride,
  upsertTeamMember,
} from '../Support/state-store'

export const SESSION_COOKIE_NAME = 'ihq_session'
const PASSKEY_CHALLENGE_NS = 'passkey_challenges'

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

export function buildSessionSetCookieHeader(rawSessionToken: string, maxAgeSec = 7 * 86_400): string {
  const secure = process.env.APP_ENV === 'production' ? '; Secure' : ''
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

export function registerUserAccount(input: {
  name: string
  email: string
  password: string
  workspaceName?: string
  inviteToken?: string
}): {
  ok: true
  user: { id: string, email: string, name: string }
  teamId: string
  role: InfraRole
  sessionToken: string
  setCookie: string
} | { ok: false, status: number, error: string } {
  const email = input.email.trim().toLowerCase()
  const name = input.name.trim()
  if (!email || !email.includes('@'))
    return { ok: false, status: 400, error: 'Valid email address is required' }
  if (input.password.length < 10)
    return { ok: false, status: 400, error: 'Password must be at least 10 characters' }
  if (findAppUserByEmail(email))
    return { ok: false, status: 409, error: 'An account with this email already exists' }

  const now = new Date().toISOString()
  const userId = generateId('usr')
  insertAppUser({
    id: userId,
    email,
    name: name || email.split('@')[0]!,
    passwordHash: hashPassword(input.password),
    createdAt: now,
  })

  let teamId = ''
  let role: InfraRole = 'owner'

  if (input.inviteToken?.trim()) {
    const invite = consumeTeamInviteByTokenHash(hashApiToken(input.inviteToken.trim()))
    if (!invite) {
      return { ok: false, status: 400, error: 'Invitation token is invalid or has expired' }
    }
    teamId = invite.teamId
    role = invite.role
    upsertTeamMember({
      id: generateId('tm'),
      teamId,
      userId,
      email,
      role,
      joinedAt: now,
    })
  }
  else {
    const team = createTeamRecord({
      name: input.workspaceName?.trim() || `${name || email.split('@')[0]} Workspace`,
      createdBy: userId,
      ownerEmail: email,
    })
    teamId = team.id
    role = 'owner'
  }

  const rawSession = generateOpaqueToken('ihq_sess')
  insertAppSession({
    id: generateId('sess'),
    userId,
    teamId,
    tokenHash: hashApiToken(rawSession),
    expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    createdAt: now,
  })

  recordAuditLog({
    teamId,
    actor: email,
    role,
    action: 'auth.registered',
    targetType: 'user',
    targetId: userId,
    metadata: { invited: Boolean(input.inviteToken) },
  })
  void import('./SelfTelemetryService').then(({ sendViaCommsHq, trackOwnUsageEvent }) => {
    void trackOwnUsageEvent('auth.registered', { invited: Boolean(input.inviteToken) }, { teamId })
    void sendViaCommsHq({
      to: email,
      subject: 'Welcome to InfraHQ',
      text: `Your InfraHQ workspace (${teamId}) is ready. Sign in to connect clouds, provision HQ Suite services, and deploy.`,
    })
  })

  return {
    ok: true,
    user: { id: userId, email, name: name || email.split('@')[0]! },
    teamId,
    role,
    sessionToken: rawSession,
    setCookie: buildSessionSetCookieHeader(rawSession),
  }
}

export function authenticateUser(input: {
  email: string
  password: string
  teamId?: string
}): {
  ok: true
  user: { id: string, email: string, name: string }
  teamId: string
  role: InfraRole
  sessionToken: string
  setCookie: string
} | { ok: false, status: number, error: string } {
  const email = input.email.trim().toLowerCase()
  const user = findAppUserByEmail(email)
  if (!user || !verifyPassword(input.password, user.passwordHash)) {
    return { ok: false, status: 401, error: 'Invalid email or password' }
  }

  const targetTeam = input.teamId || 'team-default'
  const membership = findTeamMember(targetTeam, user.id, user.email)
  const teamId = membership ? membership.teamId : `team-${user.id}`
  const baseRole: InfraRole = membership ? membership.role : 'owner'
  const jitRole = getActiveJitRole(teamId, user.email)
  const effectiveRole: InfraRole = jitRole || baseRole

  const rawSession = generateOpaqueToken('ihq_sess')
  insertAppSession({
    id: generateId('sess'),
    userId: user.id,
    teamId,
    tokenHash: hashApiToken(rawSession),
    expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    createdAt: new Date().toISOString(),
  })

  recordAuditLog({
    teamId,
    actor: user.email,
    role: effectiveRole,
    action: 'auth.login',
    targetType: 'user',
    targetId: user.id,
    metadata: { jitElevated: Boolean(jitRole) },
  })

  return {
    ok: true,
    user: { id: user.id, email: user.email, name: user.name },
    teamId,
    role: effectiveRole,
    sessionToken: rawSession,
    setCookie: buildSessionSetCookieHeader(rawSession),
  }
}

export function resolveSessionCookieAuth(cookieHeader: string): {
  sessionId: string
  userId: string
  email: string
  name: string
  teamId: string
  role: InfraRole
  stepUpRecent: boolean
} | null {
  const rawToken = extractSessionCookie(cookieHeader)
  if (!rawToken)
    return null
  const session = findAppSessionByTokenHash(hashApiToken(rawToken))
  if (!session || Date.parse(session.expiresAt) < Date.now())
    return null
  const user = findAppUserById(session.userId)
  if (!user)
    return null
  const membership = findTeamMember(session.teamId, user.id, user.email)
  const baseRole: InfraRole = membership ? membership.role : 'viewer'
  const jitRole = getActiveJitRole(session.teamId, user.email)
  const stepUpRecent = Boolean(session.stepUpVerifiedAt && (Date.now() - Date.parse(session.stepUpVerifiedAt) < 5 * 60_000))
  return {
    sessionId: session.id,
    userId: user.id,
    email: user.email,
    name: user.name,
    teamId: session.teamId,
    role: jitRole || baseRole,
    stepUpRecent,
  }
}

export function logoutSessionCookie(cookieHeader: string): string {
  const rawToken = extractSessionCookie(cookieHeader)
  if (rawToken)
    deleteAppSessionByTokenHash(hashApiToken(rawToken))
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
}

/**
 * Generates a WebAuthn Passkey authentication/registration challenge (5-minute TTL),
 * persisted in SQLite/Postgres so multi-node deployments and restarts preserve challenges (#939).
 */
export function issuePasskeyChallenge(email?: string): { challengeId: string, challenge: string, rpId: string, timeoutMs: number } {
  const challengeId = generateId('pkc')
  const challenge = crypto.randomBytes(32).toString('base64url')
  const expiresAt = Date.now() + 5 * 60_000
  setOverride(PASSKEY_CHALLENGE_NS, challengeId, JSON.stringify({ challenge, email, expiresAt }), 'global')
  return { challengeId, challenge, rpId: 'infrahq.org', timeoutMs: 300_000 }
}

export function consumePasskeyChallenge(challengeId: string): { ok: true, challenge: string, email?: string } | { ok: false, error: string } {
  const raw = getOverrideValue(PASSKEY_CHALLENGE_NS, challengeId, 'global')
  if (!raw)
    return { ok: false, error: 'Passkey challenge not found or already consumed' }
  deleteOverride(PASSKEY_CHALLENGE_NS, challengeId, 'global')
  try {
    const parsed = JSON.parse(raw) as { challenge: string, email?: string, expiresAt: number }
    if (Date.now() > parsed.expiresAt)
      return { ok: false, error: 'Passkey challenge has expired' }
    return { ok: true, challenge: parsed.challenge, email: parsed.email }
  }
  catch {
    return { ok: false, error: 'Corrupted passkey challenge' }
  }
}

export function purgeExpiredPasskeyChallenges(nowMs = Date.now()): number {
  const map = getOverrideMap(PASSKEY_CHALLENGE_NS, 'global')
  let purged = 0
  for (const [id, raw] of map.entries()) {
    try {
      const parsed = JSON.parse(raw) as { expiresAt: number }
      if (nowMs > parsed.expiresAt) {
        deleteOverride(PASSKEY_CHALLENGE_NS, id, 'global')
        purged++
      }
    }
    catch {
      deleteOverride(PASSKEY_CHALLENGE_NS, id, 'global')
      purged++
    }
  }
  return purged
}

/**
 * RFC 6238 HMAC-SHA1 6-digit TOTP verification (+/- 1 30s time step window).
 */
export function computeTotpCode(secretBytes: Buffer, stepOffset = 0, nowMs = Date.now()): string {
  const counter = Math.floor(nowMs / 30_000) + stepOffset
  const buf = Buffer.alloc(8)
  buf.writeBigUInt64BE(BigInt(counter))
  const hmac = crypto.createHmac('sha1', secretBytes).update(buf).digest()
  const offset = hmac[hmac.length - 1]! & 0x0F
  const bin = ((hmac[offset]! & 0x7F) << 24)
    | ((hmac[offset + 1]! & 0xFF) << 16)
    | ((hmac[offset + 2]! & 0xFF) << 8)
    | (hmac[offset + 3]! & 0xFF)
  return String(bin % 1_000_000).padStart(6, '0')
}

export function verifyTotpCode(secretHex: string, code: string, nowMs = Date.now()): boolean {
  const clean = code.replace(/\s+/g, '')
  if (!/^\d{6}$/.test(clean))
    return false
  const secretBytes = Buffer.from(secretHex, 'hex')
  for (const offset of [-1, 0, 1]) {
    if (computeTotpCode(secretBytes, offset, nowMs) === clean)
      return true
  }
  return false
}

export function verifySessionStepUp(sessionId: string): void {
  markSessionStepUpVerified(sessionId)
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
