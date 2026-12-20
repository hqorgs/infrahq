/**
 * PHP on a server: which versions are installed, which one the CLI and new
 * sites use, and the settings Forge lets you change without editing files.
 */
import type { ServerCtx } from '../context'
import type { ForgeCall, ForgeItem } from '../engine'
import type { ForgeRow } from '../store'
import { phpVersionItem, recordEvent, serverOf } from '../context'
import { conflict, invalidField } from '../http'
import { on } from '../registry'
import { act, isLinked } from '../remote'
import * as scripts from '../remote-scripts'
import { resource } from '../resource'
import { deleteRecord, findRecordByName, insertRecord, listRecords, patchRecord, updateRecord } from '../store'

/** `php84` to `8.4`. Forge names versions both ways depending on the endpoint. */
export function dotted(version: string): string {
  if (version === 'php5' || version === 'php56-old')
    return '5.6'
  const match = /^php(\d)(\d)$/.exec(version)
  return match ? `${match[1]}.${match[2]}` : version
}

function compact(version: string): string {
  return `php${version.replace('.', '')}`
}

const PATCH: Record<string, string> = { '8.6': '8.6.0', '8.5': '8.5.1', '8.4': '8.4.16', '8.3': '8.3.29', '8.2': '8.2.30', '8.1': '8.1.34', '8.0': '8.0.30', '7.4': '7.4.33' }

/** Record a PHP version as installed, and optionally make it a default. */
export function installPhpVersion(call: ForgeCall, serverId: number, version: string): ForgeRow {
  const number = dotted(version)
  return findRecordByName(call.org.teamId, 'php-version', { serverId }, number) ?? insertRecord({
    teamId: call.org.teamId,
    kind: 'php-version',
    serverId,
    name: number,
    status: 'installed',
    data: { version: number, binary_name: `php${number}`, patch_version: PATCH[number] ?? null, package_version: PATCH[number] ?? null },
  })
}

/**
 * Install a PHP version on a server. On a linked server the packages really
 * are installed, and the version reads `installing` until they are.
 */
export function installPhpOn(call: ForgeCall, server: ServerCtx, version: string): ForgeRow {
  const row = installPhpVersion(call, server.id, version)
  const number = dotted(version)
  const handed = act(call, server, `Installing PHP ${number}.`, isLinked(server)
    ? {
        script: () => scripts.installPhp(number),
        timeoutMs: 20 * 60_000,
        done: result => void patchRecord(row.id, { status: result.ok ? 'installed' : 'failed' }),
        unfinished: { records: [{ id: row.id, status: 'failed' }] },
      }
    : undefined)
  if (handed)
    updateRecord(row, { status: 'installing' })
  return row
}

const versions = resource({
  kind: 'php-version',
  route: '@$/php/versions',
  param: 'phpVersion',
  ops: 'lr',
  attrs: row => ({ ...row.data, status: row.status, created_at: row.createdAt, updated_at: row.updatedAt }),
})

on('POST @$/php/versions', (call) => {
  const server = serverOf(call)
  const number = dotted(call.body.version)
  if (findRecordByName(call.org.teamId, 'php-version', { serverId: server.id }, number))
    throw invalidField('version', 'The version has already been taken.')
  installPhpOn(call, server, call.body.version)
  const data: Record<string, any> = {}
  if (call.body.cli_default)
    data.php_cli_version = compact(number)
  if (call.body.site_default || !server.row.data.php_version)
    data.php_version = compact(number)
  if (Object.keys(data).length)
    updateRecord(server.row, { data })
})

// Updating a version patches it to the latest release of its series.
on('PUT @$/php/versions/{phpVersion}', (call) => {
  const { row, scoped } = versions.find(call)
  updateRecord(row, { data: { patch_version: PATCH[row.name ?? ''] ?? row.data.patch_version } })
  recordEvent(call, scoped.serverId, `Patching PHP ${row.name}.`)
})

on('DELETE @$/php/versions/{phpVersion}', (call) => {
  const server = serverOf(call)
  const { row } = versions.find(call)
  const name = compact(row.name ?? '')
  if (server.row.data.php_version === name || server.row.data.php_cli_version === name)
    throw conflict(`PHP ${row.name} is the default version for this server and cannot be removed.`)
  deleteRecord(row)
  act(call, server, `Removing PHP ${row.name}.`, { script: () => scripts.removePhp(row.name ?? '') })
})

// ---------------------------------------------------------------------------
// Default versions
// ---------------------------------------------------------------------------

