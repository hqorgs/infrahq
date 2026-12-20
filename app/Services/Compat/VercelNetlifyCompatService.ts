/**
 * Vercel REST API (v2/v9/v13), Netlify REST API (v1), and 1-Click Live
 * Competitor Importer (`POST /api/import/provider`) (#889, #890, #891).
 */
import type { FetchLike } from '../../Support/crypto'
import type { AuthContext } from '../../Support/team-permissions'
import { generateId, generateShortSha, safeExternalFetch } from '../../Support/crypto'
import {
  getProject,
  listDeployments,
  listEnvironments,
  listEnvSecrets,
  listFormSubmissions,
  listProjects,
  recordAuditLog,
} from '../../Support/state-store'
import {
  createProject,
  setProjectSecret,
  triggerDeployment,
} from '../DeploymentEngineService'
import { provisionServer } from '../ForgeServerService'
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
        readyState: 'READY',
      },
    },
    infrahq: { provider: p.provider, region: p.region, byoc: true },
  }
}

export function listVercelProjects(teamId: string) {
  return listProjects(teamId).map(formatVercelProject)
}

export function createVercelProject(input: { name: string, framework?: string, gitRepository?: { repo?: string } }, ctx: AuthContext) {
  const slug = input.name.toLowerCase().replace(/[^a-z0-9-]+/g, '-') || 'vercel-app'
  const { project } = createProject({
    name: input.name,
    framework: (input.framework || 'nextjs') as any,
    repoUrl: input.gitRepository?.repo ? `https://github.com/${input.gitRepository.repo}` : `https://github.com/org/${slug}`,
    provider: 'hetzner',
    region: 'fsn1',
  }, ctx)
  return formatVercelProject(project)
}

export function triggerVercelDeployment(input: { name?: string, project?: string, target?: string, gitMetadata?: { commitSha?: string, commitMessage?: string, commitRef?: string } }, ctx: AuthContext) {
  const projects = listProjects(ctx.teamId)
  const needle = (input.project || input.name || '').toLowerCase()
  const project = projects.find(p => p.id === input.project || p.slug === needle || p.name.toLowerCase() === needle)
    || createProject({ name: input.name || 'vercel-app', repoUrl: 'https://github.com/org/vercel-app', framework: 'nextjs', provider: 'hetzner', region: 'fsn1' }, ctx).project
  const envName = input.target === 'production' ? 'production' : 'preview'
  const targetEnv = listEnvironments(ctx.teamId, project.id).find(e => e.name === envName) || listEnvironments(ctx.teamId, project.id)[0]
  const res = triggerDeployment({
    projectId: project.id,
    environmentId: targetEnv?.id,
    branch: input.gitMetadata?.commitRef || 'main',
    commitSha: input.gitMetadata?.commitSha || generateShortSha(),
    commitMessage: input.gitMetadata?.commitMessage || 'Vercel CLI drop-in deployment via InfraHQ',
  }, ctx)
  const dep = res.ok ? res.deployment : null
  const id = dep?.id || generateId('dep')
  return {
    id,
    url: `${project.slug}-${id.slice(-6)}.infrahq.app`,
    name: project.slug,
    readyState: dep?.status === 'live' ? 'READY' : dep?.status === 'failed' ? 'ERROR' : 'BUILDING',
    target: envName,
    createdAt: dep ? (Date.parse(dep.createdAt) || Date.now()) : Date.now(),
    inspectorUrl: `/dashboard/deployments?id=${id}`,
  }
}

export function listVercelDeployments(teamId: string, projectId?: string) {
  return listDeployments(teamId, projectId).map(d => ({
    uid: d.id,
    name: d.projectId,
    url: d.immutableUrl || `${d.projectId}.infrahq.app`,
    state: d.status === 'live' ? 'READY' : d.status === 'failed' ? 'ERROR' : 'BUILDING',
    target: d.environmentId.includes('prod') ? 'production' : 'preview',
    created: Date.parse(d.createdAt) || Date.now(),
    meta: { githubCommitSha: d.commitSha, githubCommitMessage: d.commitMessage, githubCommitRef: d.branch },
  }))
}

export function listVercelProjectEnv(projectId: string, teamId: string) {
  const proj = getProject(projectId, teamId) || listProjects(teamId).find(p => p.slug === projectId)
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
  const proj = getProject(projectId, ctx.teamId) || listProjects(ctx.teamId).find(p => p.slug === projectId)
  if (!proj)
    return null
  const scope = input.target?.includes('production') ? 'production' : 'preview'
  const res = setProjectSecret(proj.id, scope, input.key, input.value, ctx)
  if (!res.ok)
    return null
  return { id: res.secret.id, key: res.secret.key, target: input.target || [scope], type: 'encrypted' }
}

export function listVercelProjectDomains(projectId: string) {
  return vercelDomainsStore.get(projectId) || []
}

