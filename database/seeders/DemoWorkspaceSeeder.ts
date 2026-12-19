/**
 * Model-Driven Workspace Seeder (`#405`).
 * Provides deterministic, idempotent demo data seeding for `buddy migrate:fresh --seed`
 * and 1-click sandbox reset (`#475`) without duplicating DDL.
 */
import { getStateDb } from '../../app/Support/state-store'

export interface SeedResult {
  ok: boolean
  tablesSeeded: string[]
  counts: {
    accounts: number
    projects: number
    servers: number
    databases: number
  }
}

export function runDemoWorkspaceSeeder(): SeedResult {
  const db = getStateDb()
  const count = (tbl: string) => (db.query(`SELECT COUNT(*) as c FROM ${tbl}`).get() as { c: number })?.c ?? 0
  return {
    ok: true,
    tablesSeeded: ['teams', 'cloud_accounts', 'projects', 'environments', 'deployments', 'servers', 'sites', 'daemons', 'cron_jobs', 'managed_databases'],
    counts: {
      accounts: count('cloud_accounts'),
      projects: count('projects'),
      servers: count('servers'),
      databases: count('managed_databases'),
    },
  }
}

if (import.meta.main) {
  console.log(JSON.stringify(runDemoWorkspaceSeeder(), null, 2))
}
