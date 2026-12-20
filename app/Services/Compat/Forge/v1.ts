/**
 * The Forge API as it was before organizations: `/api/forge/v1/servers/...`,
 * answering in plain JSON keyed by resource name (`{ "servers": [...] }`).
 * Scripts, forge-sdk 3 and forge-cli 1 speak this dialect.
 *
 * Nothing is implemented twice. Each v1 route names the operation of the
 * current API it stands for; the request is handed to that operation, so
 * authorisation, validation, rate limiting and storage are the same code,
 * and a record made through one dialect is visible through the other with
 * the same id. What this file adds is only the translation: the older paths,
 * the older field names going in, and the older envelope coming out.
 */
import type { ForgeRoute } from './index'
import { resolveAuthContext } from '../../../Support/team-permissions'
import { apiRoot, readBody } from './http'
import { forgeRoutes } from './index'

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
type Json = Record<string, any>

interface V1Call {
  request: any
  params: Record<string, string>
  body: Json
  /** The caller's workspace, which the current API wants in the path. */
  org: string
  root: string
}

export interface ForgeV1Route {
  m: Method
  /** Path below `/v1`. */
  p: string
  handle: (request: any) => Promise<Response>
}

const HEADERS = { 'content-type': 'application/json', 'x-infrahq-compat': 'laravel-forge' }

/** A response from the current API that is the answer as it stands: an error, mostly. */
class Passed extends Error {
  constructor(readonly response: Response) {
    super('forge v1 passthrough')
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: HEADERS })
}

function text(body: string): Response {
  return new Response(body, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8', 'x-infrahq-compat': 'laravel-forge' } })
}

// ---------------------------------------------------------------------------
// Calling the current API
// ---------------------------------------------------------------------------

let operations: Map<string, ForgeRoute> | undefined

/** `@/servers` is `/orgs/{organization}/servers`. */
function expand(to: string): string {
  return to.startsWith('@') ? `/orgs/{organization}${to.slice(1)}` : to
}

function operation(method: Method, to: string): ForgeRoute {
  operations ??= new Map(forgeRoutes().map(route => [`${route.op.m} ${route.path}`, route]))
  const found = operations.get(`${method} ${expand(to)}`)
  if (!found)
    throw new Error(`Forge v1 maps onto an operation the contract does not have: ${method} ${expand(to)}`)
  return found
}

interface Sent {
  body?: Json
  query?: string
  params?: Record<string, string | number>
}

/** Run an operation of the current API as this caller and return its document. */
async function send(call: V1Call, method: Method, to: string, sent: Sent = {}): Promise<Json | null> {
  const route = operation(method, to)
  const params: Record<string, string> = { ...call.params, organization: call.org }
  for (const [name, value] of Object.entries(sent.params ?? {}))
    params[name] = String(value)
  const path = route.path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(params[name] ?? ''))
  const source = call.request
  const response = await route.handle({
    url: `${call.root}${path}${sent.query ? `?${sent.query}` : ''}`,
    params,
    jsonBody: sent.body ?? {},
    headers: source?.headers,
    header: typeof source?.header === 'function' ? source.header.bind(source) : undefined,
    _authenticatedUser: source?._authenticatedUser,
    user: source?.user,
  })
  const raw = await response.text()
  if (response.status >= 400) {
    const headers = new Headers(HEADERS)
    for (const name of ['retry-after', 'x-ratelimit-reset']) {
      const value = response.headers.get(name)
      if (value)
        headers.set(name, value)
    }
    throw new Passed(new Response(raw, { status: response.status, headers }))
  }
  return raw ? JSON.parse(raw) : null
}

/** Every page of a list: the old API had no pages. */
async function all(call: V1Call, to: string, params?: Sent['params']): Promise<Json[]> {
  const rows: Json[] = []
  let cursor: string | null = null
  // 50 pages of 200 is far past any real list, and keeps a bad cursor from looping.
  for (let page = 0; page < 50; page++) {
    const query: string = `page[size]=200${cursor ? `&page[cursor]=${encodeURIComponent(cursor)}` : ''}`
    const document = await send(call, 'GET', to, { query, params })
    rows.push(...(document?.data ?? []))
    cursor = document?.meta?.next_cursor ?? null
    if (!cursor)
      break
  }
  return rows
}

