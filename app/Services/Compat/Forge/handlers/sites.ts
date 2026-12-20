/**
 * Sites: creating and removing them, their source repository, environment
 * file, nginx configuration, health check and logs.
 */
import type { ProjectRecord } from '../../../../Support/state-store'
import type { ServerCtx, SiteCtx } from '../context'
import type { ForgeCall, ForgeItem } from '../engine'
import {
  deleteCronJob,
  deleteDaemon,
  deleteSite,
  getProject,
  updateProjectSource,
  updateSite,
} from '../../../../Support/state-store'
import { bulkImportDotEnvSecrets, createProject, exportProjectDotEnv } from '../../../DeploymentEngineService'
import { attachSiteToServer, generateRpxSiteConfig } from '../../../ForgeServerService'
import { allSites, contextList, recordEvent, remoteSite, serverOf, siteItem, siteOf, slugify, tagIds } from '../context'
import { invalid, invalidField } from '../http'
import { on } from '../registry'
import { act, isLinked, readRemote } from '../remote'
import * as scripts from '../remote-scripts'
import { siteNginx } from '../site-config'
import { deleteRecord, deleteScope, findRecord, insertRecord, listRecords, patchRecord, seal, unseal, updateRecord } from '../store'

const DOMAIN = /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i

export function isDomain(value: string): boolean {
  return value.length <= 253 && DOMAIN.test(value)
}

// ---------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------

const everySite = (call: ForgeCall) => contextList(allSites(call.org.teamId), site => siteItem(call, site))

on('GET /sites', everySite)
on('GET @/sites', everySite)
on('GET @%', call => siteItem(call, siteOf(call)))
on('GET @$/sites', (call) => {
  const server = serverOf(call)
  return contextList(allSites(call.org.teamId, server), site => siteItem(call, site))
})

// ---------------------------------------------------------------------------
// Creating
// ---------------------------------------------------------------------------

/** Make the InfraHQ site and its Forge handle, and give it its primary domain. */
function createSite(call: ForgeCall, server: ServerCtx, domain: string, data: Record<string, any>, domainOptions: Record<string, any>): SiteCtx {
  const name = domain.trim().toLowerCase()
  if (!isDomain(name))
    throw invalidField(call.body.domain !== undefined ? 'domain' : 'name', 'The name field must be a valid domain.')
  if (allSites(call.org.teamId, server).some(site => site.native.domain === name))
    throw invalidField(call.body.domain !== undefined ? 'domain' : 'name', 'The name has already been taken.')

  const { site: native } = attachSiteToServer(server.native.id, { domain: name, proxyEngine: 'nginx', sslMode: 'none' }, call.ctx)
  // The site's directory on a linked server keeps this name for good.
  const row = insertRecord({ teamId: call.org.teamId, kind: 'site', nativeId: native.id, serverId: server.id, data: { ...data, root_name: name } })
  insertRecord({
    teamId: call.org.teamId,
    kind: 'domain',
    serverId: server.id,
    siteId: row.id,
    name,
    status: 'enabled',
    data: { type: 'primary', www_redirect_type: 'none', allow_wildcard_subdomains: false, ...domainOptions },
  })
  const site: SiteCtx = { id: row.id, row, native, server }
  if (isLinked(server)) {
    // The configuration nginx is given is the one this API then shows.
    const { config } = siteNginx(call.org.teamId, site)
    updateRecord(row, { data: { nginx_config: config } })
    act(call, server, `Creating site ${name}.`, { siteId: row.id, script: () => scripts.addSite(remoteSite(site), config) })
  }
  else {
    recordEvent(call, server.id, `Creating site ${name}.`, '', row.id)
  }
  return site
}

