/**
 * Dispatcher for the Forge-compatible API.
 *
 * Every route runs the same pipeline: authenticate, authorise, rate limit,
 * resolve the organization, validate the body against the contract, run the
 * handler, and shape what it returns into the response the contract promises
 * for that operation. A handler only ever deals in domain terms: it returns
 * items and throws `ForgeError`s, and never builds a response itself.
 *
 * Everything that can be decided per operation (its permission, validator and
 * serializer) is decided once, when the operation is bound, so a request does
 * no lookups by name.
 */
import type { AuthContext, InfraPermission } from '../../../Support/team-permissions'
import type { ForgeField, ForgeOperation, ForgeResourceShape } from './contract'
import type { ForgeCursor, ForgeQuery } from './http'
import type { ForgeRow } from './store'
import type { ValidationResult } from './validate'
import { rateLimit } from '@stacksjs/router'
import infrahqConfig from '../../../../config/infrahq'
import { getTeam } from '../../../Support/state-store'
import { authorizeRequest } from '../../../Support/team-permissions'
import { forgeResource } from './contract'
import {
  apiRoot,
  decodeCursor,
  documentResponse,
  emptyResponse,
  encodeCursor,
  errorResponse,
  failedAction,
  forbidden,
  ForgeError,
  invalid,
  notFound,
  rawResponse,
  readBody,
  readQuery,
  tooManyRequests,
  unauthenticated,
} from './http'
import { permissionFor } from './permissions'
import { recoverInterrupted } from './remote'
import { validatorFor } from './validate'

export interface ForgeRelation {
  type: string
  id: number | string
}

/** One resource, in domain terms. The engine turns it into a JSON:API object. */
export interface ForgeItem {
  id: number | string
  attrs: Record<string, unknown>
  /** Path of the resource relative to the API root. */
  self?: string
  /** Further links, as absolute URLs or paths on this host. */
  links?: Record<string, string>
  rels?: Record<string, ForgeRelation | ForgeRelation[] | null>
  /** Related resources to side-load. `raw` is for types the contract does not describe. */
  included?: Array<{ shape: string, item: ForgeItem } | { raw: { id: string, type: string, attributes: Record<string, unknown> } }>
}

/**
 * A list a handler has not shaped yet. Returning rows with a mapper lets the
 * engine page first and shape only the rows that will be sent.
 */
export interface ForgeList<T = any> {
  rows: T[]
  idOf: (row: T) => number
  toItem: (row: T) => ForgeItem
  /** Set when the rows were already cut to one page (plus one) by the store. */
  paged?: boolean
  /** Newest first: rows are in descending id order and pages walk downwards. */
  desc?: boolean
}

export interface ForgeOrg {
  slug: string
  name: string
  teamId: string
  createdAt: string | null
}

export interface ForgeCall {
  op: ForgeOperation
  request: any
  ctx: AuthContext
  org: ForgeOrg
  params: Record<string, string>
  body: Record<string, any>
  query: ForgeQuery
  /** Absolute URL of the API root, for links. */
  root: string
}

export type ForgeResult = ForgeItem | ForgeItem[] | ForgeList | string | Record<string, unknown> | void | null
export type ForgeHandler = (call: ForgeCall) => ForgeResult | Promise<ForgeResult>

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

interface Serializer {
  shape: ForgeResourceShape
  names: string[]
  defaults: unknown[]
}

const serializers = new Map<string, Serializer>()

function defaultFor(field: ForgeField): unknown {
  if (field.z === 1)
    return null
  if (field.e?.length)
    return field.e[0]
  switch (field.t[0]) {
    case 's': return ''
    case 'i':
    case 'n': return 0
    case 'b': return false
    case 'a': return []
    case 'o': return {}
    default: return null
  }
}

function serializerFor(name: string): Serializer {
  let serializer = serializers.get(name)
  if (!serializer) {
    const shape = forgeResource(name)
    const names = Object.keys(shape.attrs)
    serializer = { shape, names, defaults: names.map(attr => defaultFor(shape.attrs[attr]!)) }
    serializers.set(name, serializer)
  }
  return serializer
}

