/**
 * Native Stacks team RBAC helpers backed by config/infrahq.ts `teamPermissions`.
 * Provides both Stacks route middleware strings (`teamCan`) and strict runtime
 * request authorization + tenant (`teamId`) isolation guards for API actions.
 */
import * as crypto from 'node:crypto'
import infrahqConfig from '../../config/infrahq'
import { resolveSessionCookieAuth } from '../Services/AuthSessionService'
import { hashApiToken } from './crypto'
import { findApiTokenByHash, findTeamMember, touchApiTokenLastUsed } from './state-store'

export type InfraPermission = keyof typeof infrahqConfig.teamPermissions
export type InfraRole = 'owner' | 'admin' | 'operator' | 'viewer'

export interface AuthContext {
  authenticated: boolean
  userId: string
  actorEmail: string
  teamId: string
  role: InfraRole
  authMethod: 'session' | 'api-token' | 'oidc' | 'local-dev'
  scopes: string[]
  allowedProjects?: string[]
  allowedCidrs?: string[]
}

export const FINE_GRAINED_TOKEN_SCOPES = [
  '*',
  'deploys:read',
  'deploys:write',
  'vapor:read',
  'vapor:deploy',
  'cloud:read',
  'cloud:write',
  'forge:read',
  'forge:write',
  'vercel:write',
  'netlify:write',
  'secrets:read',
  'secrets:write',
  'servers:ssh',
  'billing:read',
  'audit:read',
] as const

export function hasTokenScope(ctx: AuthContext, requiredScope?: string): boolean {
  if (!requiredScope)
    return true
  if (ctx.scopes.includes('*'))
    return true
  if (ctx.scopes.includes(requiredScope))
    return true
  const prefix = requiredScope.split(':')[0]
  return Boolean(prefix && ctx.scopes.includes(`${prefix}:*`))
}

function ipMatchesAllowedCidrs(clientIp: string, allowedCidrs: string[]): boolean {
  if (!allowedCidrs.length)
    return true
  const ip = clientIp.trim()
  if (!ip)
    return false
  for (const cidr of allowedCidrs) {
    const clean = cidr.trim()
    if (!clean)
      continue
    if (clean === '0.0.0.0/0' || clean === '::/0' || clean === ip)
      return true
    if (clean.includes('/')) {
      const [base, maskStr] = clean.split('/')
      const mask = Number(maskStr)
      const ipParts = ip.split('.').map(Number)
      const baseParts = (base || '').split('.').map(Number)
      if (ipParts.length === 4 && baseParts.length === 4 && mask >= 0 && mask <= 32) {
        const ipInt = ((ipParts[0]! << 24) | (ipParts[1]! << 16) | (ipParts[2]! << 8) | ipParts[3]!) >>> 0
        const baseInt = ((baseParts[0]! << 24) | (baseParts[1]! << 16) | (baseParts[2]! << 8) | baseParts[3]!) >>> 0
        const maskInt = mask === 0 ? 0 : (~0 << (32 - mask)) >>> 0
        if ((ipInt & maskInt) === (baseInt & maskInt))
          return true
      }
    }
  }
  return false
}

export const ROLE_RANK: Record<InfraRole, number> = {
  viewer: 1,
  operator: 2,
  admin: 3,
  owner: 4,
}

const VALID_ROLES = new Set<InfraRole>(['owner', 'admin', 'operator', 'viewer'])
const LOCAL_DEV_ENVS = new Set(['local', 'development', 'dev', 'test'])

export function rolesFor(permission: InfraPermission): readonly string[] {
  return infrahqConfig.teamPermissions[permission]
}

export function roleCan(role: string | null | undefined, permission: InfraPermission): boolean {
  return typeof role === 'string' && rolesFor(permission).includes(role)
}

export function isValidRole(role: string | null | undefined): role is InfraRole {
  return typeof role === 'string' && VALID_ROLES.has(role as InfraRole)
}

/**
 * Prevents privilege escalation when minting API tokens or inviting members:
 * callers may never grant a role higher than their own, nor scopes wider than their own.
 */
