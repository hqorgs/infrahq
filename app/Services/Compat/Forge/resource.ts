/**
 * The controller most Forge resources share.
 *
 * A monitor, a redirect rule, an nginx template and a heartbeat differ in
 * their fields, not in how they are listed, shown, made, changed and removed.
 * `resource()` registers those routes from one description, so each resource
 * is a few lines saying what is particular to it.
 */
import type { ForgeCall, ForgeHandler, ForgeItem, ForgeList } from './engine'
import type { RemoteResult } from './remote'
import type { ForgeRow, ForgeScope } from './store'
import type { ServerCtx } from './context'
import { recordEvent, serverById, serverOf, siteOf } from './context'
import { idParam, rowList } from './engine'
import { decodeCursor, invalidField, notFound } from './http'
import { on } from './registry'
import { act, isLinked } from './remote'
import { deleteRecord, findRecord, findRecordByName, insertRecord, listRecords, pageRecords, patchRecord, updateRecord } from './store'

export interface Scoped {
  /** Where records of this resource live. */
  scope: ForgeScope
  /** Path of the scope, relative to the API root. */
  base: string
  serverId: number
  siteId: number
}

export interface Draft {
  name?: string | null
  status?: string | null
  data?: Record<string, any>
  parentId?: number
}

/** The script for a change, or the script with something to do once it has run. */
export type RemoteHook = (call: ForgeCall, row: ForgeRow, server: ServerCtx) => (() => string) | { script: () => string, done?: (result: RemoteResult) => void } | undefined

export interface ResourceSpec {
  /** `forge_records.kind`. */
  kind: string
  /** Route of the collection, in registry shorthand: `@$/monitors`. */
  route: string
  /** Name of the id parameter in the item route. */
  param: string
  /** Which of list, create, read, update and delete to register. */
  ops: string
  /** Verb the update route uses. */
  updateVerb?: 'PUT' | 'PATCH'
  /** What the event log calls one of these: `Monitor`. Omit to log nothing. */
  label?: string
  /** A body field that must be unique within the scope, checked on create. */
  unique?: string
  /** Attributes of a stored row. Defaults to its data plus name, status and timestamps. */
  attrs?: (row: ForgeRow, call: ForgeCall) => Record<string, unknown>
  /** Turn a validated create body into a row. */
  create?: (call: ForgeCall, scoped: Scoped) => Draft
  /** Turn a validated update body into a change. */
  update?: (call: ForgeCall, row: ForgeRow, scoped: Scoped) => Draft
  /** Runs after a row is created. */
  created?: (call: ForgeCall, row: ForgeRow, scoped: Scoped) => void
  /**
   * What creating and removing one does on a linked server: each returns the
   * script, or nothing when there is none to run. A resource created with the
   * status `installed` reads `installing` until its script has run, and
   * `failed` if it did not succeed.
   */
  remote?: {
    created?: RemoteHook
    updated?: RemoteHook
    removed?: RemoteHook
  }
  /** Runs before a row is deleted. Throw to refuse. */
  removing?: (call: ForgeCall, row: ForgeRow, scoped: Scoped) => void
  /** Runs after a row is deleted. */
  removed?: (call: ForgeCall, row: ForgeRow, scoped: Scoped) => void
  /** List newest first, as Forge does for logs of things that happened. */
  desc?: boolean
  /** Filter narrowing the list beyond its scope. */
  where?: (row: ForgeRow, call: ForgeCall, scoped: Scoped) => boolean
}

