/**
 * What belongs to a site: domains and their certificates, commands,
 * heartbeats, package credentials, redirect and security rules, and the
 * Laravel integrations.
 */
import type { SiteCtx } from '../context'
import type { ForgeCall, ForgeItem, ForgeList } from '../engine'
import type { ForgeRow } from '../store'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { updateSite } from '../../../../Support/state-store'
import { runSafeRemoteCommand } from '../../../ForgeServerService'
import { recordEvent, remoteSite, siteOf, sitePath } from '../context'
import { idParam, rowList } from '../engine'
import { conflict, invalid, invalidField, notFound } from '../http'
import { on } from '../registry'
import { act, isLinked } from '../remote'
import * as scripts from '../remote-scripts'
import { resource } from '../resource'
import { reconfigure, siteTask } from '../site-config'
import { deleteRecord, findRecord, getRecordById, insertRecord, listRecords, patchRecord, seal, timestamp, unseal, updateRecord } from '../store'
import { createIntegrationProcess, createSchedulerJob, removeJob, removeProcess } from './processes'
import { isCron } from './schedule'
import { isDomain, nginxConfig } from './sites'

// ---------------------------------------------------------------------------
// Domains
// ---------------------------------------------------------------------------

function domainRows(call: ForgeCall, site: SiteCtx): ForgeRow[] {
  return listRecords(call.org.teamId, 'domain', { serverId: site.server.id, siteId: site.id })
}

function syncAliases(call: ForgeCall, site: SiteCtx): void {
  updateRecord(site.row, { data: { aliases: domainRows(call, site).filter(row => row.data.type !== 'primary').map(row => row.name) } })
}

/** What a change to one of a site's parts does on a linked server: its configuration is written again. */
function rewritten(call: ForgeCall): ReturnType<typeof siteTask> {
  return siteTask(call.org.teamId, siteOf(call))
}

const domains = resource({
  kind: 'domain',
  route: '@$%/domains',
  param: 'domainRecord',
  ops: 'lcru',
  updateVerb: 'PATCH',
  label: 'domain',
  create: (call, scoped) => {
    const name = String(call.body.name).trim().toLowerCase()
    if (!isDomain(name))
      throw invalidField('name', 'The name field must be a valid domain.')
    if (listRecords(call.org.teamId, 'domain', { serverId: scoped.serverId }).some(row => row.name === name))
      throw invalidField('name', 'The name has already been taken.')
    return {
      name,
      status: 'enabled',
      data: { type: 'alias', www_redirect_type: call.body.www_redirect_type, allow_wildcard_subdomains: call.body.allow_wildcard_subdomains },
    }
  },
  created: call => syncAliases(call, siteOf(call)),
  update: (call, row) => ({
    data: {
      www_redirect_type: call.body.www_redirect_type,
      allow_wildcard_subdomains: call.body.allow_wildcard_subdomains ?? row.data.allow_wildcard_subdomains,
    },
  }),
  // On a linked server a name is one the site really answers to.
  remote: { created: rewritten, updated: rewritten },
})

on('DELETE @$%/domains/{domainRecord}', (call) => {
  const site = siteOf(call)
  const { row } = domains.find(call)
  if (row.data.type === 'primary')
    throw conflict('The primary domain of a site cannot be removed. Mark another domain as primary first.')
  const certificates = listRecords(call.org.teamId, 'certificate', { siteId: site.id, parentId: row.id })
  for (const certificate of certificates)
    deleteRecord(certificate)
  deleteRecord(row)
  syncAliases(call, site)
  // nginx stops naming the certificates before their files go.
  reconfigure(call, site, `Removing domain ${row.name}.`)
  for (const certificate of certificates)
    forgetCertificate(call, site, row, certificate)
})

on('GET @$%/domains/{domainRecord}/configurations', (call) => {
  const site = siteOf(call)
  const { row } = domains.find(call)
  const records: ForgeItem[] = [{ id: 1, attrs: { type: 'A', name: row.name, value: site.server.native.ipv4, ttl: 300 } }]
  if (row.data.www_redirect_type !== 'none')
    records.push({ id: 2, attrs: { type: 'CNAME', name: `www.${row.name}`, value: row.name, ttl: 300 } })
  if (row.data.allow_wildcard_subdomains)
    records.push({ id: 3, attrs: { type: 'A', name: `*.${row.name}`, value: site.server.native.ipv4, ttl: 300 } })
  return records
})