export function canIssueTokenWith(
  caller: AuthContext,
  requestedRole: string,
  requestedScopes: string[],
): { ok: true, role: InfraRole, scopes: string[] } | { ok: false, error: string } {
  const normalizedRole = requestedRole.toLowerCase() as InfraRole
  if (!isValidRole(normalizedRole)) {
    return { ok: false, error: `Invalid role "${requestedRole}". Allowed: owner, admin, operator, viewer.` }
  }

  if (ROLE_RANK[normalizedRole] > ROLE_RANK[caller.role]) {
    return {
      ok: false,
      error: `Privilege escalation blocked: role "${caller.role}" cannot mint a "${normalizedRole}" token.`,
    }
  }

  const cleanScopes = requestedScopes.length ? requestedScopes.map(s => String(s).trim()).filter(Boolean) : ['*']
  if (!caller.scopes.includes('*')) {
    if (cleanScopes.includes('*')) {
      return { ok: false, error: 'Scoped token cannot mint a wildcard (*) token.' }
    }
    const disallowed = cleanScopes.filter(scope => !caller.scopes.includes(scope))
    if (disallowed.length) {
      return { ok: false, error: `Cannot mint token with scopes outside caller permissions: ${disallowed.join(', ')}` }
    }
  }

  return { ok: true, role: normalizedRole, scopes: cleanScopes }
}

/** Native Stacks route middleware enforcing team membership + role permission. */
export function teamCan(permission: InfraPermission): `team:${string}` {
  return `team:${rolesFor(permission).join(',')}`
}

export function readRequestHeader(request: any, name: string): string {
  if (!request)
    return ''
  if (typeof request.header === 'function')
    return String(request.header(name) || '').trim()
  if (request.headers && typeof request.headers.get === 'function')
    return String(request.headers.get(name) || '').trim()
  if (request.headers && typeof request.headers === 'object') {
    const key = Object.keys(request.headers).find(k => k.toLowerCase() === name.toLowerCase())
    return key ? String(request.headers[key] || '').trim() : ''
  }
  return ''
}

/**
 * Fail-closed auth policy:
 * - Explicit `INFRAHQ_REQUIRE_AUTH=1` always requires auth.
 * - Explicit `INFRAHQ_REQUIRE_AUTH=0` disables strict mode in local dev/test.
 * - Otherwise, auth is STRICT (fail-closed) UNLESS `APP_ENV` or `NODE_ENV` is
 *   explicitly one of `local`, `development`, `dev`, or `test`.
 */
export function isStrictAuthMode(): boolean {
  if (process.env.INFRAHQ_REQUIRE_AUTH === '1')
    return true
  if (process.env.INFRAHQ_REQUIRE_AUTH === '0')
    return false
  const appEnv = (process.env.APP_ENV || '').trim().toLowerCase()
  const nodeEnv = (process.env.NODE_ENV || '').trim().toLowerCase()
  if (appEnv === 'production' || appEnv === 'prod' || nodeEnv === 'production' || nodeEnv === 'prod')
    return true
  if (LOCAL_DEV_ENVS.has(appEnv) || LOCAL_DEV_ENVS.has(nodeEnv))
    return false
  // Neither APP_ENV nor NODE_ENV explicitly set to local/dev/test -> fail CLOSED!
  return true
}

/**
 * Verify a signed OIDC workload identity token (e.g. GitHub Actions / GitLab CI)
 * exchanged via HS256 shared test key or configured OIDC issuer audience check.
 */
