/**
 * Servers: creating and removing them, the things done to a whole server
 * (reboot, restart a service, archive), and the server-level resources that
 * have no InfraHQ counterpart of their own and are kept by this API: SSH
 * keys, firewall rules, monitors, nginx templates and logs.
 */
import type { ForgeCall, ForgeItem } from '../engine'
import type { ForgeRow } from '../store'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { isValidIpv4Address } from '../../../../Support/crypto'
import { deleteServer, updateServer } from '../../../../Support/state-store'
import { configureServerFirewall, provisionServer } from '../../../ForgeServerService'
import {
  allServers,
  contextList,
  nativeProvider,
  recordEvent,
  serverById,
  serverItem,
  serverOf,
  siteById,
  sitePath,
  tagIds,
} from '../context'
import { idParam, rowList } from '../engine'
import { decodeCursor, invalid, invalidField, notFound, readBody } from '../http'
import { on } from '../registry'
import { resource } from '../resource'
import { deleteRecord, deleteScope, findRecord, insertRecord, listRecords, pageRecords, seal, updateRecord } from '../store'
import { credentialOf } from './credentials'
import { catalogDefaults, catalogHas, catalogSize } from './providers'
import { installPhpVersion } from './php'

// ---------------------------------------------------------------------------
// Listing and creating
// ---------------------------------------------------------------------------

function activeServers(call: ForgeCall, archived: boolean) {
  return allServers(call.org.teamId).filter(server => Boolean(server.row.data.archived) === archived)
}

on('GET @/servers', call => contextList(activeServers(call, false), server => serverItem(call, server)))

on('POST @/servers', (call) => {
  const body = call.body
  const provider = nativeProvider(body.provider)
  if (!provider)
    throw invalidField('provider', 'The selected provider is invalid.')

  // The provider block is read from the raw body as well: Forge's schema does
  // not list a region or size for every provider, but each one takes them.
  const block: Record<string, any> = { ...(readBody(call.request)[body.provider] ?? {}), ...(body[body.provider] ?? {}) }
  const errors: Record<string, string[]> = {}
  const custom = body.provider === 'custom'

  if (custom && !block.ip_address)
    errors['custom.ip_address'] = ['The custom.ip address field is required.']
  else if (custom && !isValidIpv4Address(String(block.ip_address)))
    errors['custom.ip_address'] = ['The custom.ip address field must be a valid IPv4 address.']

  const defaults = catalogDefaults(body.provider)
  const region = String(block.region_id ?? defaults.region ?? 'custom')
  const sizeCode = String(block.size_id ?? defaults.size ?? 'custom')
  const offered = catalogHas(body.provider, block.region_id, block.size_id)
  if (!offered.region)
    errors[`${body.provider}.region_id`] = [`The selected ${body.provider}.region id is invalid.`]
  if (!offered.size)
    errors[`${body.provider}.size_id`] = [`The selected ${body.provider}.size id is invalid.`]

  let accountId: string | undefined
  if (body.credential_id !== undefined) {
    try {
      const credential = credentialOf(call, body.credential_id)
      if (credential.account.provider !== provider)
        errors.credential_id = ['The selected credential id belongs to a different provider.']
      accountId = credential.account.id
    }
    catch {
      errors.credential_id = ['The selected credential id is invalid.']
    }
  }
  if (body.recipe_id != null && !findRecord(call.org.teamId, 'recipe', body.recipe_id))
    errors.recipe_id = ['The selected recipe id is invalid.']
  if (allServers(call.org.teamId).some(server => server.native.name === body.name))
    errors.name = ['The name has already been taken.']
  if (Object.keys(errors).length)
    throw invalid(errors)

  const size = catalogSize(body.provider, sizeCode)
  const runsPhp = body.type === 'app' || body.type === 'web' || body.type === 'worker'
  const phpVersion: string | null = body.php_version ?? (runsPhp ? 'php84' : null)

  const { server: native } = provisionServer({
    name: body.name,
    provider,
    region,
    instanceType: sizeCode,
    vcpus: size?.cpus ?? defaults.cpus,
    memoryGb: size ? Math.max(1, Math.round(size.ram / 1024)) : defaults.ramGb,
    diskGb: block.disk_size ?? size?.disk ?? defaults.disk,
    ipv4: custom ? String(block.ip_address) : undefined,
    sshUser: 'forge',
    osImage: `ubuntu-${body.ubuntu_version}`,
    proxyEngine: 'nginx',
    runtimeStack: [...(phpVersion ? [phpVersion] : []), 'nginx', ...(body.database_type ? [body.database_type] : []), 'redis', 'fail2ban'],
    accountId,
  }, call.ctx)

  const row = insertRecord({
    teamId: call.org.teamId,
    kind: 'server',
    nativeId: native.id,
    data: {
      type: body.type,
      provider: body.provider,
      ubuntu_version: body.ubuntu_version,
      php_version: phpVersion,
      database_type: body.database_type ?? null,
      credential_id: body.credential_id ?? null,
      ssh_port: block.ssh_port ?? 22,
      private_ip_address: block.private_ip_address ?? null,
      tags: tagIds(call.org.teamId, body.tags),
    },
  })
  const server = { id: row.id, row, native }
  if (phpVersion)
    installPhpVersion(call, server.id, phpVersion)
  if (body.team_id != null) {
    const team = findRecord(call.org.teamId, 'team', body.team_id)
    if (team)
      updateRecord(team, { data: { servers: [...(team.data.servers ?? []), server.id] } })
  }
  recordEvent(call, server.id, `Provisioning server ${native.name}.`)
  if (body.recipe_id != null) {
    const recipe = findRecord(call.org.teamId, 'recipe', body.recipe_id)!
    recordEvent(call, server.id, `Running recipe ${recipe.name}.`)
  }
  return serverItem(call, server)
})

