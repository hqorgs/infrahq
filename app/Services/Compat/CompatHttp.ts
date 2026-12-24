/**
 * Shared HTTP, auth, validation, pagination, sparse-fieldset, sort/filter,
 * idempotency, ETag, and JSON:API 1.0 helpers for third-party CLI & SDK
 * compatibility layers:
 *   - Laravel Vapor CLI & Core SDK (`/api/vapor`)
 *   - Laravel Cloud API & CLI (`/api/cloud`, JSON:API `application/vnd.api+json`)
 *   - Laravel Forge CLI & SDK (`/api/forge/v1`)
 *   - Vercel REST API (`/api/vercel`) & Netlify REST API (`/api/netlify`)
 */
import { createHash, createHmac, randomUUID } from 'node:crypto'
import type { AuthContext, InfraPermission } from '../../Support/team-permissions'
import { lookupIdempotentResponse, storeIdempotentResponse } from '../../Middleware/PlatformSecurityMiddleware'
import { authorizeRequest, readRequestHeader } from '../../Support/team-permissions'

export type CompatMode = 'vapor' | 'cloud' | 'forge' | 'vercel' | 'netlify'

export function readCompatBody(request: any): Record<string, any> {
  if (typeof request?.all === 'function')
    return request.all() as Record<string, any>
  if (request?.jsonBody && typeof request.jsonBody === 'object')
    return request.jsonBody as Record<string, any>
  return {}
}

export function readCompatParam(request: any, key: string): string {
  return decodeURIComponent(String(request?.param?.(key) || request?.params?.[key] || ''))
}

export function readCompatQuery(request: any, key: string): string {
  try {
    if (typeof request?.query === 'function')
      return String(request.query(key) || '')
    if (request?.url) {
      const u = new URL(String(request.url), 'http://localhost')
      return u.searchParams.get(key) || ''
    }
  }
  catch {}
  return ''
}

export function readCompatQueryParams(request: any): URLSearchParams {
  try {
    if (request?.url) {
      return new URL(String(request.url), 'http://localhost').searchParams
    }
  }
  catch {}
  return new URLSearchParams()
}

export function parseIncludeParam(request: any): Set<string> {
  const raw = readCompatQuery(request, 'include')
  if (!raw)
    return new Set()
  return new Set(raw.split(',').map(s => s.trim()).filter(Boolean))
}

/**
 * Parses JSON:API 1.0 sparse fieldsets (`?fields[applications]=name,slug`).
 */
export function parseSparseFields(request: any): Map<string, Set<string>> {
  const params = readCompatQueryParams(request)
  const result = new Map<string, Set<string>>()
  for (const [key, val] of params.entries()) {
    const m = key.match(/^fields\[([a-z0-9_-]+)\]$/i)
    if (!m?.[1])
      continue
    const fields = val.split(',').map(s => s.trim()).filter(Boolean)
    if (fields.length > 0)
      result.set(m[1], new Set(fields))
  }
  return result
}

export function applySparseFields<T extends JsonApiResourceObject>(
  resource: T,
  fieldsMap: Map<string, Set<string>>,
): T {
  const allowed = fieldsMap.get(resource.type)
  if (!allowed || allowed.size === 0 || !resource.attributes || typeof resource.attributes !== 'object')
    return resource
  const filtered: Record<string, unknown> = {}
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(resource.attributes, key)) {
      filtered[key] = (resource.attributes as Record<string, unknown>)[key]
    }
  }
  return { ...resource, attributes: filtered }
}

/**
 * Applies JSON:API 1.0 `filter[key]=value` and multi-key `sort=-created_at,name`
 * across any resource collection (#882).
 */
export function applySortAndFilter<T extends JsonApiResourceObject>(
  items: T[],
  request: any,
): T[] {
  const params = readCompatQueryParams(request)
  let list = [...items]

  for (const [key, val] of params.entries()) {
    const m = key.match(/^filter\[([a-z0-9_.-]+)\]$/i)
    if (!m?.[1] || !val.trim())
      continue
    const field = m[1]
    const needle = val.trim().toLowerCase()
    const multi = needle.split(',').map(s => s.trim()).filter(Boolean)
    list = list.filter((item) => {
      const attrs = (item.attributes || {}) as Record<string, unknown>
      const direct = field === 'id' ? item.id : attrs[field]
      if (direct === undefined || direct === null)
        return false
      const str = String(direct).toLowerCase()
      if (multi.length > 1)
        return multi.includes(str)
      return str.includes(needle)
    })
  }

  const sortRaw = params.get('sort') || ''
  if (sortRaw.trim()) {
    const keys = sortRaw.split(',').map(s => s.trim()).filter(Boolean)
    list.sort((a, b) => {
      for (const rawKey of keys) {
        const desc = rawKey.startsWith('-')
        const field = desc ? rawKey.slice(1) : rawKey
        const av = field === 'id' ? a.id : (a.attributes as Record<string, unknown>)?.[field]
        const bv = field === 'id' ? b.id : (b.attributes as Record<string, unknown>)?.[field]
        const aStr = av === undefined || av === null ? '' : String(av)
        const bStr = bv === undefined || bv === null ? '' : String(bv)
        const cmp = aStr.localeCompare(bStr, undefined, { numeric: true })
        if (cmp !== 0)
          return desc ? -cmp : cmp
      }
      return 0
    })
  }

  return list
}