on('POST @$%/domains/{domainRecord}/actions', (call) => {
  const site = siteOf(call)
  const { row } = domains.find(call)
  const action = call.body.action as string
  if (action === 'mark-as-primary') {
    if (row.data.type !== 'primary') {
      for (const other of domainRows(call, site)) {
        if (other.data.type === 'primary')
          updateRecord(other, { data: { type: 'alias' } })
      }
      updateRecord(row, { data: { type: 'primary' }, status: 'enabled' })
      // The site is known by its primary domain everywhere else in InfraHQ.
      updateSite(site.native.id, { domain: row.name! }, call.org.teamId)
      syncAliases(call, site)
    }
  }
  else {
    if (action === 'disable' && row.data.type === 'primary')
      throw conflict('The primary domain of a site cannot be disabled.')
    updateRecord(row, { status: action === 'enable' ? 'enabled' : 'disabled' })
  }
  reconfigure(call, site, `Updating domain ${row.name} (${action}).`)
})

on('GET @$%/domains/{domainRecord}/nginx', (call) => {
  const site = siteOf(call)
  const { row, scoped } = domains.find(call)
  return { id: row.id, attrs: { content: row.data.nginx_config ?? nginxConfig(site, row.name!) }, self: `${scoped.base}/domains/${row.id}/nginx` }
})

on('PUT @$%/domains/{domainRecord}/nginx', (call) => {
  const { row, scoped } = domains.find(call)
  updateRecord(row, { data: { nginx_config: call.body.config } })
  recordEvent(call, scoped.serverId, `Updating nginx configuration of ${row.name}.`, '', scoped.siteId)
})

// ---------------------------------------------------------------------------
// Certificates
// ---------------------------------------------------------------------------

function certificateItem(row: ForgeRow): ForgeItem {
  return {
    id: row.id,
    attrs: {
      type: row.data.type,
      verification_method: row.data.verification_method ?? null,
      key_type: row.data.key_type ?? null,
      preferred_chain: row.data.preferred_chain ?? null,
      request_status: 'created',
      status: row.status,
      active: Boolean(row.data.active),
      created_at: row.createdAt,
      updated_at: row.updatedAt,
    },
  }
}

function certificatesOf(call: ForgeCall, site: SiteCtx, domain?: ForgeRow): ForgeRow[] {
  return listRecords(call.org.teamId, 'certificate', domain ? { siteId: site.id, parentId: domain.id } : { siteId: site.id })
}

function certificateOf(call: ForgeCall, site: SiteCtx, domain: ForgeRow): ForgeRow {
  const row = findRecord(call.org.teamId, 'certificate', idParam(call, 'certificate'))
  if (!row || row.siteId !== site.id || row.parentId !== domain.id)
    throw notFound()
  return row
}

/**
 * Make one certificate the active one for its domain, or none of them. The
 * site's TLS mode in InfraHQ follows whether any of its domains is secured.
 */
function activate(call: ForgeCall, site: SiteCtx, domain: ForgeRow, active: ForgeRow | null): void {
  for (const row of certificatesOf(call, site, domain)) {
    const shouldBeActive = row.id === active?.id
    if (Boolean(row.data.active) !== shouldBeActive)
      updateRecord(row, { data: { active: shouldBeActive } })
  }
  const secured = certificatesOf(call, site).filter(row => row.data.active)
  const managed = secured.some(row => row.data.type === 'letsencrypt')
  updateSite(site.native.id, {
    sslMode: secured.length === 0 ? 'none' : managed ? 'letsencrypt' : 'custom',
    // The date the certificate itself gives, where the server has read it.
    sslExpiresAt: secured.length ? (secured.map(row => row.data.expires_at).filter(Boolean).sort()[0] ?? new Date(Date.now() + 90 * 86_400_000).toISOString()) : undefined,
  }, call.org.teamId)
}

/**
 * Put a new certificate on a linked server. It reads `installing` until the
 * server has it, and `failed` if it could not be had: a key that is not the
 * certificate's, a name Let's Encrypt could not reach. Returns whether the
 * server was given anything to do.
 */