/**
 * Shape one item as a JSON:API resource object. Attributes are written in
 * contract order and every declared attribute is present, so a client that
 * hydrates by field name always finds the field, typed as documented.
 */
export function toResourceObject(shapeName: string, item: ForgeItem, root: string): Record<string, unknown> {
  const { shape, names, defaults } = serializerFor(shapeName)
  const attributes: Record<string, unknown> = {}
  const attrs = item.attrs
  for (let i = 0; i < names.length; i++) {
    const name = names[i]!
    const value = attrs[name]
    attributes[name] = value === undefined ? defaults[i] : value
  }

  const object: Record<string, unknown> = { id: String(item.id), type: shape.type, attributes }
  if (item.rels) {
    const relationships: Record<string, unknown> = {}
    for (const rel of shape.rels) {
      const value = item.rels[rel]
      if (value !== undefined)
        relationships[rel] = { data: Array.isArray(value) ? value.map(identifier) : value === null ? null : identifier(value) }
    }
    object.relationships = relationships
  }
  if (shape.links && item.self)
    object.links = item.links ? { self: `${root}/${item.self}`, ...item.links } : { self: `${root}/${item.self}` }
  return object
}

function identifier(rel: ForgeRelation): { type: string, id: string } {
  return { type: rel.type, id: String(rel.id) }
}

function collectIncluded(items: ForgeItem[], root: string): Array<Record<string, unknown>> | null {
  let included: Array<Record<string, unknown>> | null = null
  let seen: Set<string> | null = null
  for (const item of items) {
    if (!item.included)
      continue
    for (const entry of item.included) {
      const object: Record<string, unknown> = 'raw' in entry ? entry.raw : toResourceObject(entry.shape, entry.item, root)
      const key = `${object.type}:${object.id}`
      if ((seen ??= new Set()).has(key))
        continue
      seen.add(key)
      ;(included ??= []).push(object)
    }
  }
  return included
}

// ---------------------------------------------------------------------------
// Lists: filter, sort, page
// ---------------------------------------------------------------------------

function isForgeList(value: unknown): value is ForgeList {
  return !!value && typeof value === 'object' && Array.isArray((value as ForgeList).rows) && typeof (value as ForgeList).toItem === 'function'
}

function badRequest(kind: string, given: string[], allowed: string[] | undefined): ForgeError {
  return failedAction(`Requested ${kind}(s) \`${given.join(', ')}\` are not allowed. Allowed ${kind}(s) are \`${(allowed || []).join(', ')}\`.`)
}

function compare(a: unknown, b: unknown): number {
  if (a === b)
    return 0
  if (a === null || a === undefined)
    return -1
  if (b === null || b === undefined)
    return 1
  if (typeof a === 'number' && typeof b === 'number')
    return a - b
  return String(a) < String(b) ? -1 : 1
}

interface Page {
  items: ForgeItem[]
  next: ForgeCursor | null
}