/** Resolve the scope a route addresses from the first character run of its shorthand. */
export function scopeFor(route: string): (call: ForgeCall) => Scoped {
  if (route.startsWith('@$%')) {
    return (call) => {
      const site = siteOf(call)
      return {
        scope: { serverId: site.server.id, siteId: site.id },
        base: `orgs/${call.org.slug}/servers/${site.server.id}/sites/${site.id}`,
        serverId: site.server.id,
        siteId: site.id,
      }
    }
  }
  if (route.startsWith('@$')) {
    return (call) => {
      const server = serverOf(call)
      return { scope: { serverId: server.id }, base: `orgs/${call.org.slug}/servers/${server.id}`, serverId: server.id, siteId: 0 }
    }
  }
  if (route.startsWith('@'))
    return call => ({ scope: { serverId: 0, siteId: 0 }, base: `orgs/${call.org.slug}`, serverId: 0, siteId: 0 })
  return () => ({ scope: { serverId: 0, siteId: 0 }, base: '', serverId: 0, siteId: 0 })
}

/** The part of a route shorthand after its scope: `monitors`. */
export function routeTail(route: string): string {
  return route.replace(/^[@$%]*\//, '')
}

export function defaultAttrs(row: ForgeRow): Record<string, unknown> {
  return { ...row.data, name: row.name, status: row.status, created_at: row.createdAt, updated_at: row.updatedAt }
}

export interface ResourceApi {
  /** Find the row a call's id parameter names, or fail as not found. */
  find: (call: ForgeCall, scoped?: Scoped) => { row: ForgeRow, scoped: Scoped }
  item: (call: ForgeCall, row: ForgeRow, scoped: Scoped) => ForgeItem
  scoped: (call: ForgeCall) => Scoped
}

export function resource(spec: ResourceSpec): ResourceApi {
  const { kind, route, param } = spec
  const scopedOf = scopeFor(route)
  const tail = routeTail(route)
  const attrs = spec.attrs ?? defaultAttrs

  const item = (call: ForgeCall, row: ForgeRow, scoped: Scoped): ForgeItem => ({
    id: row.id,
    attrs: attrs(row, call),
    self: `${scoped.base ? `${scoped.base}/` : ''}${tail}/${row.id}`,
  })

  const find = (call: ForgeCall, given?: Scoped): { row: ForgeRow, scoped: Scoped } => {
    const scoped = given ?? scopedOf(call)
    const row = findRecord(call.org.teamId, kind, idParam(call, param))
    if (!row || row.serverId !== (scoped.scope.serverId ?? row.serverId) || (scoped.scope.siteId !== undefined && row.siteId !== scoped.scope.siteId))
      throw notFound()
    if (spec.where && !spec.where(row, call, scoped))
      throw notFound()
    return { row, scoped }
  }

  const list: ForgeHandler = (call): ForgeList<ForgeRow> => {
    const scoped = scopedOf(call)
    const toItem = (row: ForgeRow): ForgeItem => item(call, row, scoped)
    const { filters, sort, cursor, size } = call.query
    // Nothing to filter or sort on: let the index hand back exactly one page.
    if (!filters && !sort && !spec.where)
      return rowList(pageRecords(call.org.teamId, kind, scoped.scope, Number(decodeCursor(cursor)?.id ?? 0), size, spec.desc), toItem, true, spec.desc)
    let rows = listRecords(call.org.teamId, kind, scoped.scope, spec.desc)
    if (spec.where)
      rows = rows.filter(row => spec.where!(row, call, scoped))
    return rowList(rows, toItem, false, spec.desc)
  }

  const create: ForgeHandler = (call) => {
    const scoped = scopedOf(call)
    if (spec.unique) {
      const value = call.body[spec.unique]
      if (value !== undefined && findRecordByName(call.org.teamId, kind, scoped.scope, String(value)))
        throw invalidField(spec.unique, `The ${spec.unique.replace(/_/g, ' ')} has already been taken.`)
    }
    const draft: Draft = spec.create ? spec.create(call, scoped) : { name: call.body.name ?? null, data: withoutName(call.body) }
    const row = insertRecord({
      teamId: call.org.teamId,
      kind,
      serverId: scoped.serverId,
      siteId: scoped.siteId,
      parentId: draft.parentId,
      name: draft.name,
      status: draft.status,
      data: draft.data,
    })
    spec.created?.(call, row, scoped)
    if (spec.label && scoped.serverId)
      announce(call, scoped, `Creating ${spec.label}${row.name ? ` ${row.name}` : ''}.`, row, spec.remote?.created, true)
    return item(call, row, scoped)
  }

  const read: ForgeHandler = (call) => {
    const { row, scoped } = find(call)
    return item(call, row, scoped)
  }

  const update: ForgeHandler = (call) => {
    const { row, scoped } = find(call)
    const draft: Draft = spec.update ? spec.update(call, row, scoped) : { name: call.body.name, data: withoutName(call.body) }
    updateRecord(row, draft)
    if (spec.label && scoped.serverId)
      announce(call, scoped, `Updating ${spec.label}${row.name ? ` ${row.name}` : ''}.`, row, spec.remote?.updated, false)
    return item(call, row, scoped)
  }

  const remove: ForgeHandler = (call) => {
    const { row, scoped } = find(call)
    spec.removing?.(call, row, scoped)
    deleteRecord(row)
    spec.removed?.(call, row, scoped)
    if (spec.label && scoped.serverId)
      announce(call, scoped, `Removing ${spec.label}${row.name ? ` ${row.name}` : ''}.`, row, spec.remote?.removed, false)
  }

  if (spec.ops.includes('l'))
    on(`GET ${route}`, list)
  if (spec.ops.includes('c'))
    on(`POST ${route}`, create)
  if (spec.ops.includes('r'))
    on(`GET ${route}/{${param}}`, read)
  if (spec.ops.includes('u'))
    on(`${spec.updateVerb ?? 'PUT'} ${route}/{${param}}`, update)
  if (spec.ops.includes('d'))
    on(`DELETE ${route}/{${param}}`, remove)

  return { find, item, scoped: scopedOf }
}

/** Record the event, and on a linked server run what the resource says goes with it. */
function announce(
  call: ForgeCall,
  scoped: Scoped,
  description: string,
  row: ForgeRow,
  build: RemoteHook | undefined,
  tracked: boolean,
): void {
  if (!build)
    return recordEvent(call, scoped.serverId, description, '', scoped.siteId)
  const server = serverById(call.org.teamId, scoped.serverId)
  const built = isLinked(server) ? build(call, row, server) : undefined
  const task = typeof built === 'function' ? { script: built } : built
  const track = tracked && row.status === 'installed'
  const handed = act(call, server, description, task && {
    siteId: scoped.siteId,
    script: task.script,
    done: (result) => {
      if (track)
        patchRecord(row.id, { status: result.ok ? 'installed' : 'failed' })
      task.done?.(result)
    },
    unfinished: track ? { records: [{ id: row.id, status: 'failed' }] } : undefined,
  })
  if (handed && track)
    updateRecord(row, { status: 'installing' })
}

function withoutName(body: Record<string, any>): Record<string, any> {
  if (!('name' in body))
    return body
  const rest = { ...body }
  delete rest.name
  return rest
}

/**
 * A resource there is exactly one of per scope (a site's nginx config, a
 * server's opcache state). It is kept as a single row, made on first write.
 */
export function singleton(kind: string, call: ForgeCall, scoped: Scoped): ForgeRow | null {
  return listRecords(call.org.teamId, kind, { serverId: scoped.serverId, siteId: scoped.siteId })[0] ?? null
}

export function writeSingleton(kind: string, call: ForgeCall, scoped: Scoped, data: Record<string, any>, status?: string | null): ForgeRow {
  const existing = singleton(kind, call, scoped)
  if (existing)
    return updateRecord(existing, { data, status })
  return insertRecord({ teamId: call.org.teamId, kind, serverId: scoped.serverId, siteId: scoped.siteId, data, status })
}

export function dropSingleton(kind: string, call: ForgeCall, scoped: Scoped): void {
  const existing = singleton(kind, call, scoped)
  if (existing)
    deleteRecord(existing)
}