// ---------------------------------------------------------------------------
// Old shapes
// ---------------------------------------------------------------------------

type Shape = (row: Json, call: V1Call) => Json

function numeric(id: unknown): unknown {
  return /^\d+$/.test(String(id)) ? Number(id) : id
}

/** A JSON:API resource as the flat object the old API returned. */
function flat(resource: Json): Json {
  return { ...resource.attributes, id: numeric(resource.id) }
}

const plain: Shape = row => row

const server: Shape = row => ({ ...row, is_ready: row.is_ready ?? true, revoked: row.revoked ?? false, network: [], tags: [] })

const site: Shape = (row, call) => ({
  ...row,
  server_id: numeric(call.params.server),
  directory: row.web_directory,
  username: row.user,
  project_type: row.app_type === 'static-html' ? 'html' : 'php',
  repository: row.repository?.url ?? null,
  repository_provider: row.repository?.provider ?? null,
  repository_branch: row.repository?.branch ?? null,
  repository_status: row.repository?.status ?? null,
  is_secured: Boolean(row.https),
})

const deployment: Shape = (row, call) => ({
  ...row,
  server_id: numeric(call.params.server),
  site_id: numeric(call.params.site),
  commit_hash: row.commit?.hash ?? null,
  commit_author: row.commit?.author ?? null,
  commit_message: row.commit?.message ?? null,
})

const key: Shape = row => ({ ...row, username: row.user })

// ---------------------------------------------------------------------------
// Old bodies
// ---------------------------------------------------------------------------

type Body = (body: Json, call: V1Call) => Json

/** Drop what the caller did not send, so a default or a "required" error is the current API's to give. */
function given(fields: Json): Json {
  const out: Json = {}
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined)
      out[name] = value
  }
  return out
}

/** `mysql8`, `postgres` and the like, as the engine versions offered today. */
function databaseType(value: unknown): string | undefined {
  const name = String(value ?? '')
  if (!name)
    return undefined
  if (/^(?:mysql84|mysql9|mariadb1011|mariadb114|postgres1[4-8])$/.test(name))
    return name
  if (name.startsWith('mysql'))
    return 'mysql84'
  if (name.startsWith('mariadb'))
    return 'mariadb114'
  if (name.startsWith('postgres'))
    return 'postgres17'
  return name
}

const serverBody: Body = (body) => {
  const provider = String(body.provider ?? 'hetzner')
  // Region and size were top-level fields; they now sit under the provider's name.
  const block = given({ ...(body[provider] ?? {}), region_id: body[provider]?.region_id ?? body.region, size_id: body[provider]?.size_id ?? body.size, ip_address: body[provider]?.ip_address ?? (provider === 'custom' ? body.ip_address : undefined), private_ip_address: body[provider]?.private_ip_address ?? (provider === 'custom' ? body.private_ip_address : undefined) })
  return given({
    name: body.name,
    provider,
    type: body.type ?? 'app',
    ubuntu_version: body.ubuntu_version ?? '24.04',
    php_version: body.php_version ?? 'php84',
    database_type: databaseType(body.database_type),
    credential_id: body.credential_id,
    recipe_id: body.recipe_id,
    tags: body.tags,
    [provider]: Object.keys(block).length ? block : undefined,
  })
}

const SITE_TYPES = new Set(['laravel', 'symfony', 'statamic', 'wordpress', 'phpmyadmin', 'php', 'nextjs', 'nuxtjs', 'static-html', 'other', 'custom'])

const siteBody: Body = (body) => {
  const wanted = String(body.type ?? body.project_type ?? 'php')
  return given({
    // "php" was the old name for a general PHP or Laravel site.
    type: wanted === 'html' ? 'static-html' : wanted === 'php' && !body.type ? 'laravel' : SITE_TYPES.has(wanted) ? wanted : 'laravel',
    name: body.domain ?? body.name,
    web_directory: body.directory ?? body.web_directory,
    is_isolated: body.isolated ?? body.is_isolated,
    isolated_user: body.username ?? body.isolated_user,
    php_version: body.php_version,
    allow_wildcard_subdomains: body.wildcards ?? body.allow_wildcard_subdomains,
  })
}