function installCertificate(call: ForgeCall, site: SiteCtx, domain: ForgeRow, row: ForgeRow, source: ForgeRow | null): boolean {
  if (!isLinked(site.server) || row.data.type === 'csr')
    return false
  const target = remoteSite(site)
  const name = domain.name!
  const type = row.data.type as string
  let files: { certificate: string, key: string }
  let script: () => string
  if (type === 'letsencrypt' && row.data.verification_method === 'http-01') {
    files = scripts.letsEncryptPaths(name)
    const names = domain.data.www_redirect_type && domain.data.www_redirect_type !== 'none' ? [name, `www.${name}`] : [name]
    script = () => scripts.letsEncrypt(target, names, { keyType: row.data.key_type, preferredChain: row.data.preferred_chain })
  }
  else if (type === 'letsencrypt') {
    files = scripts.letsEncryptPaths(name)
    script = () => 'echo "A dns-01 certificate needs a DNS provider to answer for the domain, which is not something InfraHQ does on this server yet. Use http-01, or install an existing certificate."\nexit 1\n'
  }
  else if (source?.data.server_files) {
    files = scripts.certificatePaths(target.domain, row.id)
    script = () => scripts.copyCertificate(target.domain, row.id, source.data.server_files)
  }
  else if (row.data.certificate && row.data.key_sealed) {
    files = scripts.certificatePaths(target.domain, row.id)
    script = () => scripts.installCertificate(target.domain, row.id, String(row.data.certificate), unseal(row.data.key_sealed))
  }
  else {
    files = scripts.certificatePaths(target.domain, row.id)
    script = () => 'echo "The certificate this one copies is not on the server."\nexit 1\n'
  }
  const handed = act(call, site.server, `Installing certificate for ${name}.`, {
    siteId: site.id,
    timeoutMs: 5 * 60_000,
    script,
    done: (result) => {
      const expires = scripts.CERTIFICATE_EXPIRES.exec(result.output)?.[1]
      const until = expires ? new Date(expires) : null
      patchRecord(row.id, {
        status: result.ok ? 'installed' : 'failed',
        data: result.ok ? { server_files: files, expires_at: until && !Number.isNaN(until.getTime()) ? until.toISOString() : null } : {},
      })
    },
    unfinished: { records: [{ id: row.id, status: 'failed' }] },
  })
  if (handed)
    updateRecord(row, { status: 'installing' })
  return Boolean(handed)
}

/** Take a removed certificate's files off a linked server. */
function forgetCertificate(call: ForgeCall, site: SiteCtx, domain: ForgeRow, row: ForgeRow): void {
  if (!isLinked(site.server) || !row.data.server_files)
    return
  const target = remoteSite(site)
  const managed = row.data.type === 'letsencrypt' ? domain.name! : null
  act(call, site.server, `Removing certificate files for ${domain.name}.`, { siteId: site.id, script: () => scripts.removeCertificate(target.domain, row.id, managed) })
}

on('GET @$%/certificates', (call) => {
  const site = siteOf(call)
  return certificatesOf(call, site).map(certificateItem)
})

on('GET @$%/domains/{domainRecord}/certificates', (call) => {
  const site = siteOf(call)
  return certificatesOf(call, site, domains.find(call).row).map(certificateItem)
})

function activeCertificate(call: ForgeCall): ForgeItem {
  const site = siteOf(call)
  const active = certificatesOf(call, site, domains.find(call).row).find(row => row.data.active)
  if (!active)
    throw notFound()
  return certificateItem(active)
}

on('GET @$%/domains/{domainRecord}/certificate', activeCertificate)
on('GET @$%/domains/{domainRecord}/certificates/active', activeCertificate)

on('POST @$%/domains/{domainRecord}/certificates', (call) => {
  const site = siteOf(call)
  const { row: domain } = domains.find(call)
  const body = call.body
  const type = body.type as string
  const errors: Record<string, string[]> = {}
  let data: Record<string, any> = { type }

  if (type === 'letsencrypt') {
    const options = body.letsencrypt ?? {}
    data = { type, verification_method: options.verification_method ?? 'http-01', key_type: options.key_type ?? 'ecdsa', preferred_chain: options.preferred_chain ?? null }
    if (domain.data.allow_wildcard_subdomains && data.verification_method !== 'dns-01')
      errors['letsencrypt.verification_method'] = ['Wildcard domains must be verified with dns-01.']
  }
  else if (type === 'existing') {
    const existing = body.existing ?? {}
    if (!existing.key)
      errors['existing.key'] = ['The existing.key field is required.']
    if (!existing.certificate)
      errors['existing.certificate'] = ['The existing.certificate field is required.']
    else if (!String(existing.certificate).includes('BEGIN CERTIFICATE'))
      errors['existing.certificate'] = ['The existing.certificate field must be a PEM encoded certificate.']
    data = { type, certificate: existing.certificate, key_sealed: existing.key ? seal(existing.key) : null }
  }
  else if (type === 'csr') {
    const csr = body.csr ?? {}
    for (const required of ['domain', 'country', 'state', 'city', 'organization', 'department']) {
      if (!csr[required])
        errors[`csr.${required}`] = [`The csr.${required} field is required.`]
    }
    data = { type, csr }
  }
  else {
    const source = findRecord(call.org.teamId, 'certificate', body.clone?.certificate_id ?? 0)
    if (!source || source.serverId !== site.server.id)
      errors['clone.certificate_id'] = ['The selected clone.certificate id is invalid.']
    else
      data = { ...source.data, active: false, cloned_from: source.id }
  }
  if (Object.keys(errors).length)
    throw invalid(errors)

  const row = insertRecord({
    teamId: call.org.teamId,
    kind: 'certificate',
    serverId: site.server.id,
    siteId: site.id,
    parentId: domain.id,
    status: 'installed',
    // Where a copy came from on the server is the source's business, not the copy's.
    data: { ...data, active: false, server_files: null, expires_at: null },
  })
  const source = type === 'clone' ? findRecord(call.org.teamId, 'certificate', body.clone?.certificate_id ?? 0) : null
  const onServer = installCertificate(call, site, domain, row, source)
  // A signing request has nothing to serve until it comes back signed.
  if (body.enable && type !== 'csr') {
    activate(call, site, domain, row)
    if (onServer)
      reconfigure(call, site, `Activating certificate for ${domain.name}.`)
  }
  if (!onServer)
    recordEvent(call, site.server.id, `Installing certificate for ${domain.name}.`, '', site.id)
  // Read back: activating rewrites the row.
  return certificateItem(findRecord(call.org.teamId, 'certificate', row.id)!)
})