on('GET @$', call => serverItem(call, serverOf(call)))

on('PUT @$', (call) => {
  const server = serverOf(call)
  const body = call.body
  if (body.ip_address !== undefined && !isValidIpv4Address(body.ip_address))
    throw invalidField('ip_address', 'The ip address field must be a valid IPv4 address.')
  if (body.name !== undefined && allServers(call.org.teamId).some(other => other.id !== server.id && other.native.name === body.name))
    throw invalidField('name', 'The name has already been taken.')
  if (body.name !== undefined || body.ip_address !== undefined) {
    updateServer(server.native.id, { name: body.name, ipv4: body.ip_address }, call.org.teamId)
    server.native.name = body.name ?? server.native.name
    server.native.ipv4 = body.ip_address ?? server.native.ipv4
  }
  const data: Record<string, any> = {}
  if (body.private_ip_address !== undefined)
    data.private_ip_address = body.private_ip_address
  if (body.timezone !== undefined)
    data.timezone = body.timezone
  if (body.tags !== undefined)
    data.tags = tagIds(call.org.teamId, body.tags)
  updateRecord(server.row, { data })
  return serverItem(call, server)
})

on('DELETE @$', (call) => {
  const server = serverOf(call)
  deleteServer(server.native.id, call.org.teamId)
  deleteScope(call.org.teamId, { serverId: server.id })
  deleteRecord(server.row)
})

// ---------------------------------------------------------------------------
// Archives
// ---------------------------------------------------------------------------

on('GET @/servers/archives', call => contextList(activeServers(call, true), server => serverItem(call, server)))

on('POST @/servers/archives', (call) => {
  let server
  try {
    server = serverById(call.org.teamId, call.body.server_id)
  }
  catch {
    throw invalidField('server_id', 'The selected server id is invalid.')
  }
  updateRecord(server.row, { data: { archived: true } })
  recordEvent(call, server.id, `Archiving server ${server.native.name}.`)
})