export function paginateList<T>(
  items: T[],
  request: any,
  baseUrl: string,
): {
  items: T[]
  meta: { current_page: number, per_page: number, total: number, last_page: number, from: number, to: number }
  links: { first: string, last: string, prev: string | null, next: string | null }
} {
  const params = readCompatQueryParams(request)
  const page = Math.max(1, Number(params.get('page[number]') || params.get('page') || 1) || 1)
  const perPage = Math.max(1, Math.min(100, Number(params.get('page[size]') || params.get('per_page') || 25) || 25))
  const total = items.length
  const lastPage = Math.max(1, Math.ceil(total / perPage))
  const safePage = Math.min(page, lastPage)
  const start = (safePage - 1) * perPage
  const sliced = items.slice(start, start + perPage)
  const sep = baseUrl.includes('?') ? '&' : '?'
  return {
    items: sliced,
    meta: {
      current_page: safePage,
      per_page: perPage,
      total,
      last_page: lastPage,
      from: total === 0 ? 0 : start + 1,
      to: start + sliced.length,
    },
    links: {
      first: `${baseUrl}${sep}page[number]=1&page[size]=${perPage}`,
      last: `${baseUrl}${sep}page[number]=${lastPage}&page[size]=${perPage}`,
      prev: safePage > 1 ? `${baseUrl}${sep}page[number]=${safePage - 1}&page[size]=${perPage}` : null,
      next: safePage < lastPage ? `${baseUrl}${sep}page[number]=${safePage + 1}&page[size]=${perPage}` : null,
    },
  }
}

export function computeResourceEtag(payload: unknown): string {
  const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16)
  return `W/"${hash}"`
}

export function checkIfMatchHeader(request: any, currentPayload: unknown, mode: CompatMode = 'cloud'): Response | null {
  const ifMatch = readRequestHeader(request, 'if-match')
  if (!ifMatch || ifMatch === '*')
    return null
  const current = computeResourceEtag(currentPayload)
  if (ifMatch !== current && ifMatch !== current.replace(/^W\//, '')) {
    if (mode === 'cloud') {
      return jsonApiError(412, 'Precondition Failed', `ETag mismatch: expected ${current}.`)
    }
    return compatJson({ message: `Precondition failed: ETag mismatch (expected ${current}).` }, 412)
  }
  return null
}

/**
 * Validates JSON:API 1.0 mutation payloads and returns RFC 6901 JSON Pointer errors (#883).
 */
export function validateJsonApiPayload(
  body: Record<string, any>,
  expectedType: string,
  requiredAttributes: string[] = [],
): { ok: true, attributes: Record<string, any>, relationships: Record<string, any> } | { ok: false, response: Response } {
  const hasDataEnvelope = body && typeof body === 'object' && body.data && typeof body.data === 'object'
  if (hasDataEnvelope) {
    if (body.data.type && String(body.data.type) !== expectedType) {
      return {
        ok: false,
        response: jsonApiError(409, 'Conflict', `Expected resource type "${expectedType}", received "${body.data.type}".`, '/data/type'),
      }
    }
  }
  const attributes = hasDataEnvelope
    ? ((body.data.attributes && typeof body.data.attributes === 'object') ? body.data.attributes : body.data)
    : body
  const relationships = hasDataEnvelope && body.data.relationships && typeof body.data.relationships === 'object'
    ? body.data.relationships
    : {}

  for (const field of requiredAttributes) {
    const val = attributes?.[field]
    if (val === undefined || val === null || (typeof val === 'string' && !val.trim())) {
      return {
        ok: false,
        response: jsonApiError(422, 'Validation Error', `The ${field} attribute is required.`, `/data/attributes/${field}`),
      }
    }
  }

  return { ok: true, attributes, relationships }
}

/**
 * Wraps mutating compatibility endpoints with `Idempotency-Key` deduplication (#884).
 */
export function withCompatIdempotency(
  request: any,
  teamId: string,
  routeKey: string,
  mode: CompatMode,
  execute: () => { status: number, body: unknown, headers?: Record<string, string> },
): Response {
  const idemKey = readRequestHeader(request, 'idempotency-key') || readRequestHeader(request, 'x-idempotency-key')
  if (idemKey) {
    const cached = lookupIdempotentResponse(teamId, `${mode}:${routeKey}`, idemKey)
    if (cached.hit) {
      if (mode === 'cloud') {
        return jsonApiResponse(cached.body as any, cached.statusCode || 200, { 'idempotency-replayed': 'true' })
      }
      return compatJson(cached.body, cached.statusCode || 200, { 'idempotency-replayed': 'true' })
    }
  }

  const res = execute()
  if (idemKey && res.status >= 200 && res.status < 300) {
    storeIdempotentResponse({
      teamId,
      routeKey: `${mode}:${routeKey}`,
      idempotencyKey: idemKey,
      statusCode: res.status,
      body: res.body,
    })
  }

  if (mode === 'cloud') {
    return jsonApiResponse(res.body as any, res.status, res.headers)
  }
  return compatJson(res.body, res.status, res.headers)
}

export function signCompatWebhookPayload(secret: string, rawPayload: string): string {
  return `sha256=${createHmac('sha256', secret).update(rawPayload).digest('hex')}`
}

export function compatJson(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'x-infrahq-compat': 'true',
      'x-request-id': extraHeaders['x-request-id'] || randomUUID(),
      'x-ratelimit-limit': '120',
      'x-ratelimit-remaining': '119',
      ...extraHeaders,
    },
  })
}