const daemonBody: Body = body => given({
  name: body.name ?? String(body.command ?? '').trim().split(/\s+/).slice(0, 3).join(' ').slice(0, 60),
  command: body.command,
  user: body.user ?? 'forge',
  directory: body.directory,
  processes: body.processes === undefined ? 1 : Number(body.processes),
  startsecs: body.startsecs,
  stopwaitsecs: body.stopwaitsecs,
  stopsignal: body.stopsignal,
})

const jobBody: Body = (body) => {
  const fields = [body.minute, body.hour, body.day, body.month, body.weekday]
  return given({
    name: body.name,
    command: body.command,
    user: body.user ?? 'forge',
    frequency: body.frequency ?? 'custom',
    cron: body.cron ?? (fields.some(field => field !== undefined) ? fields.map(field => field ?? '*').join(' ') : undefined),
  })
}

const ruleBody: Body = body => given({ name: body.name, port: body.port === undefined ? undefined : String(body.port), ip_address: body.ip_address, type: body.type ?? 'allow' })
const keyBody: Body = body => given({ name: body.name, key: body.key, user: body.username ?? body.user })
const recipeBody: Body = body => given({ name: body.name, user: body.user ?? 'root', script: body.script })
const redirectBody: Body = body => given({ from: body.from, to: body.to, type: body.type ?? 'redirect' })
const databaseUserBody: Body = body => given({ name: body.name, password: body.password, database_ids: body.database_ids ?? body.databases, read_only: body.read_only })

const backupBody: Body = (body) => {
  const frequency = body.frequency && typeof body.frequency === 'object' ? body.frequency : { type: body.frequency, time: body.time, day: body.day, cron: body.cron }
  return given({
    storage_provider_id: body.storage_provider_id,
    name: body.name,
    bucket: body.bucket ?? body.credentials?.bucket,
    directory: body.directory,
    frequency: frequency.type,
    time: frequency.time,
    day: frequency.day === undefined ? undefined : String(frequency.day),
    cron: frequency.custom ?? frequency.cron,
    database_ids: body.database_ids ?? body.databases,
    include_new_databases: body.include_new_databases,
    retention: body.retention,
    notify_email: body.email ?? body.notify_email,
  })
}

// ---------------------------------------------------------------------------
// Route kinds
// ---------------------------------------------------------------------------

type Run = (call: V1Call) => Promise<Response>
const table: Array<{ m: Method, p: string, run: Run, to: Array<[Method, string]> }> = []

function add(m: Method, p: string, to: Array<[Method, string]>, run: Run): void {
  table.push({ m, p, run, to })
}

async function newest(call: V1Call, to: string): Promise<Json | null> {
  const rows = await all(call, to)
  return rows.reduce<Json | null>((latest, row) => (!latest || Number(row.id) > Number(latest.id) ? row : latest), null)
}

function list(p: string, to: string, name: string, shape: Shape = plain): void {
  add('GET', p, [['GET', to]], async call => json({ [name]: (await all(call, to)).map(row => shape(flat(row), call)) }))
}

function show(p: string, to: string, name: string, shape: Shape = plain): void {
  add('GET', p, [['GET', to]], async call => json({ [name]: shape(flat((await send(call, 'GET', to))!.data), call) }))
}

/** Create. Where the current API answers with nothing, the record just made is read back. */
function create(p: string, to: string, name: string, body: Body = b => b, shape: Shape = plain): void {
  add('POST', p, [['POST', to], ['GET', to]], async (call) => {
    const made = await send(call, 'POST', to, { body: body(call.body, call) })
    const row = made?.data ?? await newest(call, to)
    return json({ [name]: row ? shape(flat(row), call) : null })
  })
}

function update(p: string, to: string, name: string, body: Body = b => b, shape: Shape = plain): void {
  add('PUT', p, [['PUT', to], ['GET', to]], async (call) => {
    const changed = await send(call, 'PUT', to, { body: body(call.body, call) })
    return json({ [name]: shape(flat(changed?.data ?? (await send(call, 'GET', to))!.data), call) })
  })
}