on('POST @$/sites', (call) => {
  const server = serverOf(call)
  const body = call.body
  const teamId = call.org.teamId
  const errors: Record<string, string[]> = {}

  if (body.nginx_template_id !== undefined && findRecord(teamId, 'nginx-template', body.nginx_template_id)?.serverId !== server.id)
    errors.nginx_template_id = ['The selected nginx template id is invalid.']
  const database = body.database_id === undefined ? null : findRecord(teamId, 'database', body.database_id)
  if (body.database_id !== undefined && database?.serverId !== server.id)
    errors.database_id = ['The selected database id is invalid.']
  if (body.database_user_id !== undefined && findRecord(teamId, 'database-user', body.database_user_id)?.serverId !== server.id)
    errors.database_user_id = ['The selected database user id is invalid.']
  if (body.source_control_provider && !body.repository)
    errors.repository = ['The repository field is required when source control provider is present.']
  if (Object.keys(errors).length)
    throw invalid(errors)

  const sharedPaths: Record<string, string> = {}
  for (const path of (body.shared_paths ?? []) as Array<{ from: string, to: string }>)
    sharedPaths[path.from] = path.to

  const site = createSite(call, server, body.name, {
    type: body.type,
    web_directory: body.web_directory ?? (body.type === 'static-html' || body.type === 'other' || body.type === 'custom' ? '/' : '/public'),
    root_directory: body.root_directory ?? '/',
    isolated: body.is_isolated ?? false,
    user: body.is_isolated ? body.isolated_user ?? slugify(body.name).replace(/-/g, '_').slice(0, 32) : 'forge',
    php_version: body.php_version ?? null,
    zero_downtime_deployments: body.zero_downtime_deployments ?? true,
    shared_paths: sharedPaths,
    repository: body.repository ?? null,
    repository_provider: body.source_control_provider ?? null,
    branch: body.repository ? body.branch ?? 'main' : null,
    quick_deploy: body.push_to_deploy ?? false,
    wildcards: body.allow_wildcard_subdomains ?? false,
    database: database?.name ?? null,
    nginx_template_id: body.nginx_template_id ?? null,
    tags: tagIds(teamId, body.tags),
  }, {
    www_redirect_type: body.www_redirect_type ?? 'none',
    allow_wildcard_subdomains: body.allow_wildcard_subdomains ?? false,
  })
  return siteItem(call, site)
})

on('POST @$/sites/balancer', (call) => {
  const server = serverOf(call)
  const body = call.body
  const nodes = balancerNodes(call, server, body.balancing ?? [])
  const site = createSite(call, server, body.domain, {
    type: 'custom',
    web_directory: '/',
    root_directory: '/',
    wildcards: body.allow_wildcard_subdomains ?? false,
    balancer: { method: body.balancer_method ?? 'round_robin', keepalive: body.balancer_keepalive_max_connections ?? 0, nodes },
  }, { allow_wildcard_subdomains: body.allow_wildcard_subdomains ?? false })
  return siteItem(call, site)
})

on('PUT @$%', (call) => {
  const site = siteOf(call)
  const body = call.body
  const data: Record<string, any> = {}
  if (body.root_path !== undefined)
    data.root_directory = body.root_path ?? '/'
  if (body.directory !== undefined)
    data.web_directory = body.directory ?? '/'
  if (body.type !== undefined)
    data.type = body.type
  if (body.php_version !== undefined)
    data.php_version = body.php_version
  if (body.push_to_deploy !== undefined)
    data.quick_deploy = body.push_to_deploy
  if (body.repository_branch !== undefined)
    data.branch = body.repository_branch
  if (body.deployment_retention !== undefined)
    data.deployment_retention = Number(body.deployment_retention)
  updateRecord(site.row, { data })
  // A site still on the configuration it was created with follows its PHP
  // version and web directory; one whose configuration was edited is left alone.
  const follows = isLinked(site.server) && !site.row.data.nginx_edited && (body.directory !== undefined || body.php_version !== undefined || body.type !== undefined)
  if (follows) {
    const { config, prepare } = siteNginx(call.org.teamId, site)
    updateRecord(site.row, { data: { nginx_config: config } })
    act(call, site.server, `Updating site ${site.native.domain}.`, { siteId: site.id, script: () => `${scripts.addSite(remoteSite(site), config, prepare)}` })
  }
  else {
    recordEvent(call, site.server.id, `Updating site ${site.native.domain}.`, '', site.id)
  }
})

on('DELETE @$%', (call) => {
  const site = siteOf(call)
  const teamId = call.org.teamId
  const target = remoteSite(site)
  const cleanup: string[] = []
  // Daemons and cron jobs made for this site go with it.
  for (const row of listRecords(teamId, 'background-process', { serverId: site.server.id, siteId: site.id })) {
    if (row.nativeId)
      deleteDaemon(row.nativeId, teamId)
    cleanup.push(scripts.removeDaemon(row.id))
  }
  for (const row of listRecords(teamId, 'scheduled-job', { serverId: site.server.id, siteId: site.id })) {
    if (row.nativeId)
      deleteCronJob(row.nativeId, teamId)
    cleanup.push(scripts.removeJob(row.id))
  }
  deleteSite(site.native.id, teamId)
  deleteScope(teamId, { siteId: site.id })
  deleteRecord(site.row)
  act(call, site.server, `Removing site ${site.native.domain}.`, { script: () => [...cleanup, scripts.removeSite(target)].join('\n') })
})

// ---------------------------------------------------------------------------
// The InfraHQ project behind a site
// ---------------------------------------------------------------------------

const FRAMEWORKS: Record<string, ProjectRecord['framework']> = {
  'nextjs': 'nextjs',
  'nuxtjs': 'nuxt',
  'static-html': 'static',
  'other': 'static',
  'custom': 'static',
}

const GIT_PROVIDERS: Record<string, ProjectRecord['gitProvider']> = { github: 'github', gitlab: 'gitlab', bitbucket: 'bitbucket' }