export function addVercelProjectDomain(projectId: string, name: string) {
  const list = listVercelProjectDomains(projectId)
  const item = { name: name.trim().toLowerCase(), verified: true, createdAt: Date.now() }
  list.push(item)
  vercelDomainsStore.set(projectId, list)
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

export function createNetlifySite(input: { name?: string, custom_domain?: string }, ctx: AuthContext) {
  const name = input.name || `netlify-site-${Date.now().toString(36)}`
  const { project } = createProject({
    name,
    repoUrl: `https://github.com/org/${name}`,
    framework: 'static',
    provider: 'hetzner',
    region: 'fsn1',
  }, ctx)
  return formatNetlifySite(project)
}

export function listNetlifySiteDeploys(siteId: string, teamId: string) {
  return listDeployments(teamId, siteId).map(d => ({
    id: d.id,
    site_id: d.projectId,
    state: d.status === 'live' ? 'ready' : d.status === 'failed' ? 'error' : 'building',
    branch: d.branch,
    commit_ref: d.commitSha,
    title: d.commitMessage,
    ssl_url: d.immutableUrl || `https://${d.projectId}.infrahq.app`,
    created_at: d.createdAt,
  }))
}

export function createNetlifySiteDeploy(siteId: string, input: { branch?: string, title?: string }, ctx: AuthContext) {
  const res = triggerDeployment({
    projectId: siteId,
    branch: input.branch || 'main',
    commitSha: generateShortSha(),
    commitMessage: input.title || 'Netlify CLI deploy via InfraHQ',
  }, ctx)
  const dep = res.ok ? res.deployment : null
  return {
    id: dep?.id || generateId('dep'),
    site_id: dep?.projectId || siteId,
    state: dep?.status === 'live' ? 'ready' : 'building',
    ssl_url: dep?.immutableUrl || `https://${siteId}.infrahq.app`,
    created_at: dep?.createdAt || new Date().toISOString(),
  }
}

export function listNetlifyForms(siteId: string, teamId: string) {
  const subs = listFormSubmissions(teamId, siteId)
  return {
    site_id: siteId,
    submissions_count: subs.length,
    submissions: subs,
  }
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
// #891 1-Click Live Provider Importer (Forge, Vapor, Cloud, Vercel)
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
  const items: Array<{ kind: 'project' | 'server', id: string, name: string }> = []
  const token = (input.apiToken || '').trim()
  const isLive = Boolean(token) && !input.dryRun

  if (!isLive) {
    // Deterministic preview/dry-run import creating a starter resource blueprint
    if (input.provider === 'forge') {
      const { server } = provisionServer({ name: 'imported-forge-web-01', provider: 'hetzner', region: 'fsn1', instanceType: 'cax21', runtimeStack: ['php84', 'pantry'] }, ctx)
      items.push({ kind: 'server', id: server.id, name: server.name })
    }
    else {
      const { project } = createProject({
        name: `imported-${input.provider}-app`,
        repoUrl: `https://github.com/org/imported-${input.provider}-app`,
        framework: input.provider === 'vercel' ? 'nextjs' : 'laravel',
        provider: input.provider === 'vapor' ? 'aws' : 'hetzner',
        region: input.provider === 'vapor' ? 'us-east-1' : 'fsn1',
      }, ctx)
      items.push({ kind: 'project', id: project.id, name: project.name })
    }
    warnings.push('No external API token supplied or dryRun=true; created starter imported blueprint.')
    return {
      ok: true,
      provider: input.provider,
      mode: 'dry-run',
      importedProjects: items.filter(i => i.kind === 'project').length,
      importedServers: items.filter(i => i.kind === 'server').length,
      importedEnvironments: items.filter(i => i.kind === 'project').length,
      items,
      warnings,
    }
  }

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
    if (!res.ok) {
      return {
        ok: false,
        provider: input.provider,
        mode: 'live',
        importedProjects: 0,
        importedServers: 0,
        importedEnvironments: 0,
        items: [],
        warnings: [`Upstream ${input.provider} API returned HTTP ${res.status}`],
      }
    }

    if (input.provider === 'forge') {
      const list = Array.isArray(data.servers) ? data.servers : []
      for (const s of list.slice(0, 25)) {
        const { server } = provisionServer({
          name: String(s.name || `forge-${s.id}`),
          provider: 'hetzner',
          region: String(s.region || 'fsn1'),
          instanceType: String(s.size || 'cax21'),
          runtimeStack: [String(s.php_version || 'php84'), 'pantry'],
        }, ctx)
        items.push({ kind: 'server', id: server.id, name: server.name })
      }
    }
    else {
      const list = input.provider === 'cloud'
        ? (Array.isArray(data.data) ? data.data.map((d: any) => ({ name: d.attributes?.name || d.id, region: d.attributes?.region })) : [])
        : input.provider === 'vercel'
          ? (Array.isArray(data.projects) ? data.projects : [])
          : (Array.isArray(data) ? data : (Array.isArray(data.data) ? data.data : []))

      for (const p of list.slice(0, 25)) {
        const projName = String(p.name || p.slug || `imported-${Date.now().toString(36)}`)
        const { project } = createProject({
          name: projName,
          repoUrl: `https://github.com/org/${projName.toLowerCase().replace(/[^a-z0-9-]+/g, '-')}`,
          framework: input.provider === 'vercel' ? (p.framework || 'nextjs') : 'laravel',
          provider: input.provider === 'vapor' ? 'aws' : 'hetzner',
          region: String(p.region || (input.provider === 'vapor' ? 'us-east-1' : 'fsn1')),
        }, ctx)
        items.push({ kind: 'project', id: project.id, name: project.name })
      }
    }

    recordAuditLog({
      teamId: ctx.teamId,
      actor: ctx.actorEmail,
      role: ctx.role,
      action: 'compat.provider_imported',
      targetType: 'import',
      targetId: input.provider,
      metadata: { count: items.length },
    })

    return {
      ok: true,
      provider: input.provider,
      mode: 'live',
      importedProjects: items.filter(i => i.kind === 'project').length,
      importedServers: items.filter(i => i.kind === 'server').length,
      importedEnvironments: items.reduce((acc, i) => acc + (i.kind === 'project' ? listEnvironments(ctx.teamId, i.id).length : 0), 0),
      items,
      warnings,
    }
  }
  catch (err) {
    return {
      ok: false,
      provider: input.provider,
      mode: 'live',
      importedProjects: 0,
      importedServers: 0,
      importedEnvironments: 0,
      items: [],
      warnings: [err instanceof Error ? err.message : String(err)],
    }
  }
}