/**
 * Conditional ETag / 304 Not Modified response helper for heavy read endpoints (#1026).
 */
export function conditionalJsonResponse(
  request: any,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): Response {
  const etag = computeResourceEtag(body)
  const inm = readRequestHeader(request, 'if-none-match')
  if (inm && (inm === etag || inm === etag.replace(/^W\//, ''))) {
    return new Response(null, {
      status: 304,
      headers: {
        etag,
        'cache-control': 'private, max-age=0, must-revalidate',
        'x-request-id': readRequestHeader(request, 'x-request-id') || randomUUID(),
        ...extraHeaders,
      },
    })
  }
  return compatJson(body, 200, {
    etag,
    'cache-control': 'private, max-age=0, must-revalidate',
    'x-request-id': readRequestHeader(request, 'x-request-id') || randomUUID(),
    ...extraHeaders,
  })
}

export function compatValidationError(field: string, message: string): Response {
  return compatJson(
    {
      message,
      errors: { [field]: [message] },
    },
    422,
  )
}

/** The answer to send when something needed is missing, or null when all of it is there. */
export function missingInput(body: Record<string, any>, needed: Record<string, string>): Response | null {
  for (const [field, message] of Object.entries(needed)) {
    const value = body[field]
    if (value === undefined || value === null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && value.length === 0))
      return compatValidationError(field, message)
  }
  return null
}

export interface JsonApiResourceObject<TAttrs = any> {
  id: string
  type: string
  attributes: TAttrs
  relationships?: Record<string, { data: { id: string, type: string } | Array<{ id: string, type: string }> | null }>
  links?: { self: string }
}

export function jsonApiResponse(
  payload: {
    data: JsonApiResourceObject | JsonApiResourceObject[] | null
    included?: JsonApiResourceObject[]
    meta?: Record<string, unknown>
    links?: Record<string, string | null>
  },
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  const etag = computeResourceEtag(payload.data)
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/vnd.api+json; charset=utf-8',
      'x-infrahq-compat': 'laravel-cloud',
      'x-ratelimit-limit': '120',
      'x-ratelimit-remaining': '119',
      etag,
      ...extraHeaders,
    },
  })
}

export function jsonApiError(status: number, title: string, detail: string, pointer?: string): Response {
  return new Response(JSON.stringify({
    message: detail,
    errors: [
      {
        status: String(status),
        title,
        detail,
        ...(pointer ? { source: { pointer } } : {}),
      },
    ],
  }), {
    status,
    headers: {
      'content-type': 'application/vnd.api+json; charset=utf-8',
      'x-infrahq-compat': 'laravel-cloud',
    },
  })
}

export function guardCompat(
  request: any,
  permission: InfraPermission,
  mode: CompatMode = 'vapor',
  requiredScope?: string,
): { ctx: AuthContext, denied?: undefined } | { ctx?: undefined, denied: Response } {
  const auth = authorizeRequest(request, permission, requiredScope ? { requiredScope } : undefined)
  if (!auth.ok) {
    if (mode === 'cloud') {
      return {
        denied: jsonApiError(auth.status, auth.status === 401 ? 'Unauthenticated' : 'Forbidden', auth.error),
      }
    }
    if (mode === 'vercel') {
      return {
        denied: compatJson(
          { error: { code: auth.status === 401 ? 'unauthorized' : 'forbidden', message: auth.error } },
          auth.status,
          { 'x-infrahq-compat': 'vercel' },
        ),
      }
    }
    return {
      denied: compatJson(
        { message: auth.error, error: auth.error },
        auth.status,
        { 'x-infrahq-compat': mode },
      ),
    }
  }
  return { ctx: auth.ctx }
}

export function normalizeBaseHost(request: any): string {
  try {
    const raw = String(request?.url || '')
    if (raw.startsWith('http://') || raw.startsWith('https://')) {
      const u = new URL(raw)
      return `${u.protocol}//${u.host}`
    }
  }
  catch {}
  return (process.env.APP_URL || 'https://infrahq.org').replace(/\/+$/, '')
}
