/**
 * Deploys what a Git provider says was pushed.
 *
 * An event names a repository and a branch. It deploys the projects connected
 * to exactly that repository, in the environments that follow exactly that
 * branch, and nothing else: a tag, a deleted branch, a ping, a comment or a
 * branch nobody deploys is acknowledged and ignored.
 */
import type { ProjectRecord } from '../Support/state-store'
import type { AuthContext } from '../Support/team-permissions'
import { createHash, timingSafeEqual } from 'node:crypto'
import { verifyGitHubSignature } from '../Support/crypto'
import { listEnvironments, listProjectsOfEveryTeam } from '../Support/state-store'
import { deploysOnPush, linkedSites } from './Compat/Forge/linked-deploys'
import { createOrUpdatePrPreview, teardownPrPreview, triggerDeployment } from './DeploymentEngineService'

export type GitHost = 'github' | 'gitlab' | 'bitbucket'

export interface GitWebhook {
  provider: GitHost
  rawBody: string
  /** The signature header, or GitLab's token header. */
  proof: string
  secret: string
  /** The event header. */
  event: string
}

export interface GitWebhookResult {
  ok: boolean
  status: number
  kind?: 'push.deploy' | 'preview.deploy' | 'preview.teardown' | 'ignored'
  reason?: string
  error?: string
  results?: Array<{ projectId: string, ok: boolean, deploymentId?: string, environmentId?: string, error?: string }>
}

type GitEvent =
  | { kind: 'push', repo: string, branch: string, sha: string, message?: string, author?: string }
  | { kind: 'preview', repo: string, prNumber: number, branch: string, sha: string, title?: string, author?: string }
  | { kind: 'closed', repo: string, prNumber: number, branch: string, sha: string, title?: string, author?: string }
  | { kind: 'ignored', reason: string }

const NO_COMMIT = /^0+$/
const HOSTS: Record<GitHost, string> = { github: 'github.com', gitlab: 'gitlab.com', bitbucket: 'bitbucket.org' }

function sameSecret(given: string, expected: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(given), digest(expected))
}

/** `host/owner/name`, from any way a repository is written down. Null when it names none. */
export function repositoryKey(url: string, host = ''): string | null {
  const value = url.trim().toLowerCase().replace(/\/+$/, '').replace(/\.git$/, '')
  const full = value.match(/^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:@]+\.[^/:@]+)(?::\d+)?[/:](.+)$/)
  if (full)
    return `${full[1]!.replace(/^www\./, '')}/${full[2]!.replace(/^\/+/, '')}`
  return host && /^[\w.-]+(?:\/[\w.-]+)+$/.test(value) ? `${host}/${value}` : null
}

function branchOfRef(ref: unknown): string | null {
  const value = String(ref ?? '')
  return value.startsWith('refs/heads/') ? value.slice('refs/heads/'.length) : null
}

function push(repo: string | null, ref: unknown, sha: unknown, deleted: boolean, message?: unknown, author?: unknown): GitEvent {
  const branch = branchOfRef(ref)
  if (!repo)
    return { kind: 'ignored', reason: 'The event names no repository.' }
  if (!branch)
    return { kind: 'ignored', reason: 'Only pushes to a branch deploy.' }
  if (deleted || !sha || NO_COMMIT.test(String(sha)))
    return { kind: 'ignored', reason: 'The branch was deleted.' }
  return { kind: 'push', repo, branch, sha: String(sha), message: message ? String(message) : undefined, author: author ? String(author) : undefined }
}

function readGitHub(event: string, p: any): GitEvent {
  const repo = repositoryKey(String(p.repository?.clone_url || p.repository?.html_url || p.repository?.full_name || ''), HOSTS.github)
  if (event === 'push')
    return push(repo, p.ref, p.after, p.deleted === true, p.head_commit?.message, p.pusher?.email || p.pusher?.name)
  if (event !== 'pull_request')
    return { kind: 'ignored', reason: `"${event}" events do not deploy.` }
  const pr = p.pull_request ?? {}
  // Code from a fork is a stranger's. It must not run with this project's secrets.
  if (p.action !== 'closed' && String(pr.head?.repo?.full_name ?? '').toLowerCase() !== String(p.repository?.full_name ?? '').toLowerCase())
    return { kind: 'ignored', reason: 'Pull requests from forks get no preview.' }
  return change(repo, p.action === 'closed' ? 'closed' : ['opened', 'reopened', 'synchronize'].includes(p.action) ? 'preview' : null, p.number ?? pr.number, pr.head?.ref, pr.head?.sha, pr.title, pr.user?.login)
}

function change(repo: string | null, kind: 'preview' | 'closed' | null, number: unknown, branch: unknown, sha: unknown, title?: unknown, author?: unknown): GitEvent {
  const prNumber = Number(number)
  if (!repo || !Number.isSafeInteger(prNumber) || prNumber <= 0)
    return { kind: 'ignored', reason: 'The event names no pull request.' }
  if (!kind)
    return { kind: 'ignored', reason: 'Nothing in the pull request\'s code changed.' }
  if (kind === 'preview' && (!branch || !sha))
    return { kind: 'ignored', reason: 'The event names no commit.' }
  return { kind, repo, prNumber, branch: String(branch ?? ''), sha: String(sha ?? ''), title: title ? String(title) : undefined, author: author ? String(author) : undefined }
}

