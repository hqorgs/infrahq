/**
 * Tokens minted by a compatibility login (`vapor login` and friends).
 *
 * A login hands the caller a second credential, so that credential may never
 * do more, reach further, or live longer than the one it was asked for with.
 */
import type { AuthContext } from '../../Support/team-permissions'
import { generateId, generateOpaqueToken, hashApiToken } from '../../Support/crypto'
import { findApiTokenByHash, insertApiToken, listApiTokens, recordAuditLog } from '../../Support/state-store'
import { canIssueTokenWith } from '../../Support/team-permissions'

/** The lifetime /api/tokens gives a token when nobody asks for less. */
export const COMPAT_TOKEN_DAYS = 90

export type MintedCompatToken
  = | { ok: true, id: string, token: string, expiresAt: string }
    | { ok: false, status: 401 | 403, error: string }

/** Mint a token that inherits every limit of the caller's own credential. */
export function mintInheritedToken(ctx: AuthContext, options: { label: string, prefix: string, via: string }): MintedCompatToken {
  const allowed = canIssueTokenWith(ctx, ctx.role, ctx.scopes)
  if (!allowed.ok)
    return { ok: false, status: 403, error: allowed.error }

  let expires = Date.now() + COMPAT_TOKEN_DAYS * 86_400_000
  if (ctx.authMethod === 'api-token') {
    const own = listApiTokens(ctx.teamId).find(token => `token:${token.id}` === ctx.userId)
    // Without the caller's own record its expiry is unknown, and guessing could outlive it.
    if (!own || own.revokedAt)
      return { ok: false, status: 401, error: 'The API token used to sign in is no longer valid.' }
    if (own.expiresAt)
      expires = Math.min(expires, Date.parse(own.expiresAt))
  }

  const id = generateId('tok')
  const token = generateOpaqueToken(options.prefix)
  const expiresAt = new Date(expires).toISOString()
  insertApiToken({
    id,
    teamId: ctx.teamId,
    label: options.label,
    tokenHash: hashApiToken(token),
    role: allowed.role,
    scopes: allowed.scopes,
    allowedProjects: ctx.allowedProjects ?? [],
    allowedCidrs: ctx.allowedCidrs ?? [],
    expiresAt,
    createdAt: new Date().toISOString(),
  })
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'token.created',
    targetType: 'api_token',
    targetId: id,
    metadata: { via: options.via, role: allowed.role, scopes: allowed.scopes, allowedProjects: ctx.allowedProjects ?? [], allowedCidrs: ctx.allowedCidrs ?? [], expiresAt },
  })
  return { ok: true, id, token, expiresAt }
}

/** Whether a token someone already holds is live and belongs to this team. */
export function isLiveTeamToken(token: string, teamId: string): boolean {
  const record = findApiTokenByHash(hashApiToken(token))
  return Boolean(record
    && record.teamId === teamId
    && !record.revokedAt
    && !(record.expiresAt && Date.parse(record.expiresAt) < Date.now()))
}
