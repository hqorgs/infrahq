/**
 * Where a request is pointed: which server, which site, and how those map
 * onto InfraHQ's own records.
 *
 * Forge addresses everything by integer id. InfraHQ's servers and sites have
 * string ids, so each one gets a handle row in `forge_records` the first time
 * the Forge API meets it. The handle supplies the integer id and carries the
 * attributes only Forge has a name for (PHP version, server type, tags); the
 * native record stays the source of truth for everything InfraHQ already
 * knows, so a server made in the dashboard and one made through this API are
 * the same kind of thing.
 */
import type { ServerRecord, SiteRecord } from '../../../Support/state-store'
import type { ForgeCall, ForgeItem, ForgeList } from './engine'
import type { ForgeRow, ForgeScope } from './store'
import { getServer, getSite, listServers, listSites } from '../../../Support/state-store'
import { idParam } from './engine'
import { notFound, tooManyRequests } from './http'
import { queueFull } from './remote'
import { deleteRecord, deleteScope, findRecord, handlesFor, insertRecord, listRecords, timestamp } from './store'

export interface ServerCtx {
  id: number
  row: ForgeRow
  native: ServerRecord
}

export interface SiteCtx {
  id: number
  row: ForgeRow
  native: SiteRecord
  server: ServerCtx
}

/** A timestamp from anywhere in InfraHQ, in the form the Forge API uses. */
export function stamp(value: string | null | undefined): string | null {
  if (!value)
    return null
  return value.length >= 19 ? `${value.slice(0, 19)}Z` : value
}

export function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

export function orgPath(call: ForgeCall): string {
  return `orgs/${call.org.slug}`
}

export function serverPath(call: ForgeCall, serverId: number): string {
  return `orgs/${call.org.slug}/servers/${serverId}`
}

export function sitePath(call: ForgeCall, serverId: number, siteId: number): string {
  return `orgs/${call.org.slug}/servers/${serverId}/sites/${siteId}`
}

// ---------------------------------------------------------------------------
// Servers
// ---------------------------------------------------------------------------

/** Forge's provider names for InfraHQ's, and back. */
const PROVIDER_TO_FORGE: Record<string, string> = {
  digitalocean: 'ocean2',
  ssh: 'custom',
}

const PROVIDER_FROM_FORGE: Record<string, ServerRecord['provider']> = {
  ocean2: 'digitalocean',
  digitalocean: 'digitalocean',
  vultr: 'vultr',
  vultr2: 'vultr',
  custom: 'ssh',
  aws: 'aws',
  hetzner: 'hetzner',
  gcp: 'gcp',
}

export function nativeProvider(forgeProvider: string): ServerRecord['provider'] | null {
  return PROVIDER_FROM_FORGE[forgeProvider] ?? null
}

export function forgeProvider(native: string): string {
  return PROVIDER_TO_FORGE[native] ?? native
}

/** Resolve the `{server}` in the path. Missing, foreign or stale: not found. */
export function serverOf(call: ForgeCall, param = 'server'): ServerCtx {
  const server = serverById(call.org.teamId, idParam(call, param))
  // A change to a server that already has a long line of work waiting is
  // turned away, to be asked again once the machine has caught up.
  if (call.op.m !== 'GET' && queueFull(server))
    throw tooManyRequests(30)
  return server
}

export function serverById(teamId: string, id: number): ServerCtx {
  const row = findRecord(teamId, 'server', id)
  if (!row || !row.nativeId)
    throw notFound()
  const native = getServer(row.nativeId, teamId)
  if (!native) {
    // The server was removed outside this API; its handle goes with it.
    deleteScope(teamId, { serverId: row.id })
    deleteRecord(row)
    throw notFound()
  }
  return { id: row.id, row, native }
}

