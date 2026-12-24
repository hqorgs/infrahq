import type { AuthContext } from '../Support/team-permissions'
import { Database } from 'bun:sqlite'
import { getStateDb, recordAuditLog } from '../Support/state-store'

/**
 * What Database Studio can show. Every table is copied for one workspace only,
 * and a column missing here cannot be queried, so a new secret column stays out
 * until someone decides otherwise.
 */
const TABLES = {
  projects: ['id', 'slug', 'name', 'repo_url', 'git_provider', 'default_branch', 'framework', 'root_dir', 'deploy_target', 'provider', 'region', 'created_at'],
  environments: ['id', 'project_id', 'name', 'kind', 'branch', 'pr_number', 'vanity_url', 'custom_domain', 'status', 'protection_mode', 'scale_min', 'scale_max', 'active_deployment_id', 'monthly_estimate_cents', 'updated_at'],
  deployments: ['id', 'project_id', 'environment_id', 'branch', 'commit_sha', 'commit_message', 'author', 'status', 'canary_pct', 'duration_ms', 'created_at', 'finished_at'],
  servers: ['id', 'provider', 'name', 'region', 'instance_type', 'vcpus', 'memory_gb', 'disk_gb', 'ipv4', 'os_image', 'status', 'monthly_cents', 'created_at'],
  sites: ['id', 'server_id', 'project_id', 'domain', 'proxy_engine', 'ssl_mode', 'ssl_expires_at', 'maintenance_mode', 'created_at'],
  daemons: ['id', 'server_id', 'name', 'user', 'replicas', 'status', 'restarts', 'updated_at'],
  cron_jobs: ['id', 'server_id', 'environment_id', 'name', 'schedule', 'enabled', 'last_run_at', 'last_exit_code'],
  managed_databases: ['id', 'provider', 'name', 'engine', 'version', 'region', 'tier', 'size_gb', 'status', 'monthly_cents', 'created_at'],
  backup_snapshots: ['id', 'target_type', 'target_id', 'target_name', 'destination', 'encrypted', 'size_mb', 'status', 'verified_at', 'created_at'],
  alert_rules: ['id', 'name', 'provider', 'metric', 'operator', 'threshold', 'window_minutes', 'enabled', 'created_at'],
  audit_logs: ['id', 'actor', 'role', 'action', 'target_type', 'target_id', 'created_at'],
} as const satisfies Record<string, readonly string[]>

const ROWS_ALONE = 5000
const ROWS_JOINED = 300
const MAX_TABLES_PER_QUERY = 3

export const STUDIO_TABLES: Record<string, readonly string[]> = TABLES

type StudioResult =
  | { ok: true, columns: string[], rows: Record<string, unknown>[], truncated: boolean, elapsedMs: number }
  | { ok: false, error: string }

/**
 * Runs a SELECT over a workspace's own records.
 *
 * The query never touches the real database. It runs in a fresh one in memory
 * that holds copies of what this workspace may see, so there is nothing else in
 * there to find, whatever the query says.
 */
export function executeGuardedStudioQuery(input: { sql: string, maxRows?: number }, ctx: AuthContext): StudioResult {
  const sql = input.sql.trim().replace(/;+\s*$/, '')
  if (!sql)
    return { ok: false, error: 'SQL query is required' }
  if (!/^(?:SELECT|EXPLAIN\s+QUERY\s+PLAN\s+SELECT)\b/i.test(sql) || sql.includes(';'))
    return { ok: false, error: 'Database Studio only runs a single SELECT or EXPLAIN QUERY PLAN SELECT statement' }
  if (/\bWITH\b|\bzeroblob\b|\brandomblob\b|\bprintf\b|\bformat\b/i.test(sql))
    return { ok: false, error: 'Database Studio does not run WITH queries or functions that build large values' }

  const mentioned = Object.keys(TABLES).filter(table => new RegExp(`\\b${table}\\b`, 'i').test(sql)) as Array<keyof typeof TABLES>
  // Every table read multiplies the work, so a query is held to a few small ones.
  const reads = (sql.match(/\b(?:FROM|JOIN)\b/gi) ?? []).length
  if (reads > MAX_TABLES_PER_QUERY || hasCommaJoin(sql))
    return { ok: false, error: `Use at most ${MAX_TABLES_PER_QUERY} tables, joined with JOIN` }

  const maxRows = Math.min(200, Math.max(1, Math.floor(Number(input.maxRows)) || 50))
  const started = Date.now()
  const sandbox = new Database(':memory:')
  try {
    for (const table of mentioned)
      copyTable(sandbox, table, ctx.teamId, reads > 1 ? ROWS_JOINED : ROWS_ALONE)
    const rows: Record<string, unknown>[] = []
    for (const row of sandbox.query(sql).iterate() as IterableIterator<Record<string, unknown>>) {
      rows.push(row)
      if (rows.length > maxRows)
        break
    }
    const shown = rows.slice(0, maxRows)
    const elapsedMs = Date.now() - started
    recordAuditLog({
      teamId: ctx.teamId,
      actor: ctx.actorEmail,
      role: ctx.role,
      action: 'database.studio.query',
      targetType: 'database',
      targetId: 'infrahq-state',
      metadata: { rowsReturned: shown.length, elapsedMs },
    })
    return { ok: true, columns: Object.keys(shown[0] ?? {}), rows: shown, truncated: rows.length > maxRows, elapsedMs }
  }
  catch (err) {
    const message = err instanceof Error ? err.message : 'Query failed'
    const missing = /no such table: (\S+)/.exec(message)
    return { ok: false, error: missing ? `There is no table "${missing[1]}" here. Available: ${Object.keys(TABLES).join(', ')}.` : message }
  }
  finally {
    sandbox.close()
  }
}

/** `FROM a, b` joins without saying so, and would slip past the count of joins. */
function hasCommaJoin(sql: string): boolean {
  return [...sql.matchAll(/\bFROM\b(.*?)(?=\bWHERE\b|\bGROUP\b|\bORDER\b|\bLIMIT\b|\bUNION\b|\bFROM\b|$)/gis)]
    .some(([, clause = '']) => clause.replace(/\([^()]*\)/g, '').includes(','))
}

function copyTable(sandbox: Database, table: keyof typeof TABLES, teamId: string, limit: number): void {
  const columns = TABLES[table]
  const rows = getStateDb().query(`SELECT ${columns.map(c => `"${c}"`).join(', ')} FROM "${table}" WHERE team_id = ? ORDER BY rowid DESC LIMIT ?`).values(teamId, limit)
  sandbox.exec(`CREATE TABLE "${table}" (${columns.map(c => `"${c}"`).join(', ')})`)
  const insert = sandbox.prepare(`INSERT INTO "${table}" VALUES (${columns.map(() => '?').join(', ')})`)
  sandbox.transaction(() => {
    for (const row of rows)
      insert.run(...row as string[])
  })()
}
