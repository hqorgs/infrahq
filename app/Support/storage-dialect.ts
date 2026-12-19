/**
 * Dual-Dialect SQLite & PostgreSQL 17 RLS Storage Adapter (`#589`).
 *
 * Bridges InfraHQ's local/air-gapped SQLite engine and production PostgreSQL 17
 * deployments (using `database/migrations/postgres/*.sql` with Row-Level Security
 * policies scoped via `SET LOCAL app.current_tenant = ...`).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { getStateDb } from './state-store'

export type ActiveStorageDialect = 'sqlite' | 'postgres'

export function resolveActiveStorageDialect(): ActiveStorageDialect {
  const conn = (process.env.DB_CONNECTION || 'sqlite').trim().toLowerCase()
  return conn === 'postgres' || conn === 'postgresql' || conn === 'pg' ? 'postgres' : 'sqlite'
}

export function buildPostgresTenantRlsBootstrapSql(teamId: string): string {
  const safeTenant = teamId.replace(/'/g, '\'\'')
  return `SET LOCAL app.current_tenant = '${safeTenant}';`
}

export function loadGeneratedPostgresMigrationSql(rootDir = resolve(import.meta.dir, '../..')): Array<{ filename: string, sql: string }> {
  const pgDir = join(rootDir, 'database/migrations/postgres')
  if (!existsSync(pgDir))
    return []
  return readdirSync(pgDir)
    .filter(f => f.endsWith('.sql'))
    .sort()
    .map(filename => ({ filename, sql: readFileSync(join(pgDir, filename), 'utf8') }))
}

export interface StorageDialectInfo {
  dialect: ActiveStorageDialect
  rlsSupported: boolean
  postgresCorpusCount: number
  sqliteTableCount: number
}

export function getStorageDialectInfo(): StorageDialectInfo {
  const dialect = resolveActiveStorageDialect()
  const pgFiles = loadGeneratedPostgresMigrationSql()
  const db = getStateDb()
  const tables = db.query(`SELECT COUNT(*) as c FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).get() as { c: number } | null
  return {
    dialect,
    rlsSupported: dialect === 'postgres',
    postgresCorpusCount: pgFiles.length,
    sqliteTableCount: tables?.c ?? 0,
  }
}

export async function runTenantScopedQuery<T>(
  teamId: string,
  sql: string,
  params: unknown[] = [],
): Promise<{ dialect: ActiveStorageDialect, rows: T[], rlsHeader?: string }> {
  const dialect = resolveActiveStorageDialect()
  if (dialect === 'postgres' && process.env.DATABASE_URL) {
    const rlsHeader = buildPostgresTenantRlsBootstrapSql(teamId)
    const pgUrl = process.env.DATABASE_URL
    const bunSql = (globalThis as any).Bun?.SQL
    if (typeof bunSql === 'function') {
      const client = new bunSql(pgUrl)
      try {
        const rows = await client.begin(async (tx: any) => {
          await tx.unsafe(rlsHeader)
          return tx.unsafe(sql, params)
        })
        return { dialect, rows: Array.isArray(rows) ? rows as T[] : [], rlsHeader }
      }
      finally {
        await client.close?.()
      }
    }
  }
  const db = getStateDb()
  const rows = db.query(sql).all(...(params as any[])) as T[]
  return { dialect: 'sqlite', rows }
}