/** Every server in the organization, in id order. */
export function allServers(teamId: string): ServerCtx[] {
  const natives = listServers(teamId)
  const handles = handlesFor(teamId, 'server', natives.map(native => ({ nativeId: native.id, createdAt: stamp(native.createdAt) ?? undefined })))
  const servers = natives.map((native) => {
    const row = handles.get(native.id)!
    return { id: row.id, row, native }
  })
  return servers.sort((a, b) => a.id - b.id)
}

export function serverAttrs(server: ServerCtx): Record<string, unknown> {
  const { native, row } = server
  const data = row.data
  const running = native.status === 'running'
  // A server InfraHQ never set out to reach is a record: nothing about it is
  // still being prepared, so a client that waits for `is_ready` need not.
  const recordOnly = !data.link && native.status === 'provisioning'
  return {
    id: server.id,
    credential_id: data.credential_id ?? null,
    name: native.name,
    slug: slugify(native.name),
    type: data.type || 'app',
    ubuntu_version: data.ubuntu_version ?? native.osImage.match(/\d+\.\d+/)?.[0] ?? null,
    ssh_port: data.ssh_port ?? 22,
    provider: data.provider || forgeProvider(native.provider),
    identifier: native.id,
    size: native.instanceType,
    region: native.region,
    php_version: data.php_version ?? null,
    php_cli_version: data.php_cli_version ?? data.php_version ?? null,
    opcache_status: data.opcache_enabled ? 'enabled' : null,
    database_type: data.database_type ?? null,
    db_status: data.database_type ? 'installed' : null,
    redis_status: native.runtimeStack.some(item => /^(?:redis|valkey)/.test(item)) ? 'installed' : null,
    ip_address: native.ipv4 || null,
    private_ip_address: data.private_ip_address ?? null,
    revoked: false,
    created_at: stamp(native.createdAt),
    updated_at: row.updatedAt,
    connection_status: running ? 'connected' : native.status === 'provisioning' && !recordOnly ? 'pending' : 'disconnected',
    timezone: data.timezone || 'UTC',
    local_public_key: data.local_public_key ?? null,
    is_ready: running || recordOnly,
  }
}

export function serverItem(call: ForgeCall, server: ServerCtx): ForgeItem {
  const item: ForgeItem = { id: server.id, attrs: serverAttrs(server), self: serverPath(call, server.id) }
  const include = call.query.include
  if (include) {
    item.rels = {}
    item.included = []
    if (include.includes('tags'))
      attachTags(call.org.teamId, item, server.row.data.tags)
    if (include.includes('phpVersions')) {
      const versions = listRecords(call.org.teamId, 'php-version', { serverId: server.id })
      item.rels.phpVersions = versions.map(version => ({ type: 'phpVersions', id: version.id }))
      for (const version of versions)
        item.included.push({ shape: 'PhpVersionResource', item: phpVersionItem(call, server.id, version) })
    }
  }
  return item
}

export function phpVersionItem(call: ForgeCall, serverId: number, row: ForgeRow): ForgeItem {
  return {
    id: row.id,
    attrs: { ...row.data, status: row.status, created_at: row.createdAt, updated_at: row.updatedAt },
    self: `${serverPath(call, serverId)}/php/versions/${row.id}`,
  }
}

// ---------------------------------------------------------------------------
// Sites
// ---------------------------------------------------------------------------

/**
 * Resolve the `{site}` in the path. Routes under a server check the site is
 * on that server; the organization-level site route finds the server itself.
 */
export function siteOf(call: ForgeCall): SiteCtx {
  const teamId = call.org.teamId
  const row = findRecord(teamId, 'site', idParam(call, 'site'))
  if (!row || !row.nativeId)
    throw notFound()
  if (call.params.server !== undefined && row.serverId !== idParam(call, 'server'))
    throw notFound()
  return siteFromRow(teamId, row)
}

export function siteById(teamId: string, id: number): SiteCtx {
  const row = findRecord(teamId, 'site', id)
  if (!row || !row.nativeId)
    throw notFound()
  return siteFromRow(teamId, row)
}

