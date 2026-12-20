/**
 * Wire format for the Forge-compatible API: JSON:API documents on success,
 * Laravel-shaped JSON on failure, and the cursor pagination Forge clients walk.
 *
 * The Forge SDK decides what went wrong from the status code alone (422 is a
 * validation error, 404 a missing resource, 429 a rate limit read from
 * `x-ratelimit-reset`), so the statuses here are part of the contract, not a
 * detail.
 */

export const JSON_API = 'application/vnd.api+json'

const SUCCESS_HEADERS = { 'content-type': JSON_API, 'x-infrahq-compat': 'forge' }
const ERROR_HEADERS = { 'content-type': 'application/json', 'x-infrahq-compat': 'forge' }
const EMPTY_HEADERS = { 'x-infrahq-compat': 'forge' }

export const DEFAULT_PAGE_SIZE = 30
export const MAX_PAGE_SIZE = 200

/** A failure with a status a Forge client knows how to read. */
export class ForgeError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly errors?: Record<string, string[]>,
    public readonly headers?: Record<string, string>,
  ) {
    super(message)
    this.name = 'ForgeError'
  }
}

export function notFound(): ForgeError {
  return new ForgeError(404, 'The resource you are looking for could not be found.')
}

export function forbidden(message = 'This action is unauthorized.'): ForgeError {
  return new ForgeError(403, message)
}

export function unauthenticated(): ForgeError {
  return new ForgeError(401, 'Unauthenticated.')
}

/** A request that was well formed but cannot be carried out as things stand. */
export function failedAction(message: string): ForgeError {
  return new ForgeError(400, message)
}

export function conflict(message: string): ForgeError {
  return new ForgeError(409, message)
}

/** A validation failure, summarised the way Laravel summarises one. */
export function invalid(errors: Record<string, string[]>): ForgeError {
  const fields = Object.keys(errors)
  const first = errors[fields[0]!]?.[0] ?? 'The given data was invalid.'
  let others = -1
  for (const field of fields)
    others += errors[field]!.length
  const message = others > 0 ? `${first} (and ${others} more ${others === 1 ? 'error' : 'errors'})` : first
  return new ForgeError(422, message, errors)
}

/** Shorthand for a single-field validation failure. */
export function invalidField(field: string, message: string): ForgeError {
  return invalid({ [field]: [message] })
}

/**
 * A Linux user name, as the server will be given it: refused here with a 422
 * rather than accepted and failed later, when the server comes to use it.
 */
export function systemUser(value: unknown, field = 'user'): string {
  const name = String(value ?? '')
  if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(name))
    throw invalidField(field, `The ${field} field must be a Linux user name: lower-case letters, digits, - and _.`)
  return name
}

export function tooManyRequests(retryAfterSeconds: number): ForgeError {
  const wait = Math.max(1, Math.ceil(retryAfterSeconds))
  return new ForgeError(429, 'Too Many Attempts.', undefined, {
    'retry-after': String(wait),
    'x-ratelimit-reset': String(Math.ceil(Date.now() / 1000) + wait),
  })
}

export function errorResponse(error: ForgeError): Response {
  const body = error.errors ? { message: error.message, errors: error.errors } : { message: error.message }
  return new Response(JSON.stringify(body), {
    status: error.status,
    headers: error.headers ? { ...ERROR_HEADERS, ...error.headers } : ERROR_HEADERS,
  })
}

export function documentResponse(document: unknown, status: number): Response {
  return new Response(JSON.stringify(document), { status, headers: SUCCESS_HEADERS })
}

export function emptyResponse(status: number): Response {
  // 202 and 204 both answer with no body: the SDK reads an empty body as null
  // and never asks for a content type it would then have to parse.
  return new Response(null, { status, headers: EMPTY_HEADERS })
}

export function rawResponse(body: string, status: number, contentType: string): Response {
  return new Response(body, { status, headers: { 'content-type': contentType, 'x-infrahq-compat': 'forge' } })
}

// ---------------------------------------------------------------------------
// Request reading
// ---------------------------------------------------------------------------

export interface ForgeQuery {
  size: number
  cursor: string | null
  filters: Record<string, string> | null
  sort: string[] | null
  include: string[] | null
}

const NO_QUERY: ForgeQuery = Object.freeze({ size: DEFAULT_PAGE_SIZE, cursor: null, filters: null, sort: null, include: null })

/**
 * Read the JSON:API query parameters straight off the URL.
 *
 * The bracketed names (`page[size]`, `filter[name]`) are literal keys to a
 * Forge client, so they are matched as written rather than through a query
 * parser that might nest them. Most requests carry no query at all and take
 * the shared default without allocating.
 */
export function readQuery(url: string): ForgeQuery {
  const at = url.indexOf('?')
  if (at === -1 || at === url.length - 1)
    return NO_QUERY

  const query: ForgeQuery = { size: DEFAULT_PAGE_SIZE, cursor: null, filters: null, sort: null, include: null }
  for (const [key, value] of new URLSearchParams(url.slice(at + 1))) {
    if (key === 'page[size]') {
      const size = Number.parseInt(value, 10)
      if (Number.isFinite(size))
        query.size = Math.min(MAX_PAGE_SIZE, Math.max(1, size))
    }
    else if (key === 'page[cursor]' || key === 'cursor') {
      query.cursor = value || null
    }
    else if (key === 'sort') {
      query.sort = splitList(value)
    }
    else if (key === 'include') {
      query.include = splitList(value)
    }
    else if (key.startsWith('filter[') && key.endsWith(']')) {
      (query.filters ??= {})[key.slice(7, -1)] = value
    }
  }
  return query
}

function splitList(value: string): string[] | null {
  const parts = value.split(',').map(part => part.trim()).filter(Boolean)
  return parts.length ? parts : null
}

export function readBody(request: any): Record<string, any> {
  const body = request?.jsonBody
  if (body && typeof body === 'object' && !Array.isArray(body))
    return body
  if (typeof request?.all === 'function') {
    const all = request.all()
    if (all && typeof all === 'object')
      return all
  }
  return {}
}

export function readHeader(request: any, name: string): string {
  const headers = request?.headers
  if (headers && typeof headers.get === 'function')
    return headers.get(name) || ''
  if (typeof request?.header === 'function')
    return request.header(name) || ''
  return ''
}

/** Where this API is being served from, for the links a response carries. */
export function apiRoot(request: any): string {
  const url = String(request?.url || '')
  const at = url.indexOf('/api/forge')
  if (at !== -1 && (url.startsWith('http://') || url.startsWith('https://')))
    return url.slice(0, at + 10)
  return `${(process.env.APP_URL || 'https://infrahq.org').replace(/\/+$/, '')}/api/forge`
}

// ---------------------------------------------------------------------------
// Cursors
// ---------------------------------------------------------------------------

export interface ForgeCursor {
  /** Id of the last item on the previous page. */
  id: number | string
  /** Sort key of that item, when the list is sorted on something other than id. */
  k?: string | number | boolean | null
}

export function encodeCursor(cursor: ForgeCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url')
}

/** Decode a cursor a client handed back. A malformed one is treated as absent. */
export function decodeCursor(raw: string | null): ForgeCursor | null {
  if (!raw)
    return null
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
    if (parsed && (typeof parsed.id === 'number' || typeof parsed.id === 'string'))
      return parsed as ForgeCursor
  }
  catch {
    // Fall through: an unreadable cursor starts from the beginning.
  }
  return null
}
