/** The one database connection: opening it, bringing its tables up to date, transactions and upkeep. */
import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { isDemoDataEnabled } from '../demo-mode'
import { retireDemoOwner, seedDemoWorkspace } from '../demo-workspace'
import { applyGeneratedModelMigrations, refreshModelIndexes } from '../model-schema-runner'
import { tokenTouchedAt } from './tokens'

let dbInstance: Database | null = null

let activeDbPath = ''

export function resetStateStoreForTests(): void {
  if (dbInstance) {
    try {
      dbInstance.close()
    }
    catch {
      // ignore close errors during test teardown
    }
  }
  tokenTouchedAt.clear()
  dbInstance = null
  activeDbPath = ''
}

/** Turning the log on is the one step SQLite does not wait for a lock on. */
function enableWriteAheadLog(db: Database): void {
  const deadline = Date.now() + 5000
  while (true) {
    try {
      db.exec('PRAGMA journal_mode = WAL;')
      return
    }
    catch (error) {
      if ((error as { code?: string }).code !== 'SQLITE_BUSY' || Date.now() > deadline)
        throw error
      Bun.sleepSync(20)
    }
  }
}

export function getStateDb(): Database {
  const dbPath = process.env.INFRAHQ_STATE_DB || process.env.INFRAHQ_DB_PATH || resolve(process.cwd(), 'database', 'infrahq-state.sqlite')
  if (dbInstance && activeDbPath === dbPath)
    return dbInstance

  if (dbInstance) {
    try {
      dbInstance.close()
    }
    catch {}
  }

  if (dbPath !== ':memory:')
    mkdirSync(dirname(dbPath), { recursive: true })

  const db = new Database(dbPath)
  // First, so that the web server, the API and the scheduler can start at once.
  db.exec('PRAGMA busy_timeout = 5000;')
  enableWriteAheadLog(db)
  // With a write-ahead log, NORMAL syncs at checkpoints rather than on every
  // commit. The file cannot be corrupted by a crash; only a power cut can
  // lose the last commits. INFRAHQ_SQLITE_SYNCHRONOUS=FULL restores a sync per write.
  db.exec(`PRAGMA synchronous = ${/^(?:OFF|NORMAL|FULL|EXTRA)$/i.test(process.env.INFRAHQ_SQLITE_SYNCHRONOUS ?? '') ? process.env.INFRAHQ_SQLITE_SYNCHRONOUS : 'NORMAL'};`)
  applyGeneratedModelMigrations(db)

  ensureColumnMigrations(db)
  refreshModelIndexes(db)
  // One process at a time: each looks for what is there before it writes.
  db.transaction(() => isDemoDataEnabled() ? seedDemoWorkspace(db) : retireDemoOwner(db)).immediate()

  dbInstance = db
  activeDbPath = dbPath
  stmtCache.clear()
  return db
}

const stmtCache = new Map<string, ReturnType<Database['prepare']>>()

/**
 * Memoized SQLite prepared statement cache per active DB connection (#1025).
 */
export function cachedPrepare(sql: string) {
  const db = getStateDb()
  let stmt = stmtCache.get(sql)
  if (!stmt) {
    stmt = db.prepare(sql)
    if (stmtCache.size > 256)
      stmtCache.clear()
    stmtCache.set(sql, stmt)
  }
  return stmt
}

/**
 * Periodic SQLite WAL checkpoint & query-planner optimization for self-hosted installs (#1022).
 */
export function runSqliteMaintenanceCheckpoint(): { ok: boolean, walCheckpointed: boolean, pageCount: number } {
  const db = getStateDb()
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);')
    db.exec('PRAGMA optimize;')
    const row = db.query('PRAGMA page_count;').get() as { page_count?: number } | null
    return { ok: true, walCheckpointed: true, pageCount: Number(row?.page_count || 0) }
  }
  catch {
    return { ok: false, walCheckpointed: false, pageCount: 0 }
  }
}

function ensureColumnMigrations(db: Database): void {
  const safeAlter = (sql: string) => {
    try {
      db.exec(sql)
    }
    catch {
      // Column already exists on upgraded SQLite DBs
    }
  }
  safeAlter(`ALTER TABLE cloud_accounts ADD COLUMN team_id TEXT NOT NULL DEFAULT 'team-default'`)
  safeAlter(`ALTER TABLE cloud_accounts ADD COLUMN last_error TEXT`)
  safeAlter(`ALTER TABLE cloud_accounts ADD COLUMN last_synced_at TEXT`)
  safeAlter(`ALTER TABLE webhook_channels ADD COLUMN team_id TEXT NOT NULL DEFAULT 'team-default'`)
  safeAlter(`ALTER TABLE webhook_channels ADD COLUMN url_encrypted TEXT`)
  safeAlter(`ALTER TABLE webhook_channels ADD COLUMN signing_secret_encrypted TEXT`)
  safeAlter(`ALTER TABLE webhook_channels ADD COLUMN last_status INTEGER`)
  safeAlter(`ALTER TABLE kv_overrides ADD COLUMN team_id TEXT NOT NULL DEFAULT 'team-default'`)
  safeAlter(`ALTER TABLE projects ADD COLUMN deploy_hook_token_hash TEXT`)
  safeAlter(`ALTER TABLE audit_logs ADD COLUMN prev_hash TEXT NOT NULL DEFAULT 'GENESIS'`)
  safeAlter(`ALTER TABLE audit_logs ADD COLUMN entry_hash TEXT NOT NULL DEFAULT ''`)
  safeAlter(`ALTER TABLE api_tokens ADD COLUMN last_used_at TEXT`)
  safeAlter(`ALTER TABLE api_tokens ADD COLUMN allowed_projects_json TEXT DEFAULT '[]'`)
  safeAlter(`ALTER TABLE api_tokens ADD COLUMN allowed_cidrs_json TEXT DEFAULT '[]'`)
  safeAlter(`ALTER TABLE environments ADD COLUMN require_approval INTEGER NOT NULL DEFAULT 0`)
  safeAlter(`ALTER TABLE deployments ADD COLUMN simulated INTEGER NOT NULL DEFAULT 0`)
  safeAlter(`ALTER TABLE projects ADD COLUMN status_page INTEGER NOT NULL DEFAULT 0`)
}

let txDepth = 0

/**
 * Re-entrant atomic SQLite IMMEDIATE transaction wrapper (#881, #974).
 * Prevents concurrent read-modify-write lost updates across compat layers and parallel API mutations.
 */
export function withStateTransaction<T>(fn: () => T): T {
  const db = getStateDb()
  if (txDepth > 0) {
    return fn()
  }
  txDepth++
  db.exec('BEGIN IMMEDIATE;')
  try {
    const result = fn()
    db.exec('COMMIT;')
    return result
  }
  catch (err) {
    try {
      db.exec('ROLLBACK;')
    }
    catch {}
    throw err
  }
  finally {
    txDepth--
  }
}