function siteFromRow(teamId: string, row: ForgeRow): SiteCtx {
  const native = getSite(row.nativeId!, teamId)
  if (!native) {
    deleteScope(teamId, { siteId: row.id })
    deleteRecord(row)
    throw notFound()
  }
  return { id: row.id, row, native, server: serverById(teamId, row.serverId) }
}

/** The sites on one server, or on every server when none is given. */
export function allSites(teamId: string, server?: ServerCtx): SiteCtx[] {
  const servers = server ? [server] : allServers(teamId)
  if (servers.length === 0)
    return []
  const byNative = new Map(servers.map(item => [item.native.id, item]))
  const natives = listSites(teamId, server?.native.id).filter(native => byNative.has(native.serverId))
  const handles = handlesFor(teamId, 'site', natives.map(native => ({
    nativeId: native.id,
    scope: { serverId: byNative.get(native.serverId)!.id },
    createdAt: stamp(native.createdAt) ?? undefined,
  })))
  const sites = natives.map((native) => {
    const row = handles.get(native.id)!
    return { id: row.id, row, native, server: byNative.get(native.serverId)! }
  })
  return sites.sort((a, b) => a.id - b.id)
}

const APP_TYPES: Record<string, string> = {
  'laravel': 'Laravel',
  'symfony': 'Symfony',
  'statamic': 'Statamic',
  'wordpress': 'WordPress',
  'phpmyadmin': 'phpMyAdmin',
  'php': 'PHP',
  'nextjs': 'Next.js',
  'nuxtjs': 'Nuxt.js',
  'static-html': 'Static HTML',
  'other': 'Custom',
  'custom': 'Custom',
}

const IN_FLIGHT = new Set(['pending', 'queued', 'deploying'])

export function siteAttrs(site: SiteCtx): Record<string, unknown> {
  const { native, row } = site
  const data = row.data
  const https = native.sslMode !== 'none'
  const maintenance = native.maintenanceMode
  const root = data.root_directory ?? '/'
  return {
    name: native.domain,
    status: maintenance ? 'maintenance' : data.deployment_status === 'finished' ? 'deployed' : 'installed',
    url: `${https ? 'https' : 'http'}://${native.domain}`,
    user: data.user || 'forge',
    https,
    web_directory: data.web_directory ?? '/public',
    root_directory: root,
    aliases: data.aliases ?? [],
    php_version: data.php_version ?? site.server.row.data.php_version ?? null,
    // Only a deployment in flight shows here; an idle site reads null, which is what `forge deploy` looks for.
    deployment_status: IN_FLIGHT.has(data.deployment_status) ? data.deployment_status : null,
    quick_deploy: data.quick_deploy ?? false,
    isolated: data.isolated ?? false,
    shared_paths: data.shared_paths ?? {},
    repository: {
      provider: data.repository_provider ?? 'custom',
      url: data.repository ?? null,
      branch: data.branch ?? null,
      status: data.repository ? 'installed' : null,
    },
    database: data.database ?? null,
    maintenance_mode: { enabled: maintenance, status: null },
    zero_downtime_deployments: data.zero_downtime_deployments ?? true,
    deployment_retention: data.deployment_retention ?? 4,
    deployment_script: data.deployment_script ?? null,
    wildcards: data.wildcards ?? false,
    app_type: APP_TYPES[data.type as string] ?? 'Custom',
    uses_envoyer: false,
    deployment_url: data.deploy_hook ?? null,
    healthcheck_url: data.healthcheck_endpoint ?? null,
    created_at: stamp(native.createdAt),
    updated_at: row.updatedAt,
  }
}