on('DELETE @/servers/archives/{server}', (call) => {
  const server = serverOf(call)
  if (!server.row.data.archived)
    throw notFound()
  updateRecord(server.row, { data: { archived: false } })
  recordEvent(call, server.id, `Restoring server ${server.native.name} from the archive.`)
})

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

on('POST @$/actions', (call) => {
  const server = serverOf(call)
  recordEvent(call, server.id, call.body.action === 'reboot' ? 'Rebooting server.' : 'Power cycling server.')
})

const SERVICES: Record<string, string> = {
  nginx: 'Nginx',
  postgres: 'Postgres',
  redis: 'Redis',
  mysql: 'MySQL',
  php: 'PHP',
  supervisor: 'Supervisor',
}

const VERBS: Record<string, string> = { reboot: 'Restarting', stop: 'Stopping', reload: 'Reloading' }

for (const [service, label] of Object.entries(SERVICES)) {
  on(`POST @$/services/${service}/actions`, (call) => {
    const server = serverOf(call)
    const subject = service === 'php' ? `${label} ${String(call.body.version).replace(/^php(\d)(\d)$/, '$1.$2')}` : label
    recordEvent(call, server.id, `${VERBS[call.body.action]} ${subject}.`)
  })
}

// ---------------------------------------------------------------------------
// Network
// ---------------------------------------------------------------------------

on('GET @$/network', (call) => {
  const server = serverOf(call)
  const ids = (server.row.data.network ?? []) as number[]
  return allServers(call.org.teamId).filter(other => ids.includes(other.id)).map(other => serverItem(call, other))
})

on('PUT @$/network', (call) => {
  const server = serverOf(call)
  const known = new Set(allServers(call.org.teamId).map(other => other.id))
  const ids = call.body.servers as number[]
  ids.forEach((id, index) => {
    if (!known.has(id) || id === server.id)
      throw invalidField(`servers.${index}`, `The selected servers.${index} is invalid.`)
  })
  updateRecord(server.row, { data: { network: [...new Set(ids)] } })
  recordEvent(call, server.id, 'Updating server network.')
})

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

function eventItem(call: ForgeCall, row: ForgeRow): ForgeItem {
  const item: ForgeItem = {
    id: row.id,
    attrs: {
      description: row.name,
      ran_as: row.data.ran_as ?? null,
      initiated_by: row.data.initiated_by ?? null,
      created_at: row.createdAt,
      updated_at: row.updatedAt,
    },
    self: `orgs/${call.org.slug}/servers/${row.serverId}/events/${row.id}`,
  }
  if (call.query.include?.includes('site') && row.siteId) {
    try {
      const site = siteById(call.org.teamId, row.siteId)
      item.rels = { site: { type: 'sites', id: site.id } }
      item.included = [{ shape: 'SiteResource', item: { id: site.id, attrs: { name: site.native.domain }, self: sitePath(call, site.server.id, site.id) } }]
    }
    catch {
      item.rels = { site: null }
    }
  }
  return item
}

function events(call: ForgeCall, scope: { serverId?: number }) {
  const { filters, sort, cursor, size } = call.query
  const toItem = (row: ForgeRow): ForgeItem => eventItem(call, row)
  if (!filters && !sort)
    return rowList(pageRecords(call.org.teamId, 'event', scope, Number(decodeCursor(cursor)?.id ?? 0), size, true), toItem, true, true)
  return rowList(listRecords(call.org.teamId, 'event', scope, true), toItem, false, true)
}

function eventOf(call: ForgeCall): ForgeRow {
  const server = serverOf(call)
  const row = findRecord(call.org.teamId, 'event', idParam(call, 'event'))
  if (!row || row.serverId !== server.id)
    throw notFound()
  return row
}

on('GET @/events', call => events(call, {}))
on('GET @$/events', call => events(call, { serverId: serverOf(call).id }))
on('GET @$/events/{event}', call => eventItem(call, eventOf(call)))
on('GET @$/events/{event}/output', (call) => {
  const row = eventOf(call)
  return { id: row.id, attrs: { output: row.data.output ?? '' }, self: `orgs/${call.org.slug}/servers/${row.serverId}/events/${row.id}/output` }
})