on('GET @$%/domains/{domainRecord}/certificates/{certificate}', (call) => {
  const site = siteOf(call)
  return certificateItem(certificateOf(call, site, domains.find(call).row))
})

on('DELETE @$%/domains/{domainRecord}/certificates/{certificate}', (call) => {
  const site = siteOf(call)
  const { row: domain } = domains.find(call)
  const row = certificateOf(call, site, domain)
  const wasActive = Boolean(row.data.active)
  deleteRecord(row)
  if (wasActive)
    activate(call, site, domain, null)
  // nginx stops naming the certificate before its files go.
  reconfigure(call, site, `Removing certificate for ${domain.name}.`)
  forgetCertificate(call, site, domain, row)
})

on('POST @$%/domains/{domainRecord}/certificates/{certificate}/actions', (call) => {
  const site = siteOf(call)
  const { row: domain } = domains.find(call)
  const row = certificateOf(call, site, domain)
  if (call.body.action === 'enable') {
    if (row.data.type === 'csr')
      throw conflict('A certificate signing request cannot be activated until it has been signed.')
    activate(call, site, domain, row)
  }
  else if (row.data.active) {
    activate(call, site, domain, null)
  }
  reconfigure(call, site, `${call.body.action === 'enable' ? 'Activating' : 'Deactivating'} certificate for ${domain.name}.`)
})

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const commands = resource({
  kind: 'command',
  route: '@$%/commands',
  param: 'command',
  ops: 'lrd',
  desc: true,
  attrs: row => ({
    command: row.name,
    status: row.status,
    exit_code: row.data.exit_code ?? null,
    error_output: row.data.error_output ?? null,
    duration: row.data.duration ?? '0s',
    user_id: row.data.user_id ?? 0,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  }),
})

/**
 * On a linked server a command runs in the site's directory as the site's
 * user, and is `running` until it exits.
 *
 * Anywhere else commands run through InfraHQ's remote command runner, which
 * only accepts its allowlist. Anything else is refused before it is recorded,
 * as a validation error on `command`, rather than accepted and silently dropped.
 */
on('POST @$%/commands', (call) => {
  const site = siteOf(call)
  const started = Date.now()
  if (isLinked(site.server)) {
    const line = String(call.body.command)
    const row = insertRecord({
      teamId: call.org.teamId,
      kind: 'command',
      serverId: site.server.id,
      siteId: site.id,
      name: line,
      status: 'running',
      data: { exit_code: null, output: '', duration: '0s', ran_by: call.ctx.actorEmail },
    })
    const target = remoteSite(site)
    act(call, site.server, `Running command on ${site.native.domain}.`, {
      siteId: site.id,
      timeoutMs: 10 * 60_000,
      script: () => scripts.command(target, line),
      progress: output => void patchRecord(row.id, { data: { output } }),
      done: result => void patchRecord(row.id, {
        status: result.ok ? 'finished' : 'failed',
        data: { exit_code: result.exitCode, output: result.output, duration: `${Math.max(1, Math.round((Date.now() - started) / 1000))}s` },
      }),
      unfinished: { records: [{ id: row.id, status: 'failed' }] },
    })
    return commands.item(call, row, commands.scoped(call))
  }
  const result = runSafeRemoteCommand(site.native.id, call.body.command, call.ctx)
  if (!result.ok)
    throw invalidField('command', result.error)
  const row = insertRecord({
    teamId: call.org.teamId,
    kind: 'command',
    serverId: site.server.id,
    siteId: site.id,
    name: result.receipt.command,
    status: result.receipt.exitCode === 0 ? 'finished' : 'failed',
    data: { exit_code: result.receipt.exitCode, output: result.receipt.output, duration: `${Math.max(1, Math.round((Date.now() - started) / 1000))}s`, ran_by: call.ctx.actorEmail },
  })
  recordEvent(call, site.server.id, `Running command on ${site.native.domain}.`, result.receipt.output, site.id)
  return commands.item(call, row, commands.scoped(call))
})

on('GET @$%/commands/{command}/output', (call) => {
  const { row, scoped } = commands.find(call)
  return { id: row.id, attrs: { output: row.data.output ?? '' }, self: `${scoped.base}/commands/${row.id}/output` }
})