export function verifyOidcWorkloadJwt(
  jwt: string,
  expectedAudience = 'infrahq.org',
  hmacSecret = process.env.INFRAHQ_OIDC_SIGNING_SECRET || process.env.APP_KEY || '',
): {
  ok: true
  claims: { iss: string, sub: string, aud: string, repository?: string, ref?: string, exp: number }
} | { ok: false, error: string } {
  const parts = jwt.trim().split('.')
  if (parts.length !== 3)
    return { ok: false, error: 'Malformed OIDC JWT' }

  const [hdrB64, payloadB64, sigB64] = parts as [string, string, string]
  let header: { alg?: string }
  let payload: Record<string, any>
  try {
    header = JSON.parse(Buffer.from(hdrB64, 'base64url').toString('utf8'))
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'))
  }
  catch {
    return { ok: false, error: 'Unable to decode OIDC JWT payload' }
  }

  const allowedIssuers = new Set([
    'https://token.actions.githubusercontent.com',
    'https://gitlab.com',
    'https://hqorgs.com',
  ])
  if (!payload.iss || !allowedIssuers.has(String(payload.iss))) {
    return { ok: false, error: `Untrusted OIDC issuer: ${payload.iss || 'missing'}` }
  }

  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
  if (!aud.includes(expectedAudience)) {
    return { ok: false, error: `OIDC audience mismatch (expected ${expectedAudience})` }
  }

  const nowSec = Math.floor(Date.now() / 1000)
  if (!payload.exp || Number(payload.exp) < nowSec) {
    return { ok: false, error: 'OIDC workload token has expired' }
  }

  if (header.alg === 'HS256') {
    if (!hmacSecret)
      return { ok: false, error: 'OIDC verification key not configured' }
    const expectedSig = crypto.createHmac('sha256', hmacSecret).update(`${hdrB64}.${payloadB64}`).digest('base64url')
    const a = Buffer.from(sigB64, 'utf8')
    const b = Buffer.from(expectedSig, 'utf8')
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, error: 'Invalid OIDC token signature' }
    }
  }
  else {
    return { ok: false, error: `Unsupported OIDC signing algorithm "${header.alg || 'none'}"` }
  }

  return {
    ok: true,
    claims: {
      iss: String(payload.iss),
      sub: String(payload.sub || 'workload'),
      aud: expectedAudience,
      repository: payload.repository ? String(payload.repository) : undefined,
      ref: payload.ref ? String(payload.ref) : undefined,
      exp: Number(payload.exp),
    },
  }
}

/**
 * Resolve the authenticated actor, active teamId, and role from a Stacks request.
 * Checks:
 *   1. Bearer or X-InfraHQ-Key personal/service API token stored as SHA-256 hash
 *   2. Stacks authenticated session user attached by auth middleware, verified against `team_members`
 *   3. In explicit local/dev/test mode only, supports dev cockpit headers or default workspace owner
 */