export function siteItem(call: ForgeCall, site: SiteCtx): ForgeItem {
  const item: ForgeItem = { id: site.id, attrs: siteAttrs(site), self: sitePath(call, site.server.id, site.id) }
  const include = call.query.include
  if (include) {
    const teamId = call.org.teamId
    item.rels = {}
    item.included = []
    if (include.includes('server')) {
      item.rels.server = { type: 'servers', id: site.server.id }
      item.included.push({ shape: 'ServerResource', item: { id: site.server.id, attrs: serverAttrs(site.server), self: serverPath(call, site.server.id) } })
    }
    if (include.includes('tags'))
      attachTags(teamId, item, site.row.data.tags)
    for (const [name, kind, shape, segment] of SITE_INCLUDES) {
      if (!include.includes(name))
        continue
      const rows = listRecords(teamId, kind, { serverId: site.server.id, siteId: site.id })
      item.rels[name] = rows.map(related => ({ type: segment, id: related.id }))
      for (const related of rows) {
        item.included.push({
          shape,
          item: {
            id: related.id,
            attrs: { ...related.data, name: related.name, status: related.status, created_at: related.createdAt, updated_at: related.updatedAt },
            self: `${sitePath(call, site.server.id, site.id)}/${kind === 'redirect-rule' ? 'redirect-rules' : 'security-rules'}/${related.id}`,
          },
        })
      }
    }
  }
  return item
}

const SITE_INCLUDES: Array<[name: string, kind: string, shape: string, type: string]> = [
  ['securityRules', 'security-rule', 'SecurityRuleResource', 'securityRules'],
  ['redirectRules', 'redirect-rule', 'RedirectRuleResource', 'redirect-rules'],
]

/** A list of servers or sites for the engine to page. */
export function contextList<T extends { id: number }>(rows: T[], toItem: (row: T) => ForgeItem): ForgeList<T> {
  return { rows, idOf: row => row.id, toItem }
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

/** Turn tag names into tag ids, creating the tags that are new. */
export function tagIds(teamId: string, names: unknown): number[] {
  if (!Array.isArray(names) || names.length === 0)
    return []
  const existing = new Map(listRecords(teamId, 'tag').map(tag => [tag.name, tag.id]))
  const ids: number[] = []
  for (const raw of names) {
    const name = String(raw).trim()
    if (!name)
      continue
    let id = existing.get(name)
    if (id === undefined) {
      id = insertRecord({ teamId, kind: 'tag', name }).id
      existing.set(name, id)
    }
    if (!ids.includes(id))
      ids.push(id)
  }
  return ids
}

function attachTags(teamId: string, item: ForgeItem, ids: unknown): void {
  const wanted = Array.isArray(ids) ? ids as number[] : []
  const tags = wanted.length ? listRecords(teamId, 'tag').filter(tag => wanted.includes(tag.id)) : []
  item.rels!.tags = tags.map(tag => ({ type: 'tags', id: tag.id }))
  for (const tag of tags)
    item.included!.push({ raw: { id: String(tag.id), type: 'tags', attributes: { name: tag.name } } })
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

/**
 * Record something that was done to a server, the way Forge's event log
 * does. The description is what shows in `server:events`-style listings.
 */
export function recordEvent(call: ForgeCall, serverId: number, description: string, output = '', siteId = 0): void {
  insertRecord({
    teamId: call.org.teamId,
    kind: 'event',
    serverId,
    siteId,
    name: description,
    data: { ran_as: 'forge', initiated_by: call.ctx.actorEmail, output: output || `${description}\nFinished at ${timestamp()}.` },
  })
}

/** A site as the scripts that run on its server take it. */
export function remoteSite(site: SiteCtx): { domain: string, user: string, webDirectory: string, php: string | null } {
  const data = site.row.data
  const php = String(data.php_version ?? site.server.row.data.php_version ?? '').match(/^php(\d)(\d)$/)
  const serves = data.type !== 'static-html' && data.type !== 'other' && data.type !== 'custom'
  return {
    // The name the site was made with, which its directory and its files on
    // the server are called by. It stays put when another domain becomes
    // the primary one.
    domain: data.root_name ?? site.native.domain,
    user: data.user || 'forge',
    webDirectory: data.web_directory ?? '/public',
    php: php && serves ? `${php[1]}.${php[2]}` : null,
  }
}

export function scopeOfServer(server: ServerCtx): ForgeScope {
  return { serverId: server.id }
}
