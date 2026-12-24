/**
 * Real Preview Deployment Protection Forward-Auth (`#311`) and
 * Deployment Skew Protection (`#316`) for zero-ChunkLoadError atomic swaps.
 */
import * as crypto from 'node:crypto'
import { ipInRanges, isValidCidr } from '../Support/client-ip'
import { signingKey } from '../Support/crypto'
import { getDeployment, getEnvironment, getOverrideValue, listDeployments, setOverride } from '../Support/state-store'

export function signPreviewUnlockToken(environmentId: string, subject: string, ttlSeconds = 14_400): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds
  const payload = Buffer.from(JSON.stringify({ envId: environmentId, sub: subject, exp })).toString('base64url')
  const sig = crypto.createHmac('sha256', signingKey('preview-unlock')).update(payload).digest('base64url')
  return `${payload}.${sig}`
}

export function verifyPreviewUnlockToken(token: string, expectedEnvId: string): { ok: true, sub: string } | { ok: false, error: string } {
  const [payload, sig] = token.trim().split('.')
  if (!payload || !sig)
    return { ok: false, error: 'Malformed preview unlock token' }
  const expected = crypto.createHmac('sha256', signingKey('preview-unlock')).update(payload).digest('base64url')
  const a = Buffer.from(sig, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b))
    return { ok: false, error: 'Invalid preview token signature' }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { envId?: string, sub?: string, exp?: number }
    if (parsed.envId !== expectedEnvId)
      return { ok: false, error: 'Token scoped to different preview environment' }
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000))
      return { ok: false, error: 'Preview unlock token expired' }
    return { ok: true, sub: parsed.sub || 'preview-visitor' }
  }
  catch {
    return { ok: false, error: 'Corrupt preview unlock payload' }
  }
}

/** The addresses and ranges an environment lets in. An empty list lets nobody in. */
export function getPreviewAllowedIps(environmentId: string, teamId: string): string[] {
  const raw = getOverrideValue('preview_allowed_ips', environmentId, teamId)
  return raw ? JSON.parse(raw) as string[] : []
}

export function setPreviewAllowedIps(environmentId: string, teamId: string, entries: string[]): { ok: true, allowedIps: string[] } | { ok: false, error: string } {
  const allowedIps = [...new Set(entries.map(entry => entry.trim()).filter(Boolean))]
  const invalid = allowedIps.find(entry => !isValidCidr(entry))
  if (invalid)
    return { ok: false, error: `"${invalid}" is not an IP address or CIDR range.` }
  setOverride('preview_allowed_ips', environmentId, JSON.stringify(allowedIps), teamId)
  return { ok: true, allowedIps }
}

export function evaluatePreviewForwardAuth(input: {
  environmentId: string
  teamId: string
  unlockToken?: string
  authenticatedTeamId?: string
  clientIp?: string
  allowedIps?: string[]
}): { allowed: boolean, status: number, reason: string, user?: string } {
  const env = getEnvironment(input.environmentId, input.teamId)
  if (!env)
    return { allowed: false, status: 404, reason: 'Preview environment not found' }

  if (env.protectionMode === 'none')
    return { allowed: true, status: 200, reason: 'public-preview' }

  if (env.protectionMode === 'team-sso') {
    if (input.authenticatedTeamId === env.teamId)
      return { allowed: true, status: 200, reason: 'team-sso-verified', user: 'team-member' }
    if (input.unlockToken) {
      const check = verifyPreviewUnlockToken(input.unlockToken, env.id)
      if (check.ok)
        return { allowed: true, status: 200, reason: 'preview-token-verified', user: check.sub }
    }
    return { allowed: false, status: 401, reason: 'Team SSO login required to view this preview environment' }
  }

  if (env.protectionMode === 'password') {
    if (input.unlockToken) {
      const check = verifyPreviewUnlockToken(input.unlockToken, env.id)
      if (check.ok)
        return { allowed: true, status: 200, reason: 'password-token-verified', user: check.sub }
    }
    return { allowed: false, status: 401, reason: 'Preview password unlock required' }
  }

  // ip-allowlist
  const ip = (input.clientIp || '').trim()
  if (ipInRanges(ip, input.allowedIps ?? getPreviewAllowedIps(env.id, env.teamId)))
    return { allowed: true, status: 200, reason: 'ip-allowlist-matched' }
  return { allowed: false, status: 403, reason: `Client IP ${ip || 'unknown'} is not in preview allowlist` }
}

/**
 * Deployment Skew Protection (`#316`): resolves whether an incoming request carrying
 * `X-InfraHQ-Deployment-Id` should be pinned to its prior immutable release within the
 * grace window (default 30 min) so mid-session SPA chunks never 404 during atomic swaps.
 */
export function resolveSkewPinnedDeployment(input: {
  projectId: string
  teamId: string
  requestedDeploymentId?: string
  graceWindowMinutes?: number
}): {
  deploymentId: string
  pinned: boolean
  skewFallbackReason?: string
  headers: Record<string, string>
} {
  const graceMs = (input.graceWindowMinutes ?? 30) * 60_000
  const recent = listDeployments(input.teamId, input.projectId, 10)
  const active = recent.find(d => d.status === 'live') ?? recent[0]

  if (input.requestedDeploymentId) {
    const requested = getDeployment(input.requestedDeploymentId, input.teamId)
    if (requested && requested.projectId === input.projectId) {
      const ageMs = Date.now() - Date.parse(requested.createdAt)
      if (requested.id === active?.id || ageMs <= graceMs) {
        return {
          deploymentId: requested.id,
          pinned: true,
          headers: {
            'x-infrahq-deployment-id': requested.id,
            'x-infrahq-skew-protection': 'pinned',
          },
        }
      }
      return {
        deploymentId: active?.id || requested.id,
        pinned: false,
        skewFallbackReason: 'Requested deployment exceeded skew grace window; routed to active release',
        headers: {
          'x-infrahq-deployment-id': active?.id || requested.id,
          'x-infrahq-skew-protection': 'expired-fallback',
        },
      }
    }
  }

  const chosenId = active?.id || 'none'
  return {
    deploymentId: chosenId,
    pinned: false,
    headers: {
      'x-infrahq-deployment-id': chosenId,
      'x-infrahq-skew-protection': 'active',
    },
  }
}
