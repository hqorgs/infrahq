/**
 * Persistence for the Forge-compatible API (`forge_records`).
 *
 * A row is either the integer-id handle for a native InfraHQ record (see
 * `nativeId`) or a whole resource in its own right. Every query here is
 * tenant-scoped by `team_id` in the statement itself, so a handler cannot
 * reach another team's rows by getting a scope argument wrong.
 *
 * Statements go through `db.query()`, which bun:sqlite caches per database,
 * so each distinct SQL string is prepared once for the life of the process.
 */
import { decryptString, encryptString } from '../../../Support/crypto'
import { getStateDb } from '../../../Support/state-store'

export interface ForgeScope {
  serverId?: number
  siteId?: number
  parentId?: number
}

interface RawRow {
  id: number
  team_id: string
  kind: string
  native_id: string | null
  server_id: number
  site_id: number
  parent_id: number
  name: string | null
  status: string | null
  data: string
  created_at: string
  updated_at: string
}

/**
 * A stored record. `data` is parsed on first read: a list that only needs ids
 * and names (most pagination) never pays to decode attributes it won't use.
 */
export class ForgeRow {
  readonly id: number
  readonly teamId: string
  readonly kind: string
  readonly nativeId: string | null
  readonly serverId: number
  readonly siteId: number
  parentId: number
  name: string | null
  status: string | null
  readonly createdAt: string
  updatedAt: string
  private raw: string
  private parsed: Record<string, any> | undefined

  constructor(row: RawRow) {
    this.id = row.id
    this.teamId = row.team_id
    this.kind = row.kind
    this.nativeId = row.native_id
    this.serverId = row.server_id
    this.siteId = row.site_id
    this.parentId = row.parent_id
    this.name = row.name
    this.status = row.status
    this.createdAt = row.created_at
    this.updatedAt = row.updated_at
    this.raw = row.data
  }

  get data(): Record<string, any> {
    return this.parsed ??= this.raw === '{}' ? {} : JSON.parse(this.raw)
  }

  set data(value: Record<string, any>) {
    this.parsed = value
  }
}

/** The current time, to the second, in the form Forge timestamps take. */
export function timestamp(date = new Date()): string {
  return `${date.toISOString().slice(0, 19)}Z`
}

/** Encrypt a secret before it is written into a record's `data`. */
export function seal(value: string): string {
  return encryptString(value)
}

/** Read back a sealed secret. A value that will not decrypt reads as empty. */
export function unseal(value: unknown): string {
  if (typeof value !== 'string' || value === '')
    return ''
  try {
    return decryptString(value)
  }
  catch {
    return ''
  }
}

/**
 * The index a list reads, named outright. Left to choose, SQLite takes the
 * team-only index because it hands rows back in id order, and then reads
 * every record the team owns to find the handful a list is after.
 *
 * `ordered` says the index already yields the scope's rows in id order: true
 * for the whole organization, for one server, and for an exact parent.
 */
function indexFor(scope: ForgeScope): { index: string, ordered: boolean } {
  const server = scope.serverId !== undefined
  const site = scope.siteId !== undefined
  const parent = scope.parentId !== undefined
  if (!site && !parent)
    return { index: `INDEXED BY ${server ? 'forge_records_server_idx' : 'forge_records_kind_idx'}`, ordered: true }
  return { index: 'INDEXED BY forge_records_scope_idx', ordered: server && site && parent }
}

function scopeClause(scope: ForgeScope): { sql: string, params: number[] } {
  let sql = ''
  const params: number[] = []
  if (scope.serverId !== undefined) {
    sql += ' AND server_id = ?'
    params.push(scope.serverId)
  }
  if (scope.siteId !== undefined) {
    sql += ' AND site_id = ?'
    params.push(scope.siteId)
  }
  if (scope.parentId !== undefined) {
    sql += ' AND parent_id = ?'
    params.push(scope.parentId)
  }
  return { sql, params }
}

export interface NewForgeRecord {
  teamId: string
  kind: string
  nativeId?: string | null
  serverId?: number
  siteId?: number
  parentId?: number
  name?: string | null
  status?: string | null
  data?: Record<string, any>
  createdAt?: string
}

const INSERT = 'INSERT INTO forge_records (team_id, kind, native_id, server_id, site_id, parent_id, name, status, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *'

export function insertRecord(record: NewForgeRecord): ForgeRow {
  const now = record.createdAt || timestamp()
  const row = getStateDb().query(INSERT).get(
    record.teamId,
    record.kind,
    record.nativeId ?? null,
    record.serverId ?? 0,
    record.siteId ?? 0,
    record.parentId ?? 0,
    record.name ?? null,
    record.status ?? null,
    record.data ? JSON.stringify(record.data) : '{}',
    now,
    now,
  ) as RawRow
  return new ForgeRow(row)
}

