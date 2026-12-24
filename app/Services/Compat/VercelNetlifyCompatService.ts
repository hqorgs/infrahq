/**
 * Vercel REST API (v2/v9/v13), Netlify REST API (v1), and 1-Click Live
 * Competitor Importer (`POST /api/import/provider`) (#889, #890, #891).
 */
import type { FetchLike } from '../../Support/crypto'
import type { AuthContext } from '../../Support/team-permissions'
import type { DeploymentRecord, ProjectRecord } from '../../Support/state-store'
import { generateId, safeExternalFetch } from '../../Support/crypto'
import {
  getProject,
  listDeployments,
  listEnvironments,
  listEnvSecrets,
  listFormSubmissions,
  listProjects,
  listServers,
  recordAuditLog,
  upsertEnvironment,
} from '../../Support/state-store'
import {
  createProject,
  setProjectSecret,
  triggerDeployment,
} from '../DeploymentEngineService'
import { enforceWorkspaceQuota } from '../BillingService'
import { provisionServer } from '../ForgeServerService'
import { nativeProvider } from './Forge/context'
import { PersistentCompatStore } from './CompatStore'

const vercelDomainsStore = new PersistentCompatStore<Array<{ name: string, verified: boolean, createdAt: number }>>('vercel:domains')
const netlifyDnsZonesStore = new PersistentCompatStore<Array<{ id: string, name: string, records: Array<{ id: string, type: string, hostname: string, value: string }> }>>('netlify:dns')

// ---------------------------------------------------------------------------
// #889 Vercel REST API Helpers
// ---------------------------------------------------------------------------
export function formatVercelProject(p: any) {
  return {
    id: p.id,
    name: p.slug || p.name,
    framework: p.framework || 'stacks',
    nodeVersion: '22.x',
    createdAt: Date.parse(p.createdAt) || Date.now(),
    updatedAt: Date.parse(p.createdAt) || Date.now(),
    targets: {
      production: {
        url: `${p.slug}.infrahq.app`,
      },
    },
    infrahq: { provider: p.provider, region: p.region, byoc: true },
  }
}

export function listVercelProjects(teamId: string) {
  return listProjects(teamId).map(formatVercelProject)
}

/** A refusal, in place of the thing asked for. */
export interface CompatFailure { failed: true, status: number, error: string }

const failure = (status: number, error: string): CompatFailure => ({ failed: true, status, error })

export function isFailure(value: object): value is CompatFailure {
  return 'failed' in value
}

/** A project by id, slug or name. Never another team's, and never made up. */
function findProject(idOrName: string | undefined, teamId: string): ProjectRecord | null {
  const wanted = (idOrName ?? '').trim().toLowerCase()
  if (!wanted)
    return null
  return getProject(idOrName!, teamId) ?? listProjects(teamId).find(p => p.slug === wanted || p.name.toLowerCase() === wanted) ?? null
}

export function createVercelProject(input: { name: string, framework?: string, gitRepository?: { repo?: string } }, ctx: AuthContext) {
  const { project } = createProject({
    name: input.name,
    framework: (input.framework || 'nextjs') as any,
    repoUrl: input.gitRepository?.repo ? `https://github.com/${input.gitRepository.repo}` : '',
    provider: 'hetzner',
    region: 'fsn1',
  }, ctx)
  return formatVercelProject(project)
}

const VERCEL_STATE: Record<DeploymentRecord['status'], string> = {
  queued: 'QUEUED',
  building: 'BUILDING',
  migrating: 'BUILDING',
  healthcheck: 'BUILDING',
  live: 'READY',
  failed: 'ERROR',
  rolled_back: 'READY',
  cancelled: 'CANCELED',
}

const NETLIFY_STATE: Record<DeploymentRecord['status'], string> = {
  queued: 'enqueued',
  building: 'building',
  migrating: 'building',
  healthcheck: 'processing',
  live: 'ready',
  failed: 'error',
  rolled_back: 'ready',
  cancelled: 'error',
}

/** The preview environment of a branch, made the first time that branch is deployed. */
function previewEnvironment(project: ProjectRecord, branch: string): string {
  const found = listEnvironments(project.teamId, project.id).find(e => e.kind === 'preview' && !e.prNumber && e.branch === branch)
  if (found)
    return found.id
  const slug = branch.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'preview'
  const id = generateId('env')
  upsertEnvironment({
    id,
    teamId: project.teamId,
    projectId: project.id,
    name: `preview-${slug}`,
    kind: 'preview',
    branch,
    vanityUrl: `https://${project.slug}-${slug}.infrahq.app`,
    status: 'active',
    protectionMode: 'team-sso',
    scaleMin: 0,
    scaleMax: 1,
    hibernationIdleMinutes: 15,
    monthlyEstimateCents: 0,
    updatedAt: new Date().toISOString(),
  })
  return id
}