function pageOf(op: ForgeOperation, query: ForgeQuery, result: ForgeItem[] | ForgeList): Page {
  const { filters, sort, size } = query
  const cursor = decodeCursor(query.cursor)

  if (filters) {
    const unknown = Object.keys(filters).filter(name => !op.f?.includes(name))
    if (unknown.length)
      throw badRequest('filter', unknown, op.f)
  }
  if (sort) {
    const unknown = sort.filter(name => !op.s?.includes(name.replace(/^-/, '')))
    if (unknown.length)
      throw badRequest('sort', unknown, op.s)
  }

  // Fast path: nothing to filter or sort on, so page by id and shape only the
  // rows that are going out.
  if (!filters && !sort && isForgeList(result) && (result.paged || !result.desc)) {
    const { rows, idOf, toItem } = result
    let start = 0
    if (!result.paged && cursor) {
      const after = Number(cursor.id)
      let low = 0
      let high = rows.length
      while (low < high) {
        const mid = (low + high) >> 1
        if (idOf(rows[mid]) <= after)
          low = mid + 1
        else high = mid
      }
      start = low
    }
    const slice = rows.slice(start, start + size)
    const more = rows.length > start + size
    return { items: slice.map(toItem), next: more ? { id: idOf(slice[slice.length - 1]) } : null }
  }

  let items = isForgeList(result) ? result.rows.map(result.toItem) : result
  if (filters) {
    for (const [name, wanted] of Object.entries(filters)) {
      const needle = wanted.toLowerCase()
      items = items.filter((item) => {
        const value = item.attrs[name]
        if (typeof value === 'string')
          return value.toLowerCase().includes(needle)
        return value !== null && value !== undefined && String(value) === wanted
      })
    }
  }

  const newestFirst = isForgeList(result) && result.desc === true
  const key = sort?.[0]?.replace(/^-/, '')
  const descending = sort?.[0]?.startsWith('-') ?? false
  const order = (a: ForgeItem, b: ForgeItem): number => {
    if (key) {
      const byKey = compare(a.attrs[key], b.attrs[key])
      if (byKey !== 0)
        return descending ? -byKey : byKey
    }
    // Ties follow the direction of the sort, so "newest first" stays newest first.
    const byId = compare(Number(a.id), Number(b.id))
    return (key ? descending : newestFirst) ? -byId : byId
  }
  if (key || !isForgeList(result))
    items = [...items].sort(order)

  let start = 0
  if (cursor) {
    const last: ForgeItem = { id: cursor.id, attrs: key ? { [key]: cursor.k } : {} }
    start = items.findIndex(item => order(item, last) > 0)
    if (start === -1)
      start = items.length
  }
  const slice = items.slice(start, start + size)
  const lastItem = slice[slice.length - 1]
  const more = items.length > start + size
  return {
    items: slice,
    next: more && lastItem ? { id: lastItem.id, ...(key ? { k: lastItem.attrs[key] as ForgeCursor['k'] } : {}) } : null,
  }
}

/**
 * The contract lists includes for collections only, but a single resource
 * takes the same ones (Forge's SDK asks for `include=tags` on one server), so
 * an operation that names none allows its resource's relationships.
 */