// ---------------------------------------------------------------------------
// The server's own key
// ---------------------------------------------------------------------------

/** OpenSSH wire format for an ed25519 public key, and its SHA256 fingerprint. */
function openSshPublicKey(raw: Buffer, comment: string): { publicKey: string, fingerprint: string } {
  const type = Buffer.from('ssh-ed25519')
  const blob = Buffer.concat([lengthPrefix(type.length), type, lengthPrefix(raw.length), raw])
  return {
    publicKey: `ssh-ed25519 ${blob.toString('base64')} ${comment}`,
    fingerprint: `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`,
  }
}

function lengthPrefix(length: number): Buffer {
  const buffer = Buffer.alloc(4)
  buffer.writeUInt32BE(length)
  return buffer
}

function issueServerKey(call: ForgeCall): ForgeItem {
  const server = serverOf(call)
  if (call.op.m === 'PUT' || !server.row.data.local_public_key) {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    // The last 32 bytes of the DER encoding are the raw public key.
    const raw = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)
    const key = openSshPublicKey(raw, `worker@${server.native.name}`)
    updateRecord(server.row, {
      data: {
        local_public_key: key.publicKey,
        local_key_fingerprint: key.fingerprint,
        local_private_key_sealed: seal(privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()),
      },
    })
    if (call.op.m === 'PUT')
      recordEvent(call, server.id, 'Regenerating server key.')
  }
  return {
    id: server.id,
    attrs: { public_key: server.row.data.local_public_key, fingerprint: server.row.data.local_key_fingerprint },
    self: `orgs/${call.org.slug}/servers/${server.id}/key`,
  }
}

on('GET @$/key', issueServerKey)
on('PUT @$/key', issueServerKey)

// ---------------------------------------------------------------------------
// SSH keys, firewall rules, monitors, nginx templates
// ---------------------------------------------------------------------------

