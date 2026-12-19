/**
 * Test harness for the Forge-compatible API.
 *
 * Requests go through the real router (`route.handleRequest`), mounted at
 * /api/forge as in the app, so a test exercises path parameters, JSON:API
 * body parsing and the response exactly as a Forge client would meet them.
 */
import type { ForgeField, ForgeOperation } from '../../app/Services/Compat/Forge/contract'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { route } from '@stacksjs/router'
import infrahqConfig from '../../config/infrahq'
import { forgeOperations, forgeResource } from '../../app/Services/Compat/Forge/contract'
import { generateOpaqueToken, hashApiToken } from '../../app/Support/crypto'
import { insertApiToken, resetStateStoreForTests } from '../../app/Support/state-store'

export const BASE = 'http://127.0.0.1:3570/api/forge'
export const TEAM = 'team-default'

/** Slug of the organization the default token belongs to. */
export let ORG = TEAM

/** The bearer token requests are sent with unless a test passes its own. */
export let TOKEN = ''

let mounted: Promise<void> | undefined
let tmpDir = ''

/** A fresh database, and the routes mounted once per process. */
export async function bootForgeApi(name: string): Promise<void> {
  tmpDir = mkdtempSync(join(tmpdir(), `infrahq-forge-${name}-`))
  process.env.INFRAHQ_STATE_DB = join(tmpDir, 'forge.sqlite')
  process.env.APP_ENV = 'test'
  process.env.APP_KEY = 'forge-compat-test-key-0123456789abcdef'
  delete process.env.INFRAHQ_REQUIRE_AUTH
  // Tests make far more than a minute's allowance of requests.
  ;(infrahqConfig.forge as { rateLimitPerMinute: number }).rateLimitPerMinute = 0
  resetStateStoreForTests()
  mounted ??= route.group({ prefix: '/api/forge' }, async () => {
    await import('../../routes/forge')
  }) as unknown as Promise<void>
  await mounted
  TOKEN = issueToken()
  ORG = (await forge('GET', '/orgs')).data[0].attributes.slug
}

/** Mint an API token, the way the dashboard does, and return its secret. */
export function issueToken(options: { role?: string, teamId?: string, scopes?: string[], label?: string } = {}): string {
  const token = generateOpaqueToken('ihq')
  insertApiToken({
    id: `tok-${Math.random().toString(36).slice(2, 10)}`,
    teamId: options.teamId ?? TEAM,
    label: options.label ?? 'forge-tests@infrahq.test',
    tokenHash: hashApiToken(token),
    role: options.role ?? 'owner',
    scopes: options.scopes ?? ['*'],
    createdAt: new Date().toISOString(),
  })
  return token
}

export function shutdownForgeApi(): void {
  resetStateStoreForTests()
  if (tmpDir)
    rmSync(tmpDir, { recursive: true, force: true })
}

export interface ForgeResponse {
  status: number
  headers: Headers
  text: string
  json: any
  /** `data` of a JSON:API document. */
  data: any
}