export function resolveAuthContext(request: any): AuthContext | null {
  // 1. Bearer or API token auth
  const authHeader = readRequestHeader(request, 'authorization')
  const rawToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : readRequestHeader(request, 'x-infrahq-key')

  if (rawToken) {
    const record = findApiTokenByHash(hashApiToken(rawToken))
    if (!record || record.revokedAt)
      return null
    if (record.expiresAt && Date.parse(record.expiresAt) < Date.now())
      return null
    touchApiTokenLastUsed(record.id)
    const role = isValidRole(record.role) ? record.role : 'viewer'
    return {
      authenticated: true,
      userId: `token:${record.id}`,
      actorEmail: record.label,
      teamId: record.teamId,
      role,
      authMethod: 'api-token',
      scopes: record.scopes,
      allowedProjects: record.allowedProjects || [],
      allowedCidrs: record.allowedCidrs || [],
    }
  }

  // 2a. InfraHQ signed HttpOnly session cookie (`ihq_session`)
  const cookieHeader = readRequestHeader(request, 'cookie')
  if (cookieHeader) {
    const sess = resolveSessionCookieAuth(cookieHeader)
    if (sess) {
      return {
        authenticated: true,
        userId: sess.userId,
        actorEmail: sess.email,
        teamId: sess.teamId,
        role: sess.role,
        authMethod: 'session',
        scopes: ['*'],
      }
    }
  }

  // 2b. Stacks session user attached by auth middleware
  const sessionUser = request?._authenticatedUser ?? (typeof request?.user === 'object' ? request.user : null)
  if (sessionUser && sessionUser.id) {
    const requestedTeamId = readRequestHeader(request, 'x-infrahq-team') || String(sessionUser.teamId || sessionUser.team_id || '')
    const userId = String(sessionUser.id)
    const email = String(sessionUser.email || `user-${userId}@infrahq.local`)

    // Verify membership against team_members table when a team is specified
    if (requestedTeamId) {
      const membership = findTeamMember(requestedTeamId, userId, email)
      if (membership) {
        return {
          authenticated: true,
          userId,
          actorEmail: email,
          teamId: membership.teamId,
          role: isValidRole(membership.role) ? membership.role : 'viewer',
          authMethod: 'session',
          scopes: ['*'],
        }
      }
      // If session explicitly requested a team they do not belong to, deny access (fail closed)
      if (readRequestHeader(request, 'x-infrahq-team')) {
        return null
      }
    }

    const rawRole = String(sessionUser.teamRole || sessionUser.role || 'viewer').toLowerCase()
    const role: InfraRole = isValidRole(rawRole) ? rawRole : 'viewer'
    return {
      authenticated: true,
      userId,
      actorEmail: email,
      teamId: requestedTeamId || `team-${userId}`,
      role,
      authMethod: 'session',
      scopes: ['*'],
    }
  }

  // 3. Production / unset env fails CLOSED when neither session nor API token is present
  if (isStrictAuthMode())
    return null

  // 4. Local development / test sandbox defaults (supports explicit role/team headers for RBAC tests)
  const hdrRole = readRequestHeader(request, 'x-infrahq-role').toLowerCase()
  const hdrTeam = readRequestHeader(request, 'x-infrahq-team')
  const hdrActor = readRequestHeader(request, 'x-infrahq-actor')
  const role: InfraRole = isValidRole(hdrRole) ? hdrRole : 'owner'
  return {
    authenticated: true,
    userId: 'local-user',
    actorEmail: hdrActor || 'chris@infrahq.org',
    teamId: hdrTeam || 'team-default',
    role,
    authMethod: 'local-dev',
    scopes: ['*'],
  }
}

export function authorizeRequest(
  request: any,
  permission: InfraPermission,
  options?: { requiredScope?: string, projectId?: string },
): { ok: true, ctx: AuthContext } | { ok: false, status: 401 | 403, error: string } {
  const ctx = resolveAuthContext(request)
  if (!ctx || !ctx.authenticated) {
    return {
      ok: false,
      status: 401,
      error: 'Authentication required. Sign in or provide a valid Bearer API token.',
    }
  }

  if (ctx.allowedCidrs && ctx.allowedCidrs.length > 0) {
    const clientIp = (readRequestHeader(request, 'x-forwarded-for').split(',')[0] || readRequestHeader(request, 'x-real-ip') || '').trim()
    if (!ipMatchesAllowedCidrs(clientIp, ctx.allowedCidrs)) {
      return {
        ok: false,
        status: 403,
        error: `Forbidden: request IP "${clientIp || 'unknown'}" is not in API token allowlist.`,
      }
    }
  }

  if (options?.projectId && ctx.allowedProjects && ctx.allowedProjects.length > 0 && !ctx.allowedProjects.includes(options.projectId)) {
    return {
      ok: false,
      status: 403,
      error: `Forbidden: API token is not permitted to access project "${options.projectId}".`,
    }
  }

  if (!roleCan(ctx.role, permission)) {
    return {
      ok: false,
      status: 403,
      error: `Forbidden: role "${ctx.role}" lacks "${permission}" (requires ${teamCan(permission)})`,
    }
  }

  if (options?.requiredScope && !hasTokenScope(ctx, options.requiredScope) && !ctx.scopes.includes(permission)) {
    return {
      ok: false,
      status: 403,
      error: `Forbidden: API token lacks required scope "${options.requiredScope}"`,
    }
  }

  if (!options?.requiredScope && !ctx.scopes.includes('*') && !ctx.scopes.includes(permission)) {
    return {
      ok: false,
      status: 403,
      error: `Forbidden: API token lacks required scope "${permission}"`,
    }
  }

  return { ok: true, ctx }
}