function defaultVersion(which: 'php_cli_version' | 'php_version', segment: string) {
  on(`GET @$/php/${segment}`, (call): ForgeItem => {
    const server = serverOf(call)
    const name = server.row.data[which] ?? server.row.data.php_version
    const row = name ? findRecordByName(call.org.teamId, 'php-version', { serverId: server.id }, dotted(name)) : null
    if (!row)
      throw conflict('PHP is not installed on this server.')
    return phpVersionItem(call, server.id, row)
  })
  on(`PUT @$/php/${segment}`, (call) => {
    const server = serverOf(call)
    const number = call.body.php_version as string
    if (!findRecordByName(call.org.teamId, 'php-version', { serverId: server.id }, number))
      throw invalidField('php_version', 'The selected php version is not installed on this server.')
    updateRecord(server.row, { data: { [which]: compact(number) } })
    if (which === 'php_cli_version')
      act(call, server, `Using PHP ${number} on the CLI.`, { script: () => scripts.defaultPhp(number) })
    else
      recordEvent(call, server.id, `Using PHP ${number} for new sites.`)
  })
}

defaultVersion('php_cli_version', 'cli-version')
defaultVersion('php_version', 'site-version')

// ---------------------------------------------------------------------------
// Configuration files
// ---------------------------------------------------------------------------

const CONFIG_DEFAULTS: Record<string, (version: string) => string> = {
  fpm: version => `; /etc/php/${version}/fpm/php.ini\nmemory_limit = 512M\nupload_max_filesize = 100M\npost_max_size = 100M\nmax_execution_time = 60\n`,
  cli: version => `; /etc/php/${version}/cli/php.ini\nmemory_limit = -1\nmax_execution_time = 0\n`,
  pool: version => `; /etc/php/${version}/fpm/pool.d/www.conf\n[www]\nuser = forge\ngroup = forge\nlisten = /run/php/php${version}-fpm.sock\npm = dynamic\npm.max_children = 20\n`,
}

const CONFIG_LABELS: Record<string, string> = { fpm: 'FPM', cli: 'CLI', pool: 'pool' }

for (const config of ['fpm', 'cli', 'pool']) {
  on(`GET @$/php/versions/{phpVersion}/configs/${config}`, (call) => {
    const { row, scoped } = versions.find(call)
    return {
      id: row.id,
      attrs: { configuration: row.data[`config_${config}`] ?? CONFIG_DEFAULTS[config]!(row.name ?? '') },
      self: `${scoped.base}/php/versions/${row.id}/configs/${config}`,
    }
  })
  on(`PUT @$/php/versions/{phpVersion}/configs/${config}`, (call) => {
    const { row, scoped } = versions.find(call)
    updateRecord(row, { data: { [`config_${config}`]: call.body.config } })
    recordEvent(call, scoped.serverId, `Updating PHP ${row.name} ${CONFIG_LABELS[config]} configuration.`)
  })
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function setting(segment: string, field: 'max_upload_size' | 'max_execution_time', label: string) {
  on(`GET @$/php/${segment}`, (call) => {
    const server = serverOf(call)
    return {
      id: server.id,
      attrs: { [field]: server.row.data[`php_${field}`] ?? null },
      self: `orgs/${call.org.slug}/servers/${server.id}/php/${segment}`,
    }
  })
  on(`PUT @$/php/${segment}`, (call) => {
    const server = serverOf(call)
    if (call.body[field] == null)
      throw invalidField(field, `The ${field.replace(/_/g, ' ')} field is required.`)
    updateRecord(server.row, { data: { [`php_${field}`]: call.body[field] } })
    recordEvent(call, server.id, `Updating PHP ${label}.`)
  })
}

setting('max-upload-size', 'max_upload_size', 'max upload size')
setting('max-execution-time', 'max_execution_time', 'max execution time')

on('GET @$/php/opcache', (call) => {
  const server = serverOf(call)
  return {
    id: server.id,
    attrs: { opcache_enabled: Boolean(server.row.data.opcache_enabled) },
    self: `orgs/${call.org.slug}/servers/${server.id}/php/opcache`,
  }
})

on('POST @$/php/opcache', (call) => {
  const server = serverOf(call)
  updateRecord(server.row, { data: { opcache_enabled: true } })
  recordEvent(call, server.id, 'Enabling OPcache.')
})

on('DELETE @$/php/opcache', (call) => {
  const server = serverOf(call)
  updateRecord(server.row, { data: { opcache_enabled: false } })
  recordEvent(call, server.id, 'Disabling OPcache.')
})

/** The PHP versions installed on a server, as their dotted numbers. */
export function installedPhp(call: ForgeCall, serverId: number): string[] {
  return listRecords(call.org.teamId, 'php-version', { serverId }).map(row => row.name ?? '')
}