function checkIncludes(op: ForgeOperation, query: ForgeQuery): void {
  if (!query.include)
    return
  const allowed = op.i ?? (op.r ? forgeResource(op.r).rels : [])
  const unknown = query.include.filter(name => !allowed.includes(name))
  if (unknown.length)
    throw badRequest('include', unknown, allowed)
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

function resolveOrg(ctx: AuthContext, slug: string | undefined): ForgeOrg {
  const team = getTeam(ctx.teamId)
  const org: ForgeOrg = team
    ? { slug: team.slug, name: team.name, teamId: team.id, createdAt: team.createdAt }
    : { slug: ctx.teamId, name: ctx.teamId, teamId: ctx.teamId, createdAt: null }
  // The slug in the path must name the caller's own workspace. Anything else
  // is reported as missing rather than forbidden, so a token cannot be used
  // to probe which other organizations exist.
  if (slug !== undefined && slug !== org.slug && slug !== org.teamId)
    throw notFound()
  return org
}

function readParams(request: any): Record<string, string> {
  const params = request?.params
  return params && typeof params === 'object' ? params : {}
}

function respond(op: ForgeOperation, call: ForgeCall, result: ForgeResult): Response {
  const { root } = call
  switch (op.k) {
    case 'none':
      return emptyResponse(op.ok)

    case 'one': {
      const item = result as ForgeItem
      const document: Record<string, unknown> = { data: toResourceObject(op.r!, item, root) }
      const included = collectIncluded([item], root)
      if (included)
        document.included = included
      return documentResponse(document, op.ok)
    }

    case 'list': {
      const items = isForgeList(result) ? result.rows.map(result.toItem) : (result as ForgeItem[])
      return documentResponse({ data: items.map(item => toResourceObject(op.r!, item, root)) }, op.ok)
    }

    case 'page': {
      const { items, next } = pageOf(op, call.query, result as ForgeItem[] | ForgeList)
      const path = `${root}${requestPath(call.request)}`
      const nextCursor = next ? encodeCursor(next) : null
      const document: Record<string, unknown> = {
        data: items.map(item => toResourceObject(op.r!, item, root)),
        links: {
          first: path,
          last: null,
          prev: null,
          next: nextCursor ? `${path}?page[cursor]=${nextCursor}` : null,
        },
        meta: { path, per_page: call.query.size, next_cursor: nextCursor, prev_cursor: null },
      }
      const included = collectIncluded(items, root)
      if (included)
        document.included = included
      return documentResponse(document, op.ok)
    }

    default:
      // `raw` operations are the ones that do not answer in JSON:API.
      if (typeof result === 'string')
        return rawResponse(result, op.ok, op.ct || 'text/plain')
      return rawResponse(JSON.stringify(result ?? {}), op.ok, op.ct || 'application/json')
  }
}

/** The request path below the API root, without its query string. */
function requestPath(request: any): string {
  const url = String(request?.url || '')
  const at = url.indexOf('/api/forge')
  if (at === -1)
    return ''
  const end = url.indexOf('?', at)
  return url.slice(at + 10, end === -1 ? undefined : end)
}

/**
 * Bind a handler to an operation. The returned function is what the router
 * calls; it never throws, because every failure becomes a response.
 */
export function bindOperation(op: ForgeOperation, handler: ForgeHandler): (request: any) => Promise<Response> {
  const permission: InfraPermission = permissionFor(op)
  const validate: ((body: Record<string, any>) => ValidationResult) | null = op.q && op.qt === undefined ? validatorFor(op.q) : null
  const scoped = op.p.startsWith('/orgs/{organization}')

  return async (request: any): Promise<Response> => {
    try {
      const auth = authorizeRequest(request, permission)
      if (!auth.ok)
        throw auth.status === 401 ? unauthenticated() : forbidden()
      const ctx = auth.ctx
      // Once per process: work a previous one left unfinished is closed off.
      recoverInterrupted()

      const limit = infrahqConfig.forge.rateLimitPerMinute
      if (limit > 0) {
        try {
          await rateLimit('forge-api', limit, { identity: `${ctx.teamId}:${ctx.userId}` }).per('minute')
        }
        catch (limitError) {
          const limited = limitError as { status?: number, statusCode?: number, context?: { retryAfter?: number } }
          if (limited.status === 429 || limited.statusCode === 429)
            throw tooManyRequests(limited.context?.retryAfter ?? 60)
          throw limitError
        }
      }

      const params = readParams(request)
      const org = resolveOrg(ctx, scoped ? params.organization : undefined)

      let body: Record<string, any> = {}
      if (validate) {
        const checked = validate(readBody(request))
        if (checked.errors)
          throw invalid(checked.errors)
        body = checked.data
      }
      else if (op.q) {
        body = readBody(request)
      }

      const query = readQuery(String(request?.url || ''))
      checkIncludes(op, query)
      const call: ForgeCall = { op, request, ctx, org, params, body, query, root: apiRoot(request) }
      return respond(op, call, await handler(call))
    }
    catch (error) {
      if (error instanceof ForgeError)
        return errorResponse(error)
      console.error(`[forge-compat] ${op.id} failed:`, error)
      return errorResponse(new ForgeError(500, 'Server Error'))
    }
  }
}

/** Resolve a path parameter that must be a positive integer id. */
export function idParam(call: ForgeCall, name: string): number {
  const id = Number(call.params[name])
  if (!Number.isSafeInteger(id) || id <= 0)
    throw notFound()
  return id
}

/** A record that must exist, or the request is for something missing. */
export function mustExist<T>(value: T | null | undefined): T {
  if (value === null || value === undefined)
    throw notFound()
  return value
}

/** A list over store rows, shaped lazily. */
export function rowList(rows: ForgeRow[], toItem: (row: ForgeRow) => ForgeItem, paged = false, desc = false): ForgeList<ForgeRow> {
  return { rows, idOf: row => row.id, toItem, paged, desc }
}