export function findRecord(teamId: string, kind: string, id: number): ForgeRow | null {
  if (!Number.isSafeInteger(id) || id <= 0)
    return null
  const row = getStateDb().query('SELECT * FROM forge_records WHERE id = ? AND team_id = ? AND kind = ?').get(id, teamId, kind) as RawRow | null
  return row ? new ForgeRow(row) : null
}

/**
 * A record by id alone, across teams. Only for callers that prove their right
 * to it some other way, such as a heartbeat ping carrying the row's secret.
 */
export function getRecordById(id: number): ForgeRow | null {
  const row = getStateDb().query('SELECT * FROM forge_records WHERE id = ?').get(id) as RawRow | null
  return row ? new ForgeRow(row) : null
}

/**
 * Every record of a kind left in one of these statuses, across teams. Read
 * once when the process starts, to find work a previous process never
 * finished.
 */
export function recordsInStatus(kind: string, statuses: string[]): ForgeRow[] {
  const rows = getStateDb().query(`SELECT * FROM forge_records WHERE kind = ? AND status IN (${statuses.map(() => '?').join(', ')}) ORDER BY id`).all(kind, ...statuses) as RawRow[]
  return rows.map(row => new ForgeRow(row))
}

/** Every record of a kind whose data has `value` under `key`, across teams. For the same reader. */
export function recordsWhereData(kind: string, key: string, value: string): ForgeRow[] {
  const rows = getStateDb().query('SELECT * FROM forge_records WHERE kind = ? AND json_extract(data, ?) = ? ORDER BY id').all(kind, `$.${key}`, value) as RawRow[]
  return rows.map(row => new ForgeRow(row))
}

export function findRecordByNative(teamId: string, kind: string, nativeId: string): ForgeRow | null {
  const row = getStateDb().query('SELECT * FROM forge_records WHERE team_id = ? AND kind = ? AND native_id = ?').get(teamId, kind, nativeId) as RawRow | null
  return row ? new ForgeRow(row) : null
}

export function findRecordByName(teamId: string, kind: string, scope: ForgeScope, name: string): ForgeRow | null {
  const { sql, params } = scopeClause(scope)
  const row = getStateDb().query(`SELECT * FROM forge_records ${indexFor(scope).index} WHERE team_id = ? AND kind = ?${sql} AND name = ? ORDER BY id LIMIT 1`).get(teamId, kind, ...params, name) as RawRow | null
  return row ? new ForgeRow(row) : null
}

/** Every record of a kind within a scope, in id order (or newest first). */
export function listRecords(teamId: string, kind: string, scope: ForgeScope = {}, desc = false): ForgeRow[] {
  const { sql, params } = scopeClause(scope)
  const rows = getStateDb().query(`SELECT * FROM forge_records ${indexFor(scope).index} WHERE team_id = ? AND kind = ?${sql} ORDER BY id${desc ? ' DESC' : ''}`).all(teamId, kind, ...params) as RawRow[]
  return rows.map(row => new ForgeRow(row))
}

/**
 * One page of a list, straight from the scope index: the rows after `afterId`
 * (before it, when walking newest first), plus one extra so the caller knows
 * whether another page follows. An `afterId` of 0 starts from the beginning.
 */
export function pageRecords(teamId: string, kind: string, scope: ForgeScope, afterId: number, limit: number, desc = false): ForgeRow[] {
  const { sql, params } = scopeClause(scope)
  const { index, ordered } = indexFor(scope)
  const from = `FROM forge_records ${index} WHERE team_id = ? AND kind = ?${sql}${afterId > 0 ? ` AND id ${desc ? '<' : '>'} ?` : ''} ORDER BY id${desc ? ' DESC' : ''} LIMIT ?`
  const args = afterId > 0 ? [teamId, kind, ...params, afterId, limit + 1] : [teamId, kind, ...params, limit + 1]
  // In order already: the page is the first rows the index yields. Otherwise
  // pick the page's ids from the index alone, and only then read those rows.
  const rows = getStateDb().query(ordered
    ? `SELECT * ${from}`
    : `SELECT * FROM forge_records WHERE id IN (SELECT id ${from}) ORDER BY id${desc ? ' DESC' : ''}`).all(...args) as RawRow[]
  return rows.map(row => new ForgeRow(row))
}