// ---------------------------------------------------------------------------
// Heartbeats
// ---------------------------------------------------------------------------

function heartbeatStatus(row: ForgeRow): string {
  const last = row.data.last_ping_at as string | undefined
  if (!last)
    return 'pending'
  const frequency = Number(row.data.frequency)
  // A custom schedule has no fixed period; it gets a day before it counts as missed.
  const period = frequency > 0 ? frequency : 1440
  const due = Date.parse(last) + (period + Number(row.data.grace_period)) * 60_000
  return Date.now() <= due ? 'beating' : 'missing'
}

function heartbeatData(body: Record<string, any>): Record<string, any> {
  if (body.frequency === -1 && !body.custom_frequency)
    throw invalidField('custom_frequency', 'The custom frequency field is required when frequency is -1.')
  if (body.frequency === -1 && !isCron(body.custom_frequency))
    throw invalidField('custom_frequency', 'The custom frequency field must be a valid cron expression.')
  return { grace_period: body.grace_period, frequency: body.frequency, custom_frequency: body.frequency === -1 ? body.custom_frequency : null }
}

resource({
  kind: 'heartbeat',
  route: '@$%/heartbeats',
  param: 'heartbeat',
  ops: 'lcrud',
  create: (call) => {
    const secret = randomBytes(24).toString('base64url')
    return { name: call.body.name, data: { ...heartbeatData(call.body), secret_hash: createHash('sha256').update(secret).digest('hex'), secret_sealed: seal(secret) } }
  },
  update: call => ({ name: call.body.name, data: heartbeatData(call.body) }),
  attrs: (row, call) => ({
    name: row.name,
    status: heartbeatStatus(row),
    grace_period: row.data.grace_period,
    frequency: row.data.frequency,
    custom_frequency: row.data.custom_frequency,
    ping_url: `${call.root}/heartbeats/${row.id}.${unseal(row.data.secret_sealed)}`,
  }),
})

/**
 * Record a ping. The URL carries the heartbeat's id and its secret; the id
 * finds the row and the secret proves the caller was given the URL.
 */
export function pingHeartbeat(token: string): boolean {
  const dot = token.indexOf('.')
  const id = Number(token.slice(0, dot))
  if (dot === -1 || !Number.isSafeInteger(id) || id <= 0)
    return false
  const row = getRecordById(id)
  if (!row || row.kind !== 'heartbeat')
    return false
  const given = createHash('sha256').update(token.slice(dot + 1)).digest()
  const expected = Buffer.from(String(row.data.secret_hash), 'hex')
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    return false
  updateRecord(row, { data: { last_ping_at: timestamp() } })
  return true
}

// ---------------------------------------------------------------------------
// Composer and npm credentials
// ---------------------------------------------------------------------------

/**
 * Package credentials are addressed by the host they are for. Their secret is
 * stored encrypted and, as with Forge, returned to callers who may read
 * secrets.
 */
function packageCredentials(options: {
  kind: string
  segment: string
  param: string
  key: string
  secret: string
  extra: (body: Record<string, any>) => Record<string, any>
  attrs: (row: ForgeRow) => Record<string, unknown>
}): void {
  const route = `@$%/${options.segment}`
  const rows = (call: ForgeCall, site: SiteCtx): ForgeRow[] => listRecords(call.org.teamId, options.kind, { serverId: site.server.id, siteId: site.id })
  const item = (call: ForgeCall, site: SiteCtx, row: ForgeRow): ForgeItem => ({
    id: row.id,
    attrs: { [options.key]: row.name, [options.secret]: unseal(row.data.secret_sealed), ...options.attrs(row) },
    self: `${sitePath(call, site.server.id, site.id)}/${options.segment}/${encodeURIComponent(row.name ?? '')}`,
  })
  const find = (call: ForgeCall, site: SiteCtx): ForgeRow => {
    const wanted = decodeURIComponent(call.params[options.param] ?? '')
    const row = rows(call, site).find(entry => entry.name === wanted || String(entry.id) === wanted)
    if (!row)
      throw notFound()
    return row
  }

  on(`GET ${route}`, (call) => {
    const site = siteOf(call)
    return rowList(rows(call, site), row => item(call, site, row))
  })
  on(`POST ${route}`, (call) => {
    const site = siteOf(call)
    const name = String(call.body[options.key])
    if (rows(call, site).some(row => row.name === name))
      throw invalidField(options.key, `The ${options.key} has already been taken.`)
    insertRecord({
      teamId: call.org.teamId,
      kind: options.kind,
      serverId: site.server.id,
      siteId: site.id,
      name,
      data: { secret_sealed: seal(String(call.body[options.secret])), ...options.extra(call.body) },
    })
  })
  on(`GET ${route}/{${options.param}}`, (call) => {
    const site = siteOf(call)
    return item(call, site, find(call, site))
  })
  on(`PUT ${route}/{${options.param}}`, (call) => {
    const site = siteOf(call)
    const row = find(call, site)
    const name = String(call.body[options.key])
    if (rows(call, site).some(other => other.id !== row.id && other.name === name))
      throw invalidField(options.key, `The ${options.key} has already been taken.`)
    updateRecord(row, { name, data: { secret_sealed: seal(String(call.body[options.secret])), ...options.extra(call.body) } })
  })
  on(`DELETE ${route}/{${options.param}}`, (call) => {
    const site = siteOf(call)
    deleteRecord(find(call, site))
  })
}