function remove(p: string, to: string): void {
  add('DELETE', p, [['DELETE', to]], async (call) => {
    await send(call, 'DELETE', to)
    return json({})
  })
}

/** A read the old API answered as bare text: an environment file, a script, a log. */
function content(p: string, to: string, attribute: string): void {
  add('GET', p, [['GET', to]], async call => text(String((await send(call, 'GET', to))?.data?.attributes?.[attribute] ?? '')))
}

function act(p: string, to: string, body: Body): void {
  add('POST', p, [['POST', to]], async (call) => {
    await send(call, 'POST', to, { body: body(call.body, call) })
    return json({})
  })
}

// ---------------------------------------------------------------------------
// The routes
// ---------------------------------------------------------------------------

const SERVER = '/servers/{server}'
const SITE = `${SERVER}/sites/{site}`

show('/user', '/user', 'user')

list('/servers', '@/servers', 'servers', server)
create('/servers', '@/servers', 'server', serverBody, server)
show(SERVER, `@${SERVER}`, 'server', server)
update(SERVER, `@${SERVER}`, 'server', b => given({ name: b.name, ip_address: b.ip_address, private_ip_address: b.private_ip_address, timezone: b.timezone, tags: b.tags }), server)
remove(SERVER, `@${SERVER}`)
act(`${SERVER}/reboot`, `@${SERVER}/actions`, () => ({ action: 'reboot' }))
act(`${SERVER}/nginx/reboot`, `@${SERVER}/services/nginx/actions`, () => ({ action: 'reboot' }))
act(`${SERVER}/nginx/stop`, `@${SERVER}/services/nginx/actions`, () => ({ action: 'stop' }))
act(`${SERVER}/mysql/reboot`, `@${SERVER}/services/mysql/actions`, () => ({ action: 'reboot' }))
act(`${SERVER}/mysql/stop`, `@${SERVER}/services/mysql/actions`, () => ({ action: 'stop' }))
act(`${SERVER}/postgres/reboot`, `@${SERVER}/services/postgres/actions`, () => ({ action: 'reboot' }))
act(`${SERVER}/postgres/stop`, `@${SERVER}/services/postgres/actions`, () => ({ action: 'stop' }))
act(`${SERVER}/php/reboot`, `@${SERVER}/services/php/actions`, b => ({ action: 'reboot', version: b.version ?? 'php84' }))

list(`${SERVER}/sites`, `@${SERVER}/sites`, 'sites', site)
create(`${SERVER}/sites`, `@${SERVER}/sites`, 'site', siteBody, site)
add('GET', SITE, [['GET', '@/sites/{site}']], async call => json({ site: site(flat((await send(call, 'GET', '@/sites/{site}'))!.data), call) }))
add('PUT', SITE, [['PUT', `@${SITE}`], ['GET', '@/sites/{site}']], async (call) => {
  const body = call.body
  await send(call, 'PUT', `@${SITE}`, { body: given({ directory: body.directory, type: body.type, php_version: body.php_version, repository_branch: body.repository_branch, push_to_deploy: body.quick_deploy ?? body.push_to_deploy }) })
  return json({ site: site(flat((await send(call, 'GET', '@/sites/{site}'))!.data), call) })
})
remove(SITE, `@${SITE}`)

add('POST', `${SITE}/git`, [['PUT', `@${SITE}/git`]], async (call) => {
  const body = call.body
  const changed = await send(call, 'PUT', `@${SITE}/git`, { body: given({ source_control_provider: body.provider ?? body.source_control_provider, repository: body.repository, branch: body.branch ?? 'main' }) })
  return json({ site: site(flat(changed!.data), call) })
})

content(`${SITE}/env`, `@${SITE}/environment`, 'content')
add('PUT', `${SITE}/env`, [['PUT', `@${SITE}/environment`]], async (call) => {
  await send(call, 'PUT', `@${SITE}/environment`, { body: given({ environment: call.body.content ?? call.body.environment }) })
  return json({})
})
content(`${SITE}/nginx`, `@${SITE}/nginx`, 'content')
add('PUT', `${SITE}/nginx`, [['PUT', `@${SITE}/nginx`]], async (call) => {
  await send(call, 'PUT', `@${SITE}/nginx`, { body: given({ config: call.body.content ?? call.body.config }) })
  return json({})
})