export function countRecords(teamId: string, kind: string, scope: ForgeScope = {}): number {
  const { sql, params } = scopeClause(scope)
  const row = getStateDb().query(`SELECT COUNT(*) AS c FROM forge_records ${indexFor(scope).index} WHERE team_id = ? AND kind = ?${sql}`).get(teamId, kind, ...params) as { c: number }
  return row.c
}

export function updateRecord(
  row: ForgeRow,
  patch: { name?: string | null, status?: string | null, data?: Record<string, any>, parentId?: number },
): ForgeRow {
  if (patch.name !== undefined)
    row.name = patch.name
  if (patch.status !== undefined)
    row.status = patch.status
  if (patch.parentId !== undefined)
    row.parentId = patch.parentId
  if (patch.data !== undefined)
    row.data = { ...row.data, ...patch.data }
  row.updatedAt = timestamp()
  getStateDb().query('UPDATE forge_records SET name = ?, status = ?, parent_id = ?, data = ?, updated_at = ? WHERE id = ? AND team_id = ?')
    .run(row.name, row.status, row.parentId, JSON.stringify(row.data), row.updatedAt, row.id, row.teamId)
  return row
}

/**
 * Change a record that may have moved on since it was read. Work that
 * finishes after its request has answered holds an old copy of the row, and
 * writing that copy back would undo whatever happened in between.
 */
export function patchRecord(id: number, patch: Parameters<typeof updateRecord>[1]): ForgeRow | null {
  const row = getRecordById(id)
  return row ? updateRecord(row, patch) : null
}

export function deleteRecord(row: ForgeRow): void {
  getStateDb().query('DELETE FROM forge_records WHERE id = ? AND team_id = ?').run(row.id, row.teamId)
}

/** Remove every record of a kind within a scope. Returns how many went. */
export function deleteRecords(teamId: string, kind: string, scope: ForgeScope): number {
  const { sql, params } = scopeClause(scope)
  return getStateDb().query(`DELETE FROM forge_records ${indexFor(scope).index} WHERE team_id = ? AND kind = ?${sql}`).run(teamId, kind, ...params).changes
}

/** Remove everything that lived on a server (or a site), whatever its kind. */
export function deleteScope(teamId: string, scope: { serverId: number } | { siteId: number }): void {
  const db = getStateDb()
  if ('siteId' in scope)
    db.query('DELETE FROM forge_records WHERE team_id = ? AND site_id = ?').run(teamId, scope.siteId)
  else
    db.query('DELETE FROM forge_records WHERE team_id = ? AND server_id = ?').run(teamId, scope.serverId)
}

/**
 * The handle row for a native record, created the first time it is needed.
 *
 * `INSERT ... ON CONFLICT DO NOTHING` followed by a read keeps this correct
 * when two requests meet the same native record for the first time at once:
 * the unique index on (team, kind, native id) lets exactly one insert win and
 * both callers read the same integer id.
 */
export function handleFor(teamId: string, kind: string, nativeId: string, scope: ForgeScope = {}, createdAt?: string): ForgeRow {
  const existing = findRecordByNative(teamId, kind, nativeId)
  if (existing)
    return existing
  const now = createdAt || timestamp()
  getStateDb().query('INSERT INTO forge_records (team_id, kind, native_id, server_id, site_id, parent_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, \'{}\', ?, ?) ON CONFLICT DO NOTHING')
    .run(teamId, kind, nativeId, scope.serverId ?? 0, scope.siteId ?? 0, scope.parentId ?? 0, now, now)
  return findRecordByNative(teamId, kind, nativeId)!
}

/**
 * Handle rows for a whole list of native records in two statements rather
 * than two per record: one read for the handles that exist, one transaction
 * for the ones that do not.
 */
export function handlesFor(
  teamId: string,
  kind: string,
  natives: Array<{ nativeId: string, scope?: ForgeScope, createdAt?: string }>,
): Map<string, ForgeRow> {
  const handles = new Map<string, ForgeRow>()
  if (natives.length === 0)
    return handles

  const db = getStateDb()
  const rows = db.query('SELECT * FROM forge_records WHERE team_id = ? AND kind = ? AND native_id IS NOT NULL').all(teamId, kind) as RawRow[]
  for (const row of rows)
    handles.set(row.native_id!, new ForgeRow(row))

  const missing = natives.filter(native => !handles.has(native.nativeId))
  if (missing.length > 0) {
    db.transaction(() => {
      for (const native of missing)
        handles.set(native.nativeId, handleFor(teamId, kind, native.nativeId, native.scope, native.createdAt))
    })()
  }
  return handles
}