packageCredentials({
  kind: 'composer-credential',
  segment: 'composer/credentials',
  param: 'repository',
  key: 'repository',
  secret: 'password',
  extra: body => ({ username: body.username }),
  attrs: row => ({ username: row.data.username }),
})

packageCredentials({
  kind: 'npm-credential',
  segment: 'npm/credentials',
  param: 'registry',
  key: 'registry',
  secret: 'token',
  extra: body => ({ scopes: body.scopes ?? [] }),
  attrs: row => ({ scopes: row.data.scopes ?? [] }),
})

// ---------------------------------------------------------------------------
// Redirect rules
// ---------------------------------------------------------------------------

const redirects = resource({
  kind: 'redirect-rule',
  route: '@$%/redirect-rules',
  param: 'redirectRule',
  ops: 'crd',
  label: 'redirect rule',
  create: (call, scoped) => {
    const existing = listRecords(call.org.teamId, 'redirect-rule', scoped.scope)
    if (existing.some(row => row.data.from === call.body.from))
      throw invalidField('from', 'The from has already been taken.')
    return { status: 'installed', data: { from: call.body.from, to: call.body.to, type: call.body.type, position: existing.length + 1 } }
  },
  remote: { created: rewritten, removed: rewritten },
})

function orderedRedirects(call: ForgeCall, site: SiteCtx): ForgeRow[] {
  return listRecords(call.org.teamId, 'redirect-rule', { serverId: site.server.id, siteId: site.id })
    .sort((a, b) => (a.data.position ?? a.id) - (b.data.position ?? b.id) || a.id - b.id)
}

// Rules are listed in the order nginx evaluates them, which `reorder` sets.
on('GET @$%/redirect-rules', (call): ForgeList<{ rank: number, row: ForgeRow }> => {
  const site = siteOf(call)
  const scoped = redirects.scoped(call)
  return {
    rows: orderedRedirects(call, site).map((row, index) => ({ rank: index + 1, row })),
    idOf: entry => entry.rank,
    toItem: entry => redirects.item(call, entry.row, scoped),
  }
})

on('PUT @$%/redirect-rules/reorder', (call) => {
  const site = siteOf(call)
  const rows = new Map(orderedRedirects(call, site).map(row => [row.id, row]))
  const ids = call.body.redirects as number[]
  ids.forEach((id, index) => {
    if (!rows.has(id) || ids.indexOf(id) !== index)
      throw invalidField(`redirects.${index}`, `The selected redirects.${index} is invalid.`)
  })
  // Rules left out keep their relative order, after the ones that were named.
  const order = [...ids, ...[...rows.keys()].filter(id => !ids.includes(id))]
  order.forEach((id, index) => updateRecord(rows.get(id)!, { data: { position: index + 1 } }))
  reconfigure(call, site, `Reordering redirect rules of ${site.native.domain}.`)
})