content(`${SITE}/deployment/script`, `@${SITE}/deployments/script`, 'content')
add('PUT', `${SITE}/deployment/script`, [['PUT', `@${SITE}/deployments/script`]], async (call) => {
  await send(call, 'PUT', `@${SITE}/deployments/script`, { body: given({ content: call.body.content, auto_source: call.body.auto_source }) })
  return json({})
})
add('POST', `${SITE}/deployment/deploy`, [['POST', `@${SITE}/deployments`], ['GET', '@/sites/{site}']], async (call) => {
  await send(call, 'POST', `@${SITE}/deployments`)
  return json({ site: site(flat((await send(call, 'GET', '@/sites/{site}'))!.data), call) })
})
add('GET', `${SITE}/deployment/log`, [['GET', `@${SITE}/deployments`], ['GET', `@${SITE}/deployments/{deployment}/log`]], async (call) => {
  const latest = await newest(call, `@${SITE}/deployments`)
  if (!latest)
    return text('')
  const log = await send(call, 'GET', `@${SITE}/deployments/{deployment}/log`, { params: { deployment: latest.id } })
  return text(String(log?.data?.attributes?.output ?? ''))
})
add('POST', `${SITE}/deployment`, [['POST', `@${SITE}/deployments/push-to-deploy`]], async (call) => {
  await send(call, 'POST', `@${SITE}/deployments/push-to-deploy`)
  return json({})
})
add('DELETE', `${SITE}/deployment`, [['DELETE', `@${SITE}/deployments/push-to-deploy`]], async (call) => {
  await send(call, 'DELETE', `@${SITE}/deployments/push-to-deploy`)
  return json({})
})
list(`${SITE}/deployment-history`, `@${SITE}/deployments`, 'deployments', deployment)
show(`${SITE}/deployment-history/{deployment}`, `@${SITE}/deployments/{deployment}`, 'deployment', deployment)
add('GET', `${SITE}/deployment-history/{deployment}/output`, [['GET', `@${SITE}/deployments/{deployment}/log`]], async call => json({ output: String((await send(call, 'GET', `@${SITE}/deployments/{deployment}/log`))?.data?.attributes?.output ?? '') }))

list(`${SITE}/commands`, `@${SITE}/commands`, 'commands')
create(`${SITE}/commands`, `@${SITE}/commands`, 'command', b => given({ command: b.command }))
add('GET', `${SITE}/commands/{command}`, [['GET', `@${SITE}/commands/{command}`], ['GET', `@${SITE}/commands/{command}/output`]], async (call) => {
  const command = await send(call, 'GET', `@${SITE}/commands/{command}`)
  const output = await send(call, 'GET', `@${SITE}/commands/{command}/output`)
  return json({ command: flat(command!.data), output: String(output?.data?.attributes?.output ?? '') })
})

list(`${SERVER}/events`, `@${SERVER}/events`, 'events')
// The installed PHP versions were a bare array.
add('GET', `${SERVER}/php`, [['GET', `@${SERVER}/php/versions`]], async call => json((await all(call, `@${SERVER}/php/versions`)).map(flat)))

list(`${SERVER}/daemons`, `@${SERVER}/background-processes`, 'daemons')
create(`${SERVER}/daemons`, `@${SERVER}/background-processes`, 'daemon', daemonBody)
show(`${SERVER}/daemons/{backgroundProcess}`, `@${SERVER}/background-processes/{backgroundProcess}`, 'daemon')
remove(`${SERVER}/daemons/{backgroundProcess}`, `@${SERVER}/background-processes/{backgroundProcess}`)
act(`${SERVER}/daemons/{backgroundProcess}/restart`, `@${SERVER}/background-processes/{backgroundProcess}/actions`, () => ({ action: 'restart' }))

list(`${SERVER}/jobs`, `@${SERVER}/scheduled-jobs`, 'jobs')
create(`${SERVER}/jobs`, `@${SERVER}/scheduled-jobs`, 'job', jobBody)
show(`${SERVER}/jobs/{job}`, `@${SERVER}/scheduled-jobs/{job}`, 'job')
remove(`${SERVER}/jobs/{job}`, `@${SERVER}/scheduled-jobs/{job}`)