export async function forge(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<ForgeResponse> {
  // Headers, not an object: a caller's `Authorization` must replace ours, not join it.
  const all = new Headers({ 'accept': 'application/vnd.api+json', 'user-agent': 'Laravel Forge PHP/4.0' })
  if (TOKEN)
    all.set('authorization', `Bearer ${TOKEN}`)
  if (body !== undefined)
    all.set('content-type', 'application/vnd.api+json')
  for (const [name, value] of Object.entries(headers))
    all.set(name, value)
  const request = new Request(`${BASE}${path}`, { method, headers: all, body: body === undefined ? undefined : JSON.stringify(body) })
  const response = await (route as unknown as { handleRequest: (request: Request) => Promise<Response> }).handleRequest(request)
  const text = await response.text()
  let json: any = null
  if (text && (response.headers.get('content-type') || '').includes('json'))
    json = JSON.parse(text)
  return { status: response.status, headers: response.headers, text, json, data: json?.data }
}

/** Paths under the organization the test environment signs in as. */
export const org = (path = ''): string => `/orgs/${ORG}${path}`

/** A server to hang other things off. */
export async function makeServer(name = `web-${Math.random().toString(36).slice(2, 8)}`): Promise<number> {
  const created = await forge('POST', org('/servers'), {
    name,
    provider: 'hetzner',
    type: 'app',
    ubuntu_version: '24.04',
    php_version: 'php84',
    database_type: 'mysql84',
  })
  if (created.status !== 202)
    throw new Error(`could not create a server: ${created.status} ${created.text}`)
  return Number(created.data.id)
}

export async function makeSite(serverId: number, name = `${Math.random().toString(36).slice(2, 8)}.example.com`): Promise<number> {
  const created = await forge('POST', org(`/servers/${serverId}/sites`), { type: 'laravel', name })
  if (created.status !== 202)
    throw new Error(`could not create a site: ${created.status} ${created.text}`)
  return Number(created.data.id)
}

// ---------------------------------------------------------------------------
// Contract checking
// ---------------------------------------------------------------------------

interface Matcher {
  op: ForgeOperation
  pattern: RegExp
  /** Static segments, so `/servers/archives` beats `/servers/{server}`. */
  weight: number
}

const matchers: Matcher[] = forgeOperations.map(op => ({
  op,
  pattern: new RegExp(`^${op.p.replace(/\{[^}]+\}/g, '[^/]+')}$`),
  weight: op.p.split('/').filter(segment => segment && !segment.startsWith('{')).length,
}))

/** The contract operation a request addresses. */
export function operationFor(method: string, path: string): ForgeOperation | null {
  const bare = path.split('?')[0]!
  let best: Matcher | null = null
  for (const matcher of matchers) {
    if (matcher.op.m === method && matcher.pattern.test(bare) && (!best || matcher.weight > best.weight))
      best = matcher
  }
  return best?.op ?? null
}

const TYPE_OF: Record<string, (value: unknown) => boolean> = {
  s: value => typeof value === 'string',
  i: value => Number.isInteger(value),
  n: value => typeof value === 'number',
  b: value => typeof value === 'boolean',
  a: value => Array.isArray(value),
  o: value => typeof value === 'object' && value !== null && !Array.isArray(value),
}

/** Every way a value departs from the field the contract describes. */
export function fieldProblems(field: ForgeField, value: unknown, path: string): string[] {
  if (value === null || value === undefined)
    return field.z === 1 || value === null && field.t === '' ? [] : [`${path}: is ${value === null ? 'null' : 'missing'} but not nullable`]
  if (field.t !== '' && ![...field.t].some(code => TYPE_OF[code]?.(value)))
    return [`${path}: expected ${field.t}, got ${JSON.stringify(value)}`]
  const problems: string[] = []
  if (field.e && (typeof value === 'string' || typeof value === 'number') && !field.e.includes(value))
    problems.push(`${path}: ${JSON.stringify(value)} is not one of ${field.e.join('|')}`)
  if (field.items && Array.isArray(value))
    value.forEach((entry, index) => problems.push(...fieldProblems(field.items!, entry, `${path}[${index}]`)))
  if (field.props && TYPE_OF.o!(value)) {
    for (const [name, child] of Object.entries(field.props)) {
      const present = name in (value as object)
      if (present || field.required?.includes(name))
        problems.push(...fieldProblems(child, (value as Record<string, unknown>)[name], `${path}.${name}`))
    }
  }
  return problems
}

function resourceProblems(shapeName: string, object: any, where: string): string[] {
  const shape = forgeResource(shapeName)
  const problems: string[] = []
  if (typeof object?.id !== 'string')
    problems.push(`${where}: id must be a string, got ${JSON.stringify(object?.id)}`)
  if (object?.type !== shape.type)
    problems.push(`${where}: type is ${object?.type}, contract says ${shape.type}`)
  const attributes = object?.attributes ?? {}
  for (const [name, field] of Object.entries(shape.attrs))
    problems.push(...fieldProblems(field, attributes[name], `${where}.${name}`))
  for (const name of Object.keys(attributes)) {
    if (!(name in shape.attrs))
      problems.push(`${where}.${name}: not an attribute of ${shapeName}`)
  }
  if (shape.links && typeof object?.links?.self !== 'string')
    problems.push(`${where}: missing links.self`)
  return problems
}

/** Check a successful response against what the contract promises for its operation. */
export function contractProblems(op: ForgeOperation, response: ForgeResponse): string[] {
  const problems: string[] = []
  if (response.status !== op.ok)
    return [`status ${response.status}, contract says ${op.ok}: ${response.text.slice(0, 300)}`]
  if (op.k === 'none') {
    if (response.text !== '')
      problems.push(`expected an empty body, got ${response.text.slice(0, 120)}`)
    return problems
  }
  if (op.k === 'raw') {
    if (!(response.headers.get('content-type') || '').startsWith(op.ct || ''))
      problems.push(`content-type ${response.headers.get('content-type')}, contract says ${op.ct}`)
    if (op.shape && response.json)
      problems.push(...fieldProblems(op.shape, response.json, 'body'))
    return problems
  }
  if (!(response.headers.get('content-type') || '').startsWith('application/vnd.api+json'))
    problems.push(`content-type is ${response.headers.get('content-type')}`)
  if (op.k === 'one')
    return problems.concat(resourceProblems(op.r!, response.data, 'data'))
  if (!Array.isArray(response.data))
    return problems.concat('data is not an array')
  response.data.forEach((object: any, index: number) => problems.push(...resourceProblems(op.r!, object, `data[${index}]`)))
  if (op.k === 'page') {
    const meta = response.json.meta
    const links = response.json.links
    if (typeof meta?.per_page !== 'number' || !('next_cursor' in (meta ?? {})) || typeof meta?.path !== 'string')
      problems.push(`meta is ${JSON.stringify(meta)}`)
    if (!links || !('first' in links) || !('next' in links))
      problems.push(`links is ${JSON.stringify(links)}`)
  }
  return problems
}

/** Operations a test has called successfully, by `METHOD path-template`. */
export const covered = new Set<string>()

/**
 * Call the API and hold the answer to the contract: the operation must exist,
 * and a response must have the documented status and shape. Returns the
 * response for whatever else the test wants to assert.
 */
export async function api(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<ForgeResponse> {
  const op = operationFor(method, path)
  if (!op)
    throw new Error(`${method} ${path} is not an operation in the Forge contract`)
  const response = await forge(method, path, body, headers)
  const problems = contractProblems(op, response)
  if (problems.length)
    throw new Error(`${method} ${path} breaks the contract (${op.id}):\n  ${problems.join('\n  ')}`)
  covered.add(`${op.m} ${op.p}`)
  return response
}