function csvCell(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

/** Split CSV text into rows of cells, honouring quoted cells. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      }
      else if (char === '"') {
        quoted = false
      }
      else {
        cell += char
      }
    }
    else if (char === '"') {
      quoted = true
    }
    else if (char === ',') {
      row.push(cell)
      cell = ''
    }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n')
        i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    }
    else {
      cell += char
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

on('GET @$%/redirect-rules/export', (call) => {
  const site = siteOf(call)
  const lines = ['from,to,type']
  for (const row of orderedRedirects(call, site))
    lines.push([row.data.from, row.data.to, row.data.type].map(csvCell).join(','))
  return `${lines.join('\n')}\n`
})

on('POST @$%/redirect-rules/import', (call) => {
  const site = siteOf(call)
  const scope = { serverId: site.server.id, siteId: site.id }
  const rows = parseCsv(String(call.body.file))
  if (rows[0] && rows[0][0]?.trim().toLowerCase() === 'from')
    rows.shift()

  const existing = call.body.mode === 'replace' ? [] : orderedRedirects(call, site)
  const taken = new Set(existing.map(row => row.data.from as string))
  const invalidRows: Array<Record<string, unknown>> = []
  const duplicates: Array<Record<string, unknown>> = []
  const accepted: Array<{ from: string, to: string, type: string }> = []

  rows.forEach((cells, index) => {
    if (cells.length === 1 && cells[0]!.trim() === '')
      return
    const [from = '', to = '', type = 'redirect'] = cells.map(cell => cell.trim())
    const entry = { line: String(index + 2), from, to, type }
    let reason: string | null = null
    if (!from.startsWith('/'))
      reason = 'The from path must start with a slash.'
    else if (!to)
      reason = 'The to field is required.'
    else if (type !== 'redirect' && type !== 'permanent')
      reason = 'The type must be redirect or permanent.'
    else if (from.length > 1000 || to.length > 1000)
      reason = 'Paths must not be longer than 1000 characters.'
    if (reason)
      invalidRows.push({ ...entry, reason })
    else if (taken.has(from))
      duplicates.push({ ...entry, reason: 'A redirect from this path already exists.' })
    else {
      taken.add(from)
      accepted.push({ from, to, type })
    }
  })

  if (call.body.mode === 'replace') {
    for (const row of orderedRedirects(call, site))
      deleteRecord(row)
  }
  let position = existing.length
  for (const rule of accepted)
    insertRecord({ teamId: call.org.teamId, kind: 'redirect-rule', ...scope, status: 'installed', data: { ...rule, position: ++position } })
  reconfigure(call, site, `Importing ${accepted.length} redirect rules to ${site.native.domain}.`)
  return { imported: accepted.length, invalid: invalidRows, duplicates }
})

// ---------------------------------------------------------------------------
// Security rules
// ---------------------------------------------------------------------------

/** Passwords are stored encrypted; a credential sent without one keeps the one it had. */
function sealedCredentials(credentials: Array<{ username: string, password?: string }>, previous: Array<Record<string, any>> = []): Array<Record<string, any>> {
  return credentials.map((credential, index) => {
    const kept = previous.find(entry => entry.username === credential.username)
    if (!credential.password && !kept)
      throw invalidField(`credentials.${index}.password`, `The credentials.${index}.password field is required.`)
    return { username: credential.username, password_sealed: credential.password ? seal(credential.password) : kept!.password_sealed }
  })
}

resource({
  kind: 'security-rule',
  route: '@$%/security-rules',
  param: 'securityRule',
  ops: 'lcrud',
  label: 'security rule',
  create: call => ({ name: call.body.name, status: 'installed', data: { path: call.body.path ?? null, credentials: sealedCredentials(call.body.credentials) } }),
  update: (call, row) => ({
    name: call.body.name,
    data: { path: call.body.path === undefined ? row.data.path : call.body.path, credentials: sealedCredentials(call.body.credentials, row.data.credentials) },
  }),
  attrs: row => ({ name: row.name, path: row.data.path, status: row.status, created_at: row.createdAt, updated_at: row.updatedAt }),
  remote: { created: rewritten, updated: rewritten, removed: rewritten },
})

// ---------------------------------------------------------------------------
// Laravel integrations
// ---------------------------------------------------------------------------

const LARAVEL = new Set(['laravel', 'statamic'])

function integrationState(site: SiteCtx, name: string): Record<string, any> | null {
  return site.row.data.integrations?.[name] ?? null
}

function setIntegration(site: SiteCtx, name: string, state: Record<string, any> | null): void {
  updateRecord(site.row, { data: { integrations: { ...(site.row.data.integrations ?? {}), [name]: state } } })
}

function appDirectory(site: SiteCtx): string {
  return `/home/${site.row.data.user || 'forge'}/${site.native.domain}`
}

interface DaemonIntegration {
  name: string
  label: string
  /** The process it runs, or null when enabling it starts nothing. */
  command: ((body: Record<string, any>) => string) | null
  extra: (state: Record<string, any> | null) => Record<string, unknown>
  state: (body: Record<string, any>) => Record<string, any>
  removable: boolean
}

const DAEMON_INTEGRATIONS: DaemonIntegration[] = [
  { name: 'horizon', label: 'Horizon', command: () => 'php artisan horizon', extra: () => ({}), state: () => ({}), removable: true },
  {
    name: 'octane',
    label: 'Octane',
    command: body => `php artisan octane:start --server=${body.server} --port=${body.port}`,
    extra: state => ({ port: state ? Number(state.port) : null }),
    state: body => ({ port: Number(body.port), server: body.server }),
    removable: true,
  },
  {
    name: 'reverb',
    label: 'Reverb',
    command: body => `php artisan reverb:start --host=0.0.0.0 --port=${body.port}`,
    extra: state => ({ host: state?.host ?? null, port: state ? Number(state.port) : null, connections: state?.connections ?? null }),
    state: body => ({ host: body.host, port: Number(body.port), connections: body.connections }),
    removable: true,
  },
  { name: 'inertia', label: 'Inertia SSR', command: () => 'php artisan inertia:start-ssr', extra: () => ({}), state: () => ({}), removable: false },
  { name: 'pulse', label: 'Pulse', command: () => 'php artisan pulse:check', extra: () => ({}), state: () => ({}), removable: true },
]

for (const integration of DAEMON_INTEGRATIONS) {
  const route = `@$%/integrations/${integration.name}`

  on(`GET ${route}`, (call) => {
    const site = siteOf(call)
    const state = integrationState(site, integration.name)
    const item: ForgeItem = {
      id: site.id,
      attrs: { enabled: Boolean(state), [`${integration.name}_installed`]: LARAVEL.has(site.row.data.type), ...integration.extra(state) },
      self: `${sitePath(call, site.server.id, site.id)}/integrations/${integration.name}`,
    }
    if (state?.process_id)
      item.rels = { backgroundProcess: { type: 'backgroundProcesses', id: state.process_id } }
    return item
  })

  on(`POST ${route}`, (call) => {
    const site = siteOf(call)
    if (integrationState(site, integration.name))
      throw conflict(`${integration.label} is already enabled for this site.`)
    if ((integration.name === 'octane' || integration.name === 'reverb') && !/^\d{2,5}$/.test(String(call.body.port)))
      throw invalidField('port', 'The port field must be a number.')
    const processId = integration.command
      ? createIntegrationProcess(call, site.server, site.id, `${integration.label} (${site.native.domain})`, `cd ${appDirectory(site)} && ${integration.command(call.body)}`, appDirectory(site))
      : null
    setIntegration(site, integration.name, { ...integration.state(call.body), process_id: processId })
    recordEvent(call, site.server.id, `Enabling ${integration.label} on ${site.native.domain}.`, '', site.id)
  })

  if (integration.removable) {
    on(`DELETE ${route}`, (call) => {
      const site = siteOf(call)
      const state = integrationState(site, integration.name)
      if (!state)
        throw notFound()
      if (state.process_id)
        removeProcess(call, state.process_id)
      setIntegration(site, integration.name, null)
      recordEvent(call, site.server.id, `Disabling ${integration.label} on ${site.native.domain}.`, '', site.id)
    })
  }
}

on('GET @$%/integrations/laravel-maintenance', (call) => {
  const site = siteOf(call)
  return {
    id: site.id,
    attrs: { enabled: site.native.maintenanceMode, status: null, laravel_installed: LARAVEL.has(site.row.data.type) },
    self: `${sitePath(call, site.server.id, site.id)}/integrations/laravel-maintenance`,
  }
})

on('POST @$%/integrations/laravel-maintenance', (call) => {
  const site = siteOf(call)
  updateSite(site.native.id, { maintenanceMode: true }, call.org.teamId)
  setIntegration(site, 'maintenance', { status: call.body.status, redirect: call.body.redirect ?? null, secret_sealed: call.body.secret ? seal(call.body.secret) : null })
  recordEvent(call, site.server.id, `Enabling maintenance mode on ${site.native.domain}.`, '', site.id)
})

on('DELETE @$%/integrations/laravel-maintenance', (call) => {
  const site = siteOf(call)
  updateSite(site.native.id, { maintenanceMode: false }, call.org.teamId)
  setIntegration(site, 'maintenance', null)
  recordEvent(call, site.server.id, `Disabling maintenance mode on ${site.native.domain}.`, '', site.id)
})

on('GET @$%/integrations/laravel-scheduler', (call) => {
  const site = siteOf(call)
  const state = integrationState(site, 'scheduler')
  const item: ForgeItem = {
    id: site.id,
    attrs: { enabled: Boolean(state), laravel_installed: LARAVEL.has(site.row.data.type) },
    self: `${sitePath(call, site.server.id, site.id)}/integrations/laravel-scheduler`,
  }
  if (state?.job_id)
    item.rels = { job: { type: 'scheduledJobs', id: state.job_id } }
  return item
})

on('POST @$%/integrations/laravel-scheduler', (call) => {
  const site = siteOf(call)
  if (integrationState(site, 'scheduler'))
    throw conflict('The Laravel scheduler is already enabled for this site.')
  setIntegration(site, 'scheduler', { job_id: createSchedulerJob(call, site.server, site.id, appDirectory(site)) })
  recordEvent(call, site.server.id, `Enabling the Laravel scheduler on ${site.native.domain}.`, '', site.id)
})

on('DELETE @$%/integrations/laravel-scheduler', (call) => {
  const site = siteOf(call)
  const state = integrationState(site, 'scheduler')
  if (!state)
    throw notFound()
  removeJob(call, state.job_id)
  setIntegration(site, 'scheduler', null)
  recordEvent(call, site.server.id, `Disabling the Laravel scheduler on ${site.native.domain}.`, '', site.id)
})