list(`${SERVER}/firewall-rules`, `@${SERVER}/firewall-rules`, 'rules')
create(`${SERVER}/firewall-rules`, `@${SERVER}/firewall-rules`, 'rule', ruleBody)
show(`${SERVER}/firewall-rules/{rule}`, `@${SERVER}/firewall-rules/{rule}`, 'rule')
remove(`${SERVER}/firewall-rules/{rule}`, `@${SERVER}/firewall-rules/{rule}`)

list(`${SERVER}/keys`, `@${SERVER}/ssh-keys`, 'keys', key)
create(`${SERVER}/keys`, `@${SERVER}/ssh-keys`, 'key', keyBody, key)
show(`${SERVER}/keys/{key}`, `@${SERVER}/ssh-keys/{key}`, 'key', key)
remove(`${SERVER}/keys/{key}`, `@${SERVER}/ssh-keys/{key}`)

list(`${SERVER}/databases`, `@${SERVER}/database/schemas`, 'databases')
create(`${SERVER}/databases`, `@${SERVER}/database/schemas`, 'database', b => given({ name: b.name, user: b.user, password: b.password }))
show(`${SERVER}/databases/{database}`, `@${SERVER}/database/schemas/{database}`, 'database')
remove(`${SERVER}/databases/{database}`, `@${SERVER}/database/schemas/{database}`)

list(`${SERVER}/database-users`, `@${SERVER}/database/users`, 'users')
create(`${SERVER}/database-users`, `@${SERVER}/database/users`, 'user', databaseUserBody)
show(`${SERVER}/database-users/{databaseUser}`, `@${SERVER}/database/users/{databaseUser}`, 'user')
remove(`${SERVER}/database-users/{databaseUser}`, `@${SERVER}/database/users/{databaseUser}`)

list(`${SERVER}/backup-configs`, `@${SERVER}/database/backups`, 'backups')
create(`${SERVER}/backup-configs`, `@${SERVER}/database/backups`, 'backup', backupBody)
show(`${SERVER}/backup-configs/{backupConfiguration}`, `@${SERVER}/database/backups/{backupConfiguration}`, 'backup')
remove(`${SERVER}/backup-configs/{backupConfiguration}`, `@${SERVER}/database/backups/{backupConfiguration}`)
add('POST', `${SERVER}/backup-configs/{backupConfiguration}`, [['POST', `@${SERVER}/database/backups/{backupConfiguration}/instances`]], async (call) => {
  await send(call, 'POST', `@${SERVER}/database/backups/{backupConfiguration}/instances`)
  return json({})
})

list(`${SERVER}/monitors`, `@${SERVER}/monitors`, 'monitors')
create(`${SERVER}/monitors`, `@${SERVER}/monitors`, 'monitor', b => given({ type: b.type, operator: b.operator, threshold: b.threshold, minutes: b.minutes, notify: b.notify }))
show(`${SERVER}/monitors/{monitor}`, `@${SERVER}/monitors/{monitor}`, 'monitor')
remove(`${SERVER}/monitors/{monitor}`, `@${SERVER}/monitors/{monitor}`)

list('/recipes', '@/recipes', 'recipes')
create('/recipes', '@/recipes', 'recipe', recipeBody)
show('/recipes/{recipe}', '@/recipes/{recipe}', 'recipe')
update('/recipes/{recipe}', '@/recipes/{recipe}', 'recipe', b => given({ name: b.name, user: b.user, script: b.script }))
remove('/recipes/{recipe}', '@/recipes/{recipe}')
act('/recipes/{recipe}/run', '@/recipes/{recipe}/runs', b => ({ servers: (Array.isArray(b.servers) ? b.servers : []).map(Number), email: b.notify ?? b.email }))

list(`${SITE}/redirect-rules`, `@${SITE}/redirect-rules`, 'redirect_rules')
create(`${SITE}/redirect-rules`, `@${SITE}/redirect-rules`, 'redirect_rule', redirectBody)
show(`${SITE}/redirect-rules/{redirectRule}`, `@${SITE}/redirect-rules/{redirectRule}`, 'redirect_rule')
remove(`${SITE}/redirect-rules/{redirectRule}`, `@${SITE}/redirect-rules/{redirectRule}`)

