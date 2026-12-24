/**
 * Lets a CI job deploy without a stored key.
 *
 * GitHub and GitLab sign a token that says which repository and branch a job
 * runs for. A project that trusts its own repository swaps that token for an
 * InfraHQ one that lasts fifteen minutes and works for that project alone.
 */
import type { AuthContext } from '../Support/team-permissions'
import type { Claims } from '../Support/jwt'
import { generateId, generateOpaqueToken, hashApiToken } from '../Support/crypto'
import { checkToken, KeyCache, readToken } from '../Support/jwt'
import { getProject, insertApiToken, listProjectsOfEveryTeam, recordAuditLog } from '../Support/state-store'
import { PersistentCompatStore } from './Compat/CompatStore'
import { repositoryKey } from './GitWebhookService'

export interface OidcTrust {
  enabled: boolean
  /** Only jobs on these branches may deploy. */
  branches: string[]
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

const ISSUERS: Record<string, { keys: string, host: string, repository: string }> = {
  'https://token.actions.githubusercontent.com': { keys: 'https://token.actions.githubusercontent.com/.well-known/jwks', host: 'github.com', repository: 'repository' },
  'https://gitlab.com': { keys: 'https://gitlab.com/oauth/discovery/keys', host: 'gitlab.com', repository: 'project_path' },
}
const TOKEN_MINUTES = 15
const TOKEN_SCOPES = ['deployments.create', 'deployments.view', 'inventory.view']

const trusts = new PersistentCompatStore<OidcTrust>('oidc:trust')
let fetchKeys: Fetch = (url, init) => fetch(url, init)
const keys = new KeyCache(url => fetchKeys(url, { signal: AbortSignal.timeout(5000) }))

/** For tests: answer for the providers. Null goes back to asking them. */
export function setOidcKeySource(source: Fetch | null): void {
  fetchKeys = source ?? ((url, init) => fetch(url, init))
  keys.clear()
}

/** Who a token must be meant for: this installation, so one made for another does not work here. */
export function oidcAudience(): string {
  try {
    return new URL(process.env.APP_URL || 'https://infrahq.org').host
  }
  catch {
    return 'infrahq.org'
  }
}

export function getOidcTrust(projectId: string, teamId: string): OidcTrust | null {
  const project = getProject(projectId, teamId)
  return project && (trusts.get(project.id, teamId) ?? { enabled: false, branches: [project.defaultBranch || 'main'] })
}

export function setOidcTrust(projectId: string, input: { enabled: boolean, branches?: string[] }, ctx: AuthContext): { ok: true, trust: OidcTrust } | { ok: false, status: number, error: string } {
  const project = getProject(projectId, ctx.teamId)
  if (!project)
    return { ok: false, status: 404, error: 'Project not found' }
  const repository = repositoryKey(project.repoUrl)
  if (input.enabled && !Object.values(ISSUERS).some(issuer => repository?.startsWith(`${issuer.host}/`)))
    return { ok: false, status: 422, error: 'CI sign-in needs a repository on github.com or gitlab.com.' }
  const branches = (input.branches ?? []).map(branch => String(branch).trim()).filter(Boolean)
  const trust: OidcTrust = { enabled: input.enabled, branches: branches.length ? [...new Set(branches)] : [project.defaultBranch || 'main'] }
  trusts.set(project.id, trust, ctx.teamId)
  recordAuditLog({ teamId: ctx.teamId, actor: ctx.actorEmail, role: ctx.role, action: trust.enabled ? 'project.ci_trusted' : 'project.ci_untrusted', targetType: 'project', targetId: project.id, metadata: { repository, branches: trust.branches } })
  return { ok: true, trust }
}

export async function verifyWorkloadToken(jwt: string): Promise<{ ok: true, issuer: string, claims: Claims } | { ok: false, error: string }> {
  const token = readToken(jwt)
  if (!token)
    return { ok: false, error: 'This is not an OIDC token.' }
  const issuer = String(token.claims.iss ?? '')
  if (!Object.hasOwn(ISSUERS, issuer))
    return { ok: false, error: 'The token comes from an issuer InfraHQ does not trust.' }
  const error = await checkToken(token, { keys, keysUrl: ISSUERS[issuer]!.keys, audience: oidcAudience(), algorithms: ['RS256'] })
  return error ? { ok: false, error } : { ok: true, issuer, claims: token.claims }
}

/** The branch a job runs for, or null for a tag or a pull request. */
function branchOf(issuer: string, claims: Claims): string | null {
  const ref = String(claims.ref ?? '')
  if (issuer === 'https://gitlab.com')
    return claims.ref_type === 'branch' && claims.pipeline_source !== 'merge_request_event' ? ref : null
  // `pull_request_target` names the base branch while it runs for somebody's fork.
  return ref.startsWith('refs/heads/') && !String(claims.event_name ?? '').startsWith('pull_request') ? ref.slice('refs/heads/'.length) : null
}

export async function exchangeWorkloadToken(jwt: string, projectName?: string): Promise<
  | { ok: true, token: string, expiresAt: string, scopes: string[], project: string }
  | { ok: false, status: number, error: string }
> {
  const verified = await verifyWorkloadToken(jwt)
  if (!verified.ok)
    return { ...verified, status: 401 }
  const { issuer, claims } = verified
  const { host, repository: claim } = ISSUERS[issuer]!
  const repository = repositoryKey(`https://${host}/${String(claims[claim] ?? '')}`)
  const branch = branchOf(issuer, claims)
  const matches = listProjectsOfEveryTeam().filter((project) => {
    const trust = trusts.get(project.id, project.teamId)
    return repository && branch && trust?.enabled && trust.branches.includes(branch) && repositoryKey(project.repoUrl) === repository
  })
  const named = projectName ? matches.filter(project => project.id === projectName || project.slug === projectName) : matches
  if (named.length === 0)
    return { ok: false, status: 403, error: `No project trusts ${repository ?? 'this repository'}${branch ? ` on ${branch}` : ' outside a branch'}. Turn on CI sign-in for the project first.` }
  if (named.length > 1)
    return { ok: false, status: 409, error: 'Several projects trust this repository. Name one by its id as `project`.' }

  const project = named[0]!
  const token = generateOpaqueToken('ihq_oidc')
  const expiresAt = new Date(Date.now() + TOKEN_MINUTES * 60_000).toISOString()
  const id = generateId('tok-oidc')
  insertApiToken({
    id,
    teamId: project.teamId,
    label: `CI: ${repository}@${branch}`,
    tokenHash: hashApiToken(token),
    role: 'operator',
    scopes: TOKEN_SCOPES,
    allowedProjects: [project.id],
    expiresAt,
    createdAt: new Date().toISOString(),
  })
  recordAuditLog({ teamId: project.teamId, actor: `CI: ${repository}@${branch}`, role: 'operator', action: 'auth.oidc.exchanged', targetType: 'project', targetId: project.id, metadata: { issuer, repository, branch, subject: String(claims.sub ?? ''), run: String(claims.run_id ?? claims.pipeline_id ?? ''), tokenId: id, expiresAt } })
  return { ok: true, token, expiresAt, scopes: TOKEN_SCOPES, project: project.id }
}
