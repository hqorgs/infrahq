/**
 * Model-Driven Schema Runner, `_migrations` Ledger, Batch Rollback & Corpus Verifier (`#590`).
 *
 * Applies the auto-generated SQLite migration corpus (`database/migrations/*.sql`,
 * generated strictly from `app/Models/*.ts`) onto a SQLite database instance,
 * tracking applied files with SHA-256 checksums and batch numbers in `_migrations`.
 */
import type { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT_DIR = resolve(import.meta.dir, '../..')
const MIGRATIONS_DIR = join(ROOT_DIR, 'database/migrations')

export const GENERATED_SQL_MARKER = '-- qb:generated'

export interface AppliedMigrationRecord {
  filename: string
  batch: number
  checksum: string
  appliedAt: string
}

function ensureMigrationsLedger(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      filename TEXT PRIMARY KEY,
      batch INTEGER NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `)
}

export function listGeneratedSqliteMigrationFiles(migrationsDir = MIGRATIONS_DIR): string[] {
  if (!existsSync(migrationsDir))
    return []
  return readdirSync(migrationsDir)
    .filter(f => f.endsWith('.sql'))
    .sort()
}

export function listAppliedMigrations(db: Database): AppliedMigrationRecord[] {
  ensureMigrationsLedger(db)
  const rows = db.query('SELECT filename, batch, checksum, applied_at FROM _migrations ORDER BY batch ASC, filename ASC').all() as Array<{
    filename: string
    batch: number
    checksum: string
    applied_at: string
  }>
  return rows.map(r => ({
    filename: r.filename,
    batch: r.batch,
    checksum: r.checksum,
    appliedAt: r.applied_at,
  }))
}

export function applyGeneratedModelMigrations(db: Database, migrationsDir = MIGRATIONS_DIR): { appliedFiles: number, skippedFiles: number, batch: number } {
  ensureMigrationsLedger(db)
  const files = listGeneratedSqliteMigrationFiles(migrationsDir)
  const existing = new Set(
    (db.query('SELECT filename FROM _migrations').all() as Array<{ filename: string }>).map(r => r.filename),
  )
  const maxBatchRow = db.query('SELECT COALESCE(MAX(batch), 0) as b FROM _migrations').get() as { b: number } | null
  const nextBatch = (maxBatchRow?.b ?? 0) + 1
  const insert = db.prepare('INSERT OR REPLACE INTO _migrations (filename, batch, checksum, applied_at) VALUES (?, ?, ?, ?)')

  let appliedFiles = 0
  let skippedFiles = 0
  const now = new Date().toISOString()

  for (const file of files) {
    if (existing.has(file)) {
      skippedFiles++
      continue
    }
    const sql = readFileSync(join(migrationsDir, file), 'utf8')
    const checksum = createHash('sha256').update(sql).digest('hex').slice(0, 16)
    db.exec(sql)
    insert.run(file, nextBatch, checksum, now)
    appliedFiles++
  }
  return { appliedFiles, skippedFiles, batch: appliedFiles > 0 ? nextBatch : Math.max(1, nextBatch - 1) }
}

export function rollbackLastMigrationBatch(db: Database, migrationsDir = MIGRATIONS_DIR): {
  rolledBackBatch: number
  droppedTables: string[]
  removedFiles: string[]
} {
  ensureMigrationsLedger(db)
  const maxBatchRow = db.query('SELECT COALESCE(MAX(batch), 0) as b FROM _migrations').get() as { b: number } | null
  const batch = maxBatchRow?.b ?? 0
  if (batch <= 0)
    return { rolledBackBatch: 0, droppedTables: [], removedFiles: [] }

  const rows = db.query('SELECT filename FROM _migrations WHERE batch = ? ORDER BY filename DESC').all(batch) as Array<{ filename: string }>
  const droppedTables: string[] = []
  const removedFiles: string[] = []

  for (const row of rows) {
    const filePath = join(migrationsDir, row.filename)
    if (existsSync(filePath)) {
      const sql = readFileSync(filePath, 'utf8')
      for (const m of sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([a-zA-Z0-9_]+)["`]?/gi)) {
        if (m[1]) {
          db.exec(`DROP TABLE IF EXISTS "${m[1]}";`)
          droppedTables.push(m[1])
        }
      }
    }
    db.prepare('DELETE FROM _migrations WHERE filename = ?').run(row.filename)
    removedFiles.push(row.filename)
  }

  return { rolledBackBatch: batch, droppedTables, removedFiles }
}

export interface ModelCorpusVerification {
  ok: boolean
  modelFiles: number
  sqliteMigrationFiles: number
  postgresMigrationFiles: number
  handWrittenFiles: string[]
  missingModelsInCorpus: string[]
}

export function verifyGeneratedModelMigrations(rootDir = ROOT_DIR): ModelCorpusVerification {
  const modelsDir = join(rootDir, 'app/Models')
  const sqliteDir = join(rootDir, 'database/migrations')
  const pgDir = join(sqliteDir, 'postgres')

  const modelFiles = existsSync(modelsDir)
    ? readdirSync(modelsDir).filter(f => f.endsWith('.ts')).sort()
    : []
  const sqliteEntries = existsSync(sqliteDir)
    ? readdirSync(sqliteDir).filter(f => f.endsWith('.sql') || f.endsWith('.ts')).sort()
    : []
  const pgEntries = existsSync(pgDir)
    ? readdirSync(pgDir).filter(f => f.endsWith('.sql') || f.endsWith('.ts')).sort()
    : []

  const handWrittenFiles: string[] = []
  const corpusSqlTables = new Set<string>()

  for (const file of sqliteEntries) {
    const content = readFileSync(join(sqliteDir, file), 'utf8')
    if (!content.trimStart().startsWith(GENERATED_SQL_MARKER) && !content.trimStart().startsWith('// qb:generated')) {
      handWrittenFiles.push(file)
    }
    for (const m of content.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([a-zA-Z0-9_]+)["`]?/gi)) {
      if (m[1])
        corpusSqlTables.add(m[1].toLowerCase())
    }
  }

  const missingModelsInCorpus: string[] = []
  for (const mf of modelFiles) {
    const src = readFileSync(join(modelsDir, mf), 'utf8')
    const match = src.match(/table:\s*['"]([a-zA-Z0-9_]+)['"]/)
    if (match?.[1] && !corpusSqlTables.has(match[1].toLowerCase())) {
      missingModelsInCorpus.push(match[1])
    }
  }

  return {
    ok: handWrittenFiles.length === 0
      && missingModelsInCorpus.length === 0
      && modelFiles.length > 0
      && sqliteEntries.length === modelFiles.length
      && pgEntries.length === modelFiles.length,
    modelFiles: modelFiles.length,
    sqliteMigrationFiles: sqliteEntries.length,
    postgresMigrationFiles: pgEntries.length,
    handWrittenFiles,
    missingModelsInCorpus,
  }
}
