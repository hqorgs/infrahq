import type { AuthContext, InfraRole } from '../Support/team-permissions'
import { isValidCidr } from '../Support/client-ip'
import { generateId, generateOpaqueToken, hashApiToken } from '../Support/crypto'
import { getProject, insertApiToken, recordAuditLog, revokeApiToken } from '../Support/state-store'
import { canIssueTokenWith } from '../Support/team-permissions'

const MAX_DAYS = 90

export interface ApiTokenInput {
  label?: string
  role?: string
  scopes?: string[]
  allowedProjects?: string[]
  allowedCidrs?: string[]
  expiryDays?: number
  /** What the token starts with, for people to recognize it by. */
  prefix?: string
  /** Which sign-in made it, for the audit log. */
  via?: string
}

type IssuedApiToken =
  | { ok: true, id: string, token: string, role: InfraRole, scopes: string[], allowedProjects: string[], allowedCidrs: string[], expiresAt: string }
  | { ok: false, status: number, error: string }

/** Creates an API token that can do no more, and lasts no longer, than whoever asks for it. */
export function issueApiToken(ctx: AuthContext, input: ApiTokenInput): IssuedApiToken {
  const grant = canIssueTokenWith(ctx, input.role || 'operator', input.scopes?.length ? input.scopes : ctx.scopes)
  if (!grant.ok)
    return { ok: false, status: 403, error: grant.error }

  const cidrs = clean(input.allowedCidrs)
  const badCidr = cidrs.find(entry => !isValidCidr(entry))
  if (badCidr)
    return { ok: false, status: 400, error: `"${badCidr}" is not an IP address or CIDR range.` }
  const projects: string[] = []
  for (const name of clean(input.allowedProjects)) {
    const project = getProject(name, ctx.teamId)
    if (!project)
      return { ok: false, status: 400, error: `There is no project "${name}" in this workspace.` }
    projects.push(project.id)
  }

  const allowedProjects = within(projects, ctx.allowedProjects)
  const allowedCidrs = within(cidrs, ctx.allowedCidrs)
  if (!allowedProjects || !allowedCidrs)
    return { ok: false, status: 403, error: 'A restricted token cannot create one that reaches further than itself.' }

  const days = Number(input.expiryDays ?? MAX_DAYS)
  const wanted = Date.now() + Math.min(MAX_DAYS, Math.max(1, Number.isFinite(days) ? days : MAX_DAYS)) * 86_400_000
  const expiresAt = new Date(Math.min(wanted, ctx.expiresAt ? Date.parse(ctx.expiresAt) : Infinity)).toISOString()

  const id = generateId('tok')
  const token = generateOpaqueToken(input.prefix ?? 'ihq_pat')
  insertApiToken({
    id,
    teamId: ctx.teamId,
    label: input.label?.trim() || 'CLI / MCP Token',
    tokenHash: hashApiToken(token),
    role: grant.role,
    scopes: grant.scopes,
    allowedProjects,
    allowedCidrs,
    expiresAt,
    createdAt: new Date().toISOString(),
  })
  recordAuditLog({ teamId: ctx.teamId, actor: ctx.actorEmail, role: ctx.role, action: 'token.created', targetType: 'api_token', targetId: id, metadata: { via: input.via, role: grant.role, scopes: grant.scopes, allowedProjects, allowedCidrs, expiresAt } })
  return { ok: true, id, token, role: grant.role, scopes: grant.scopes, allowedProjects, allowedCidrs, expiresAt }
}

export function revokeToken(ctx: AuthContext, id: string): boolean {
  if (!revokeApiToken(id, ctx.teamId))
    return false
  recordAuditLog({ teamId: ctx.teamId, actor: ctx.actorEmail, role: ctx.role, action: 'token.revoked', targetType: 'api_token', targetId: id, metadata: {} })
  return true
}

function clean(list: string[] | undefined): string[] {
  return [...new Set((list ?? []).map(entry => String(entry).trim()).filter(Boolean))]
}

/** What was asked for, limited to what the caller has. Asking for nothing takes the caller's own limits. */
function within(asked: string[], held: string[] | undefined): string[] | null {
  if (!held?.length)
    return asked
  if (!asked.length)
    return held
  return asked.every(entry => held.includes(entry)) ? asked : null
}