list(`${SITE}/webhooks`, `@${SITE}/webhooks`, 'webhooks')
create(`${SITE}/webhooks`, `@${SITE}/webhooks`, 'webhook', b => given({ url: b.url }))
show(`${SITE}/webhooks/{deploymentWebhook}`, `@${SITE}/webhooks/{deploymentWebhook}`, 'webhook')
remove(`${SITE}/webhooks/{deploymentWebhook}`, `@${SITE}/webhooks/{deploymentWebhook}`)

// Certificates hang off a domain now. The old paths had no domain in them, so
// they mean the one the request names, or else the site's first.
const DOMAIN = `@${SITE}/domains/{domainRecord}`
async function domainOf(call: V1Call): Promise<string | null> {
  const domains = await all(call, `@${SITE}/domains`)
  const named: string[] = Array.isArray(call.body.domains) ? call.body.domains.map(String) : []
  const match = domains.find(domain => named.includes(String(domain.attributes?.name))) ?? domains[0]
  return match ? String(match.id) : null
}
add('GET', `${SITE}/certificates`, [['GET', `@${SITE}/certificates`]], async (call) => {
  const document = await send(call, 'GET', `@${SITE}/certificates`)
  return json({ certificates: (document?.data ?? []).map(flat) })
})
for (const [suffix, kind] of [['/letsencrypt', 'letsencrypt'], ['', 'existing']] as const) {
  add('POST', `${SITE}/certificates${suffix}`, [['POST', `${DOMAIN}/certificates`], ['GET', `@${SITE}/domains`]], async (call) => {
    const domainRecord = await domainOf(call)
    if (!domainRecord)
      return json({ message: 'The site has no domain to issue a certificate for.', errors: { domains: ['The site has no domain to issue a certificate for.'] } }, 422)
    const body = kind === 'existing'
      ? { type: 'existing', existing: given({ key: call.body.key, certificate: call.body.certificate }) }
      : { type: 'letsencrypt' }
    const made = await send(call, 'POST', `${DOMAIN}/certificates`, { body, params: { domainRecord } })
    return json({ certificate: made?.data ? flat(made.data) : null })
  })
}
add('DELETE', `${SITE}/certificates/{certificate}`, [['DELETE', `${DOMAIN}/certificates/{certificate}`], ['GET', `@${SITE}/domains`]], async (call) => {
  // The certificate is found under whichever of the site's domains holds it.
  for (const domain of await all(call, `@${SITE}/domains`)) {
    try {
      await send(call, 'DELETE', `${DOMAIN}/certificates/{certificate}`, { params: { domainRecord: domain.id } })
      return json({})
    }
    catch (error) {
      if (!(error instanceof Passed) || error.response.status !== 404)
        throw error
    }
  }
  return json({ message: 'The resource you are looking for could not be found.' }, 404)
})

// ---------------------------------------------------------------------------
// Binding
// ---------------------------------------------------------------------------

let routes: ForgeV1Route[] | undefined

export function forgeV1Routes(): ForgeV1Route[] {
  if (routes)
    return routes
  // A route that names an operation the contract lacks is a bug to find at boot.
  for (const entry of table)
    entry.to.forEach(([method, to]) => operation(method, to))

  const index = {
    service: 'InfraHQ, Laravel Forge API v1',
    version: 'v1',
    current: 'The organization scoped API is served beside this one, at /api/forge.',
    endpoints: table.map(entry => `${entry.m} ${entry.p}`),
  }
  routes = [
    { m: 'GET', p: '', handle: async () => json(index) },
    ...table.map(entry => ({
      m: entry.m,
      p: entry.p,
      handle: async (request: any): Promise<Response> => {
        const ctx = resolveAuthContext(request)
        if (!ctx?.authenticated)
          return json({ message: 'Unauthenticated.' }, 401)
        try {
          return await entry.run({ request, params: request?.params ?? {}, body: readBody(request), org: ctx.teamId, root: apiRoot(request) })
        }
        catch (error) {
          if (error instanceof Passed)
            return error.response
          throw error
        }
      },
    })),
  ]
  return routes
}