/**
 * A site deploys through an InfraHQ project. One is made the first time a
 * site needs it, so sites that never deploy stay just sites.
 */
export function projectOf(call: ForgeCall, site: SiteCtx): ProjectRecord {
  const teamId = call.org.teamId
  if (site.native.projectId) {
    const existing = getProject(site.native.projectId, teamId)
    if (existing)
      return existing
  }
  const data = site.row.data
  let slug = slugify(site.native.domain)
  if (getProject(slug, teamId))
    slug = `${slug}-${site.id}`
  const { project } = createProject({
    name: site.native.domain,
    slug,
    repoUrl: data.repository ?? '',
    gitProvider: GIT_PROVIDERS[data.repository_provider as string] ?? 'cli',
    defaultBranch: data.branch ?? 'main',
    framework: FRAMEWORKS[data.type as string] ?? 'laravel',
    deployTarget: 'vps',
    provider: site.server.native.provider,
    region: site.server.native.region,
    customDomain: site.native.domain,
  }, call.ctx)
  updateSite(site.native.id, { projectId: project.id }, teamId)
  site.native.projectId = project.id
  // The hook token is only readable now; keep it so the hook URL can be shown.
  updateRecord(site.row, { data: { deploy_hook_sealed: seal(project.deployHookToken) } })
  return project
}

on('PUT @$%/git', (call) => {
  const site = siteOf(call)
  const body = call.body
  updateRecord(site.row, { data: { repository: body.repository, repository_provider: body.source_control_provider, branch: body.branch } })
  if (site.native.projectId) {
    updateProjectSource(site.native.projectId, {
      repoUrl: body.repository,
      gitProvider: GIT_PROVIDERS[body.source_control_provider as string] ?? 'cli',
      defaultBranch: body.branch,
    }, call.org.teamId)
  }
  act(call, site.server, `Installing repository ${body.repository} on ${site.native.domain}.`, {
    siteId: site.id,
    timeoutMs: 10 * 60_000,
    script: () => scripts.installRepository(remoteSite(site), scripts.repositoryUrl(body.source_control_provider, body.repository), body.branch),
  })
  return siteItem(call, site)
})

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------

function sitePathOf(call: ForgeCall, site: SiteCtx): string {
  return `orgs/${call.org.slug}/servers/${site.server.id}/sites/${site.id}`
}

/**
 * The environment file is kept exactly as written, comments and ordering
 * included, so pulling it and pushing it back changes nothing. When the site
 * has a project, its variables are also loaded into the project's production
 * secrets, which is where InfraHQ deploys read them from.
 */
on('GET @$%/environment', (call) => {
  const site = siteOf(call)
  let content = ''
  if (site.row.data.environment_sealed)
    content = unseal(site.row.data.environment_sealed)
  else if (site.native.projectId && getProject(site.native.projectId, call.org.teamId))
    content = exportProjectDotEnv(site.native.projectId, 'production', call.ctx)
  return { id: site.id, attrs: { content }, self: `${sitePathOf(call, site)}/environment` }
})

on('PUT @$%/environment', (call) => {
  const site = siteOf(call)
  updateRecord(site.row, { data: { environment_sealed: seal(call.body.environment) } })
  if (site.native.projectId && getProject(site.native.projectId, call.org.teamId))
    bulkImportDotEnvSecrets(site.native.projectId, 'production', call.body.environment, call.ctx)
  act(call, site.server, `Updating environment of ${site.native.domain}.`, { siteId: site.id, script: () => scripts.writeEnvironment(remoteSite(site), call.body.environment) })
})

// ---------------------------------------------------------------------------
// Nginx configuration and health check
// ---------------------------------------------------------------------------

export function nginxConfig(site: SiteCtx, domain = site.native.domain): string {
  const data = site.row.data
  const root = `/home/${data.user || 'forge'}/${site.native.domain}${data.web_directory && data.web_directory !== '/' ? data.web_directory : ''}`
  return [
    `# InfraHQ proxies ${domain} to 127.0.0.1:${site.native.loopbackPort}.`,
    'server {',
    `    listen 80;`,
    `    server_name ${domain};`,
    `    root ${root};`,
    '',
    '    index index.html index.php;',
    '    charset utf-8;',
    '',
    '    location / {',
    `        proxy_pass http://127.0.0.1:${site.native.loopbackPort};`,
    '        proxy_set_header Host $host;',
    '        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
    '        proxy_set_header X-Forwarded-Proto $scheme;',
    '    }',
    '}',
    '',
    `# rpx equivalent:`,
    ...generateRpxSiteConfig(site.native).split('\n').map(line => `# ${line}`),
    '',
  ].join('\n')
}