export function triggerVercelDeployment(input: { name?: string, project?: string, target?: string, gitMetadata?: { commitSha?: string, commitMessage?: string, commitRef?: string } }, ctx: AuthContext) {
  const project = findProject(input.project || input.name, ctx.teamId)
  if (!project)
    return failure(404, `Project not found: ${input.project || input.name || '(none given)'}`)
  const production = input.target === 'production'
  const branch = input.gitMetadata?.commitRef || project.defaultBranch
  const res = triggerDeployment({
    projectId: project.id,
    environmentId: production ? undefined : previewEnvironment(project, branch),
    branch,
    commitSha: input.gitMetadata?.commitSha,
    commitMessage: input.gitMetadata?.commitMessage || 'Vercel CLI deployment via InfraHQ',
  }, ctx)
  if (!res.ok)
    return failure(res.status, res.error)
  const { deployment } = res
  return {
    id: deployment.id,
    url: deployment.immutableUrl.replace(/^https:\/\//, ''),
    name: project.slug,
    readyState: VERCEL_STATE[deployment.status],
    target: production ? 'production' : 'preview',
    createdAt: Date.parse(deployment.createdAt),
    inspectorUrl: `/dashboard/deployments?id=${deployment.id}`,
    infrahq: { simulated: Boolean(deployment.simulated) },
  }
}

export function listVercelDeployments(teamId: string, projectId?: string) {
  const project = projectId ? findProject(projectId, teamId) : null
  if (projectId && !project)
    return []
  const production = new Set(listEnvironments(teamId).filter(e => e.kind === 'production').map(e => e.id))
  const names = new Map(listProjects(teamId).map(p => [p.id, p.slug]))
  return listDeployments(teamId, project?.id).map(d => ({
    uid: d.id,
    name: names.get(d.projectId) ?? d.projectId,
    url: d.immutableUrl.replace(/^https:\/\//, ''),
    state: VERCEL_STATE[d.status],
    target: production.has(d.environmentId) ? 'production' : 'preview',
    created: Date.parse(d.createdAt),
    meta: { githubCommitSha: d.commitSha, githubCommitMessage: d.commitMessage, githubCommitRef: d.branch },
    infrahq: { simulated: Boolean(d.simulated) },
  }))
}

export function listVercelProjectEnv(projectId: string, teamId: string) {
  const proj = findProject(projectId, teamId)
  if (!proj)
    return null
  return listEnvSecrets(proj.id, teamId).map(s => ({
    id: s.id,
    key: s.key,
    type: 'encrypted',
    target: s.scope === 'shared' ? ['production', 'preview', 'development'] : [s.scope],
    createdAt: Date.parse(s.updatedAt) || Date.now(),
  }))
}

export function upsertVercelProjectEnv(projectId: string, input: { key: string, value: string, target?: string[] }, ctx: AuthContext) {
  const proj = findProject(projectId, ctx.teamId)
  if (!proj)
    return failure(404, 'Project not found')
  // Vercel's own default is every environment, and "development" is the machine asking.
  const target = input.target?.length ? input.target : ['production', 'preview']
  const scopes = (['production', 'preview'] as const).filter(scope => target.includes(scope))
  if (scopes.length === 0)
    return failure(400, 'Name production or preview as the target.')
  let saved: { id: string, key: string } | undefined
  for (const scope of scopes) {
    const res = setProjectSecret(proj.id, scope, input.key, String(input.value ?? ''), ctx)
    if (!res.ok)
      return failure(400, res.error)
    saved ??= res.secret
  }
  return { id: saved!.id, key: saved!.key, target: [...scopes], type: 'encrypted' }
}

export function listVercelProjectDomains(projectId: string, teamId: string) {
  const project = findProject(projectId, teamId)
  return project ? vercelDomainsStore.get(project.id) || [] : null
}

export function addVercelProjectDomain(projectId: string, name: string, teamId: string) {
  const project = findProject(projectId, teamId)
  if (!project)
    return failure(404, 'Project not found')
  const domain = name.trim().toLowerCase()
  if (!/^(?=.{4,253}$)(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(domain))
    return failure(400, `"${name}" is not a domain name.`)
  const list = vercelDomainsStore.get(project.id) || []
  if (list.some(item => item.name === domain))
    return failure(409, `${domain} is already on this project.`)
  // Nothing has looked at its DNS yet.
  const item = { name: domain, verified: false, createdAt: Date.now() }
  vercelDomainsStore.set(project.id, [...list, item])
  return item
}

// ---------------------------------------------------------------------------
// #890 Netlify REST API v1 Helpers
// ---------------------------------------------------------------------------
export function formatNetlifySite(p: any) {
  return {
    id: p.id,
    site_id: p.id,
    name: p.slug,
    url: `https://${p.slug}.infrahq.app`,
    ssl_url: `https://${p.slug}.infrahq.app`,
    admin_url: `/dashboard/deployments?project=${p.id}`,
    build_settings: {
      repo_url: p.repoUrl,
      repo_branch: p.defaultBranch || 'main',
      cmd: p.buildCommand || 'bun run build',
      dir: p.outputDir || 'dist',
    },
    created_at: p.createdAt,
  }
}

export function listNetlifySites(teamId: string) {
  return listProjects(teamId).map(formatNetlifySite)
}

export function createNetlifySite(input: { name?: string, custom_domain?: string, repo?: { repo?: string, repo_url?: string } }, ctx: AuthContext) {
  const name = input.name || `netlify-site-${Date.now().toString(36)}`
  const { project } = createProject({
    name,
    repoUrl: input.repo?.repo_url || (input.repo?.repo ? `https://github.com/${input.repo.repo}` : ''),
    customDomain: input.custom_domain,
    framework: 'static',
    provider: 'hetzner',
    region: 'fsn1',
  }, ctx)
  return formatNetlifySite(project)
}

function formatNetlifyDeploy(d: DeploymentRecord) {
  return {
    id: d.id,
    site_id: d.projectId,
    state: NETLIFY_STATE[d.status],
    branch: d.branch,
    commit_ref: d.commitSha || null,
    title: d.commitMessage,
    ssl_url: d.immutableUrl,
    created_at: d.createdAt,
    infrahq: { simulated: Boolean(d.simulated) },
  }
}

export function listNetlifySiteDeploys(siteId: string, teamId: string) {
  const project = findProject(siteId, teamId)
  return project ? listDeployments(teamId, project.id).map(formatNetlifyDeploy) : null
}

export function createNetlifySiteDeploy(siteId: string, input: { branch?: string, title?: string }, ctx: AuthContext) {
  const project = findProject(siteId, ctx.teamId)
  if (!project)
    return failure(404, 'Not Found')
  const branch = input.branch || project.defaultBranch
  const res = triggerDeployment({
    projectId: project.id,
    environmentId: branch === project.defaultBranch ? undefined : previewEnvironment(project, branch),
    branch,
    commitMessage: input.title || 'Netlify CLI deploy via InfraHQ',
  }, ctx)
  return res.ok ? formatNetlifyDeploy(res.deployment) : failure(res.status, res.error)
}

export function listNetlifyForms(siteId: string, teamId: string) {
  const project = findProject(siteId, teamId)
  if (!project)
    return null
  const submissions = listFormSubmissions(teamId, project.id)
  return { site_id: project.id, submissions_count: submissions.length, submissions }
}

export function listNetlifyDnsZones(teamId: string) {
  return netlifyDnsZonesStore.get(teamId) || []
}

export function createNetlifyDnsZone(teamId: string, name: string) {
  const list = listNetlifyDnsZones(teamId)
  const zone = { id: generateId('nzone'), name: name.trim().toLowerCase(), records: [] }
  list.push(zone)
  netlifyDnsZonesStore.set(teamId, list)
  return zone
}

// ---------------------------------------------------------------------------
// #891 Provider Importer (Forge, Vapor, Cloud, Vercel)
// ---------------------------------------------------------------------------
export interface ProviderImportResult {
  ok: boolean
  provider: 'forge' | 'vapor' | 'cloud' | 'vercel'
  mode: 'live' | 'dry-run'
  importedProjects: number
  importedServers: number
  importedEnvironments: number
  items: Array<{ kind: 'project' | 'server', id: string, name: string }>
  warnings: string[]
}

export async function importFromCompetitorProvider(
  input: {
    provider: 'forge' | 'vapor' | 'cloud' | 'vercel'
    apiToken?: string
    apiUrl?: string
    dryRun?: boolean
  },
  ctx: AuthContext,
  fetchImpl: FetchLike = fetch,
): Promise<ProviderImportResult> {
  const warnings: string[] = []
  const items: ProviderImportResult['items'] = []
  const token = (input.apiToken || '').trim()
  const mode = input.dryRun ? 'dry-run' : 'live'
  const nothing = (reason: string): ProviderImportResult => ({
    ok: false,
    provider: input.provider,
    mode,
    importedProjects: 0,
    importedServers: 0,
    importedEnvironments: 0,
    items: [],
    warnings: [reason],
  })
  if (!token)
    return nothing(`Enter a ${input.provider} API token so there is something to read.`)

  const endpoints: Record<typeof input.provider, string> = {
    forge: input.apiUrl || 'https://forge.laravel.com/api/v1/servers',
    vapor: input.apiUrl || 'https://vapor.laravel.com/api/projects',
    cloud: input.apiUrl || 'https://cloud.laravel.com/api/applications',
    vercel: input.apiUrl || 'https://api.vercel.com/v9/projects',
  }

  try {
    const res = await safeExternalFetch(endpoints[input.provider], {
      headers: {
        authorization: `Bearer ${token}`,
        accept: input.provider === 'cloud' ? 'application/vnd.api+json' : 'application/json',
      },
    }, { fetchImpl, skipDnsInCustomFetch: fetchImpl !== fetch, timeoutMs: 10_000 })

    const data = await res.json().catch(() => ({})) as any
    if (!res.ok)
      return nothing(`The ${input.provider} API answered HTTP ${res.status}.`)

    if (input.provider === 'forge') {
      const list = Array.isArray(data.servers) ? data.servers : []
      for (const remote of list) {
        const name = String(remote.name || `forge-${remote.id}`)
        const ipv4 = String(remote.ip_address || '')
        const provider = nativeProvider(String(remote.provider || 'custom')) ?? 'ssh'
        // Without its address the record would point at a machine that is not theirs.
        if (!ipv4) {
          warnings.push(`${name} has no public address yet, so it was left out.`)
          continue
        }
        if (listServers(ctx.teamId).some(s => s.ipv4 === ipv4)) {
          warnings.push(`${name} (${ipv4}) is already here.`)
          continue
        }
        if (input.dryRun) {
          items.push({ kind: 'server', id: '', name })
          continue
        }
        const quota = enforceWorkspaceQuota(ctx.teamId, 'servers')
        if (!quota.allowed) {
          warnings.push(quota.error)
          break
        }
        const { server } = provisionServer({
          name,
          provider,
          region: String(remote.region || 'unknown'),
          instanceType: String(remote.size || 'unknown'),
          runtimeStack: remote.php_version ? [String(remote.php_version)] : [],
          ipv4,
        }, ctx)
        items.push({ kind: 'server', id: server.id, name })
      }
    }
    else {
      const list = input.provider === 'cloud'
        ? (Array.isArray(data.data) ? data.data.map((d: any) => ({ name: d.attributes?.name || d.id, region: d.attributes?.region, repo: d.attributes?.repository?.full_name })) : [])
        : input.provider === 'vercel'
          ? (Array.isArray(data.projects) ? data.projects.map((p: any) => ({ ...p, repo: p.link?.org && p.link?.repo ? `${p.link.org}/${p.link.repo}` : undefined })) : [])
          : (Array.isArray(data) ? data : (Array.isArray(data.data) ? data.data : []))

      for (const remote of list) {
        const name = String(remote.name || remote.slug || '')
        if (!name)
          continue
        if (findProject(name, ctx.teamId)) {
          warnings.push(`${name} is already here.`)
          continue
        }
        if (!remote.repo)
          warnings.push(`${name} came without its repository. Add it before deploying.`)
        if (input.dryRun) {
          items.push({ kind: 'project', id: '', name })
          continue
        }
        const quota = enforceWorkspaceQuota(ctx.teamId, 'projects')
        if (!quota.allowed) {
          warnings.push(quota.error)
          break
        }
        const { project } = createProject({
          name,
          repoUrl: remote.repo ? `https://github.com/${remote.repo}` : '',
          framework: input.provider === 'vercel' ? (remote.framework || 'nextjs') : 'laravel',
          provider: input.provider === 'vapor' ? 'aws' : 'hetzner',
          region: String(remote.region || (input.provider === 'vapor' ? 'us-east-1' : 'fsn1')),
        }, ctx)
        items.push({ kind: 'project', id: project.id, name })
      }
    }

    if (!input.dryRun) {
      recordAuditLog({
        teamId: ctx.teamId,
        actor: ctx.actorEmail,
        role: ctx.role,
        action: 'compat.provider_imported',
        targetType: 'import',
        targetId: input.provider,
        metadata: { count: items.length },
      })
    }

    return {
      ok: true,
      provider: input.provider,
      mode,
      importedProjects: input.dryRun ? 0 : items.filter(i => i.kind === 'project').length,
      importedServers: input.dryRun ? 0 : items.filter(i => i.kind === 'server').length,
      importedEnvironments: items.reduce((acc, i) => acc + (i.kind === 'project' && i.id ? listEnvironments(ctx.teamId, i.id).length : 0), 0),
      items,
      warnings,
    }
  }
  catch (err) {
    return nothing(err instanceof Error ? err.message : String(err))
  }
}