const SSH_KEY = /^(?:ssh-(?:rsa|ed25519|dss)|ecdsa-sha2-nistp(?:256|384|521)|sk-(?:ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com) [A-Za-z0-9+/]+=*(?: .*)?$/

resource({
  kind: 'ssh-key',
  route: '@$/ssh-keys',
  param: 'key',
  ops: 'lcrd',
  label: 'SSH key',
  unique: 'name',
  create: (call) => {
    const key = String(call.body.key).trim()
    if (!SSH_KEY.test(key))
      throw invalidField('key', 'The key field must be a valid SSH public key.')
    const [type, blob] = key.split(' ')
    return {
      name: call.body.name,
      status: 'installed',
      data: {
        // The Forge CLI sends `username`; the API documents `user`.
        user: call.body.user ?? readBody(call.request).username ?? 'forge',
        type,
        fingerprint: `SHA256:${createHash('sha256').update(Buffer.from(blob!, 'base64')).digest('base64').replace(/=+$/, '')}`,
        public_key: key,
      },
    }
  },
  attrs: row => ({ name: row.name, user: row.data.user, status: row.status, created_by: null, created_at: row.createdAt, updated_at: row.updatedAt }),
})

/**
 * Firewall rules are kept here, and the ports of the `allow` rules that are
 * open to everyone are pushed to the server's InfraHQ firewall, so both views
 * of the server agree on what is reachable.
 */
function syncFirewall(call: ForgeCall, serverId: number): void {
  const server = serverById(call.org.teamId, serverId)
  const ports = new Set<number>([22, 80, 443])
  for (const rule of listRecords(call.org.teamId, 'firewall-rule', { serverId })) {
    if (rule.data.type !== 'allow' || rule.data.ip_address)
      continue
    for (const part of String(rule.data.port ?? '').split(',')) {
      const [from, to = from] = part.split(':').map(Number)
      if (!Number.isInteger(from) || !Number.isInteger(to) || to! - from! > 1024)
        continue
      for (let port = from!; port <= to!; port++)
        ports.add(port)
    }
  }
  configureServerFirewall(server.native.id, [...ports], call.ctx)
}

const PORT = /^\d{1,5}(?::\d{1,5})?(?:,\d{1,5}(?::\d{1,5})?)*$/

resource({
  kind: 'firewall-rule',
  route: '@$/firewall-rules',
  param: 'rule',
  ops: 'lcrd',
  label: 'firewall rule',
  create: (call) => {
    const { name, port, ip_address, type } = call.body
    if (port != null && port !== '' && !PORT.test(port))
      throw invalidField('port', 'The port field format is invalid.')
    return { name, status: 'installed', data: { port: port || null, ip_address: ip_address || null, type } }
  },
  created: (call, _row, scoped) => syncFirewall(call, scoped.serverId),
  removed: (call, _row, scoped) => syncFirewall(call, scoped.serverId),
})

resource({
  kind: 'monitor',
  route: '@$/monitors',
  param: 'monitor',
  ops: 'lcrd',
  label: 'monitor',
  create: call => ({
    status: 'installed',
    data: {
      type: call.body.type,
      operator: call.body.operator,
      threshold: call.body.threshold,
      minutes: call.body.minutes ?? null,
      notify: call.body.notify,
      state: 'OK',
      state_changed_at: null,
    },
  }),
})

resource({
  kind: 'nginx-template',
  route: '@$/nginx/templates',
  param: 'nginxTemplate',
  ops: 'lcrud',
  unique: 'name',
})

// ---------------------------------------------------------------------------
// Logs
// ---------------------------------------------------------------------------

/** The log files Forge exposes for a server, by key. */
const LOG_FILES: Record<string, string> = {
  'nginx-access': '/var/log/nginx/access.log',
  'nginx-error': '/var/log/nginx/error.log',
  'redis-server': '/var/log/redis/redis-server.log',
  'meilisearch': '/var/log/meilisearch/meilisearch.log',
  'unattended-upgrades': '/var/log/unattended-upgrades/unattended-upgrades.log',
  'ssh': '/var/log/auth.log',
  'database-mysql': '/var/log/mysql/error.log',
  'database-mariadb': '/var/log/mysql/error.log',
  'database-postgresql': '/var/log/postgresql/postgresql.log',
  'php-5': '/var/log/php5-fpm.log',
}
// PHP logs go by `php-8.4`; the Forge CLI asks for `php84`, so both resolve.
for (const version of ['5.6', '7.0', '7.1', '7.2', '7.3', '7.4', '8.0', '8.1', '8.2', '8.3', '8.4', '8.5', '8.6']) {
  LOG_FILES[`php-${version}`] = `/var/log/php${version}-fpm.log`
  LOG_FILES[`php${version.replace('.', '')}`] = `/var/log/php${version}-fpm.log`
}

/**
 * A server log is whatever was last collected for that file. Until an agent
 * has reported one it reads as empty, which is also what a freshly rotated
 * log looks like.
 */
function logRow(call: ForgeCall, serverId: number, key: string): ForgeRow | null {
  return listRecords(call.org.teamId, 'server-log', { serverId }).find(row => row.name === key) ?? null
}

on('GET @$/logs/{key}', (call) => {
  const server = serverOf(call)
  const key = call.params.key ?? ''
  if (!LOG_FILES[key])
    throw notFound()
  return {
    id: key,
    attrs: { content: logRow(call, server.id, key)?.data.content ?? '', path: LOG_FILES[key] },
    self: `orgs/${call.org.slug}/servers/${server.id}/logs/${key}`,
  }
})

on('DELETE @$/logs/{key}', (call) => {
  const server = serverOf(call)
  const key = call.params.key ?? ''
  if (!LOG_FILES[key])
    throw notFound()
  const row = logRow(call, server.id, key)
  if (row)
    deleteRecord(row)
  recordEvent(call, server.id, `Clearing log ${LOG_FILES[key]}.`)
})