on('GET @$%/nginx', (call) => {
  const site = siteOf(call)
  return { id: site.id, attrs: { content: site.row.data.nginx_config ?? nginxConfig(site) }, self: `${sitePathOf(call, site)}/nginx` }
})

on('PUT @$%/nginx', (call) => {
  const site = siteOf(call)
  const previous = site.row.data.nginx_config ?? null
  updateRecord(site.row, { data: { nginx_config: call.body.config, nginx_edited: true } })
  act(call, site.server, `Updating nginx configuration of ${site.native.domain}.`, {
    siteId: site.id,
    script: () => scripts.updateNginx(site.native.domain, call.body.config),
    // nginx refused it and kept the old one, so this goes back to showing the old one.
    done: (result) => {
      if (!result.ok && result.exitCode !== 255)
        patchRecord(site.row.id, { data: { nginx_config: previous } })
    },
  })
})

on('GET @$%/healthcheck', (call) => {
  const site = siteOf(call)
  return { id: site.id, attrs: { healthcheck_endpoint: site.row.data.healthcheck_endpoint ?? null }, self: `${sitePathOf(call, site)}/healthcheck` }
})

on('PUT @$%/healthcheck', (call) => {
  const site = siteOf(call)
  updateRecord(site.row, { data: { healthcheck_endpoint: call.body.healthcheck_endpoint ?? null } })
})

// ---------------------------------------------------------------------------
// Logs
// ---------------------------------------------------------------------------

for (const [segment, key, file] of [
  ['nginx-access', 'log_nginx_access', 'nginx access log'],
  ['nginx-error', 'log_nginx_error', 'nginx error log'],
  ['application', 'log_application', 'application log'],
] as const) {
  /** Where this log is on the server: one file, or the newest of several. */
  const read = (site: SiteCtx): string => {
    const target = remoteSite(site)
    if (segment === 'application') {
      const root = scripts.siteRoot(target)
      return scripts.tailNewest([`${root}/storage/logs/*.log`, `${root}/shared/storage/logs/*.log`])
    }
    return scripts.tail(`/var/log/nginx/${target.domain}-${segment === 'nginx-access' ? 'access' : 'error'}.log`)
  }
  on(`GET @$%/logs/${segment}`, async (call) => {
    const site = siteOf(call)
    const live = isLinked(site.server) ? await readRemote(site.server, read(site)) : null
    return { id: site.id, attrs: { content: live ?? site.row.data[key] ?? '' }, self: `${sitePathOf(call, site)}/logs/${segment}` }
  })
  on(`DELETE @$%/logs/${segment}`, (call) => {
    const site = siteOf(call)
    if (site.row.data[key])
      updateRecord(site.row, { data: { [key]: '' } })
    // An application's log is the application's to rotate; nginx's are this server's.
    if (segment === 'application')
      recordEvent(call, site.server.id, `Clearing the ${file} of ${site.native.domain}.`, '', site.id)
    else
      act(call, site.server, `Clearing the ${file} of ${site.native.domain}.`, { siteId: site.id, script: () => scripts.truncate(`/var/log/nginx/${remoteSite(site).domain}-${segment === 'nginx-access' ? 'access' : 'error'}.log`) })
  })
}

// ---------------------------------------------------------------------------
// Load balancing
// ---------------------------------------------------------------------------

interface BalancerNode {
  server_id: number
  port: number
  weight: number
  backup: boolean
  down: boolean
}

function balancerNodes(call: ForgeCall, server: ServerCtx, nodes: Array<Record<string, any>>): BalancerNode[] {
  const known = new Set(listRecords(call.org.teamId, 'server').map(row => row.id))
  return nodes.map((node, index) => {
    if (!known.has(node.server_id) || node.server_id === server.id)
      throw invalidField(`balancing.${index}.server_id`, `The selected balancing.${index}.server id is invalid.`)
    return { server_id: node.server_id, port: node.port ?? 80, weight: node.weight ?? 1, backup: node.backup ?? false, down: node.down ?? false }
  })
}

function nodeItem(node: BalancerNode, index: number): ForgeItem {
  return { id: index + 1, attrs: { ...node } }
}

on('GET @$%/load-balancing-nodes', (call) => {
  const site = siteOf(call)
  return ((site.row.data.balancer?.nodes ?? []) as BalancerNode[]).map(nodeItem)
})

on('PUT @$%/load-balancing-nodes', (call) => {
  const site = siteOf(call)
  const body = call.body
  updateRecord(site.row, {
    data: {
      balancer: {
        method: body.balancer_method,
        keepalive: body.balancer_keepalive_max_connections ?? site.row.data.balancer?.keepalive ?? 0,
        nodes: balancerNodes(call, site.server, body.balancing),
      },
    },
  })
  recordEvent(call, site.server.id, `Updating load balancing of ${site.native.domain}.`, '', site.id)
})