function readGitLab(event: string, p: any): GitEvent {
  const repo = repositoryKey(String(p.project?.web_url || p.project?.path_with_namespace || ''), HOSTS.gitlab)
  if (event === 'Push Hook')
    return push(repo, p.ref, p.checkout_sha ?? p.after, false, p.commits?.at?.(-1)?.message, p.user_email || p.user_name)
  if (event !== 'Merge Request Hook')
    return { kind: 'ignored', reason: `"${event}" events do not deploy.` }
  const mr = p.object_attributes ?? {}
  if (mr.source_project_id !== undefined && mr.source_project_id !== mr.target_project_id && !['close', 'merge'].includes(mr.action))
    return { kind: 'ignored', reason: 'Merge requests from forks get no preview.' }
  // An update names the previous commit only when the code itself moved.
  const kind = ['close', 'merge'].includes(mr.action) ? 'closed' : ['open', 'reopen'].includes(mr.action) || (mr.action === 'update' && mr.oldrev) ? 'preview' : null
  return change(repo, kind, mr.iid, mr.source_branch, mr.last_commit?.id, mr.title, p.user?.username)
}

function readBitbucket(event: string, p: any): GitEvent {
  const repo = repositoryKey(String(p.repository?.links?.html?.href || p.repository?.full_name || ''), HOSTS.bitbucket)
  if (event === 'repo:push') {
    const moved = (p.push?.changes ?? []).find((c: any) => c.new?.type === 'branch')?.new
    return moved
      ? push(repo, `refs/heads/${moved.name}`, moved.target?.hash, false, moved.target?.message, p.actor?.nickname)
      : { kind: 'ignored', reason: 'No branch was moved.' }
  }
  const kind = ['pullrequest:fulfilled', 'pullrequest:rejected'].includes(event) ? 'closed' : ['pullrequest:created', 'pullrequest:updated'].includes(event) ? 'preview' : null
  if (!kind)
    return { kind: 'ignored', reason: `"${event}" events do not deploy.` }
  const pr = p.pullrequest ?? {}
  if (kind === 'preview' && pr.source?.repository?.full_name !== p.repository?.full_name)
    return { kind: 'ignored', reason: 'Pull requests from forks get no preview.' }
  return change(repo, kind, pr.id, pr.source?.branch?.name, pr.source?.commit?.hash, pr.title, p.actor?.nickname)
}

const READERS: Record<GitHost, (event: string, payload: any) => GitEvent> = { github: readGitHub, gitlab: readGitLab, bitbucket: readBitbucket }

/** Acts for the project's own team, and never as more than an operator of it. */
function actorFor(project: ProjectRecord, provider: GitHost): AuthContext {
  return {
    authenticated: true,
    userId: `webhook:${provider}`,
    actorEmail: `${provider}-webhook@infrahq.org`,
    teamId: project.teamId,
    role: 'operator',
    authMethod: 'api-token',
    scopes: ['*'],
  }
}

export function receiveGitWebhook(hook: GitWebhook): GitWebhookResult {
  if (!hook.secret)
    return { ok: false, status: 500, error: `The ${hook.provider} webhook secret is not configured on this server.` }
  const proven = hook.provider === 'gitlab' ? sameSecret(hook.proof, hook.secret) : verifyGitHubSignature(hook.rawBody, hook.proof, hook.secret)
  if (!proven)
    return { ok: false, status: 401, error: 'The webhook signature does not match.' }

  let payload: unknown
  try {
    payload = JSON.parse(hook.rawBody)
  }
  catch {
    return { ok: false, status: 400, error: 'The webhook body is not JSON.' }
  }
  const event: GitEvent = payload && typeof payload === 'object' ? READERS[hook.provider](hook.event, payload) : { kind: 'ignored', reason: 'The event is empty.' }
  if (event.kind === 'ignored')
    return { ok: true, status: 200, kind: 'ignored', reason: event.reason }

  const projects = listProjectsOfEveryTeam().filter(project => repositoryKey(project.repoUrl, HOSTS[hook.provider]) === event.repo)
  if (projects.length === 0)
    return { ok: true, status: 200, kind: 'ignored', reason: `No project is connected to ${event.repo}.` }

  if (event.kind === 'closed') {
    const results = projects.map((project) => {
      const gone = teardownPrPreview(project.id, event.prNumber, actorFor(project, hook.provider))
      return gone.ok ? { projectId: project.id, ok: true, environmentId: gone.destroyedEnvId } : { projectId: project.id, ok: false, error: gone.error }
    })
    return { ok: true, status: 200, kind: 'preview.teardown', results }
  }

  if (event.kind === 'preview') {
    const results = projects.map((project) => {
      const made = createOrUpdatePrPreview({ projectId: project.id, prNumber: event.prNumber, branch: event.branch, commitSha: event.sha, commitMessage: event.title, author: event.author }, actorFor(project, hook.provider))
      return made.ok ? { projectId: project.id, ok: true, deploymentId: made.deployment.id, environmentId: made.environment.id } : { projectId: project.id, ok: false, error: made.error }
    })
    return { ok: true, status: 200, kind: 'preview.deploy', results }
  }

  const { message, author } = event
  const results = projects.flatMap((project) => {
    const sites = linkedSites(project.teamId, project.id)
    if (sites.length > 0 && !sites.some(deploysOnPush))
      return []
    return listEnvironments(project.teamId, project.id)
      .filter(environment => environment.kind !== 'preview' && environment.branch === event.branch)
      .map((environment) => {
        const run = triggerDeployment({ projectId: project.id, environmentId: environment.id, branch: event.branch, commitSha: event.sha, commitMessage: message, author, trigger: 'push' }, actorFor(project, hook.provider))
        return run.ok ? { projectId: project.id, ok: true, deploymentId: run.deployment.id, environmentId: environment.id } : { projectId: project.id, ok: false, environmentId: environment.id, error: run.error }
      })
  })
  return results.length > 0
    ? { ok: true, status: 200, kind: 'push.deploy', results }
    : { ok: true, status: 200, kind: 'ignored', reason: `No environment deploys ${event.branch}.` }
}
