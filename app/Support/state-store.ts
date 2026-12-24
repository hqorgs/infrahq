import { Database } from 'bun:sqlite'
import { applyGeneratedModelMigrations } from './model-schema-runner'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { computeAuditEntryHash, decryptString, encryptString, generateId, hashApiToken, rotateSecretEnvelope } from './crypto'

export type ProviderType = 'aws' | 'gcp' | 'hetzner' | 'cloudflare' | 'digitalocean' | 'vultr' | 'ssh'

export interface StoredAccountRecord {
  id: string
  teamId: string
  provider: ProviderType
  label: string
  region: string
  allowWriteActions: boolean
  encryptedCreds: string
  status: 'connected' | 'syncing' | 'error'
  lastError?: string
  lastSyncedAt?: string
  createdAt: string
}

export interface WebhookChannelRecord {
  id: string
  teamId: string
  channel: 'slack' | 'discord' | 'pagerduty' | 'webhook'
  label: string
  targetMasked: string
  urlEncrypted?: string
  signingSecretEncrypted?: string
  events: string[]
  lastTestedAt?: string
  lastStatus?: number
}

export interface WebhookDeliveryRecord {
  id: string
  teamId: string
  webhookId: string
  event: string
  statusCode: number
  ok: boolean
  latencyMs: number
  error?: string
  deliveredAt: string
}

export interface BudgetSettings {
  monthlyBudgetUsd: number
  budgetAlertPct: number
  hardCapEnabled: boolean
  autoHibernateOnCap: boolean
  currency: 'USD' | 'EUR' | 'GBP'
}

export interface ProviderCreditConfig {
  mode: 'pool' | 'monthly'
  balanceUsd: number
  monthlyAllowanceUsd: number
  label: string
  asOfDate?: string
}

export interface CloudCreditSettings {
  aws: ProviderCreditConfig
  gcp: ProviderCreditConfig
  hetzner: ProviderCreditConfig
}

export interface ProjectRecord {
  id: string
  teamId: string
  slug: string
  name: string
  repoUrl: string
  gitProvider: 'github' | 'gitlab' | 'bitbucket' | 'cli'
  defaultBranch: string
  framework: 'stacks' | 'laravel' | 'wordpress' | 'rails' | 'nextjs' | 'nuxt' | 'astro' | 'bun' | 'docker' | 'static'
  rootDir: string
  installCommand: string
  buildCommand: string
  outputDir: string
  deployTarget: 'vps' | 'serverless' | 'edge' | 'container'
  provider: ProviderType
  region: string
  deployHookToken: string
  hqAddons: string[]
  createdAt: string
}

export interface EnvironmentRecord {
  id: string
  teamId: string
  projectId: string
  name: string
  kind: 'production' | 'staging' | 'preview'
  branch: string
  prNumber?: number
  vanityUrl: string
  customDomain?: string
  status: 'active' | 'hibernating' | 'maintenance' | 'stopped'
  maintenanceBypassSecret?: string
  protectionMode: 'none' | 'password' | 'team-sso' | 'ip-allowlist'
  scaleMin: number
  scaleMax: number
  hibernationIdleMinutes: number
  dbBranchName?: string
  activeDeploymentId?: string
  monthlyEstimateCents: number
  updatedAt: string
}

export interface DeploymentPhase {
  name: string
  status: 'pending' | 'running' | 'done' | 'failed'
  durationMs: number
}

export interface DeploymentRecord {
  id: string
  teamId: string
  projectId: string
  environmentId: string
  branch: string
  commitSha: string
  commitMessage: string
  author: string
  status: 'queued' | 'building' | 'migrating' | 'healthcheck' | 'live' | 'failed' | 'rolled_back' | 'cancelled'
  immutableUrl: string
  previewUrl?: string
  canaryPct: number
  durationMs: number
  buildLogs: string[]
  phases: DeploymentPhase[]
  rollbackOf?: string
  createdAt: string
  finishedAt?: string
}

export interface ServerRecord {
  id: string
  teamId: string
  accountId?: string
  provider: ProviderType
  name: string
  region: string
  instanceType: string
  vcpus: number
  memoryGb: number
  diskGb: number
  ipv4: string
  sshUser: string
  osImage: string
  runtimeStack: string[]
  proxyEngine: 'rpx' | 'caddy' | 'nginx'
  hardened: boolean
  firewallPorts: number[]
  autoSleepCron?: string
  status: 'provisioning' | 'running' | 'stopped' | 'degraded'
  monthlyCents: number
  lastProbeAt?: string
  createdAt: string
}

export interface SiteRecord {
  id: string
  teamId: string
  serverId: string
  projectId?: string
  domain: string
  rootPath: string
  loopbackPort: number
  proxyEngine: 'rpx' | 'caddy' | 'nginx'
  sslMode: 'letsencrypt' | 'ondemand-tls' | 'custom' | 'none'
  sslExpiresAt?: string
  currentReleaseSha?: string
  maintenanceMode: boolean
  createdAt: string
}

export interface DaemonRecord {
  id: string
  teamId: string
  serverId: string
  name: string
  command: string
  user: string
  replicas: number
  memoryHighMb: number
  memoryMaxMb: number
  status: 'running' | 'stopped' | 'restarting' | 'failed'
  restarts: number
  updatedAt: string
}

export interface CronJobRecord {
  id: string
  teamId: string
  serverId?: string
  environmentId?: string
  name: string
  schedule: string
  command: string
  heartbeatToken: string
  statushqPingUrl?: string
  enabled: boolean
  lastRunAt?: string
  lastExitCode?: number
}

export interface ManagedDatabaseRecord {
  id: string
  teamId: string
  provider: ProviderType
  name: string
  engine: 'postgres' | 'mysql' | 'sqlite-litestream' | 'valkey' | 'redis'
  version: string
  region: string
  tier: string
  sizeGb: number
  status: 'running' | 'provisioning' | 'stopped' | 'branching'
  parentDbId?: string
  branchName?: string
  backupSchedule: string
  lastBackupAt?: string
  monthlyCents: number
  createdAt: string
}

export interface BackupSnapshotRecord {
  id: string
  teamId: string
  targetType: 'database' | 'server'
  targetId: string
  targetName: string
  destination: 's3' | 'r2' | 'b2' | 'gcs' | 'local'
  encrypted: boolean
  sizeMb: number
  status: 'completed' | 'verified' | 'failed'
  verifiedAt?: string
  createdAt: string
}

export interface EnvSecretRecord {
  id: string
  teamId: string
  projectId: string
  scope: 'production' | 'staging' | 'preview' | 'shared'
  key: string
  valueEncrypted: string
  maskedValue: string
  version: number
  updatedBy: string
  updatedAt: string
}

export interface EdgeRuleRecord {
  id: string
  teamId: string
  projectId: string
  kind: 'redirect' | 'rewrite' | 'header' | 'waf'
  sourcePattern: string
  target: string
  statusCode?: number
  config: Record<string, unknown>
  enabled: boolean
  createdAt: string
}

export interface FormSubmissionRecord {
  id: string
  teamId: string
  projectId: string
  formName: string
  payload: Record<string, unknown>
  spamScore: number
  createdAt: string
}

export interface DeployFreezeRecord {
  id: string
  teamId: string
  projectId?: string
  reason: string
  startsAt: string
  endsAt: string
  allowOwnerOverride: boolean
  active: boolean
  createdBy: string
  createdAt: string
}

export interface AuditLogRecord {
  id: string
  teamId: string
  actor: string
  role: string
  action: string
  targetType: string
  targetId: string
  metadata: Record<string, unknown>
  createdAt: string
}

export type HqServiceSlug = 'bughq' | 'loghq' | 'statushq' | 'commshq' | 'analyticshq' | 'storagehq' | 'searchhq' | 'projectshq' | 'supporthq' | 'mapshq' | 'hqorgs' | 'guardian' | 'vpn' | 'reportshq' | 'reviewos'

export interface HqConnectionRecord {
  id: string
  teamId: string
  service: HqServiceSlug
  url: string
  projectSlug: string
  keyEncrypted?: string
  readKeyEncrypted?: string
  status: 'connected' | 'disconnected' | 'error'
  connectedAt: string
}

export interface CliConnectSessionRecord {
  code: string
  confirmCode: string
  appName: string
  status: 'pending' | 'approved' | 'expired'
  teamId?: string
  projectSlug?: string
  issuedKey?: string
  issuedReadKey?: string
  expiresAt: string
  createdAt: string
}

export interface ApiTokenRecord {
  id: string
  teamId: string
  label: string
  tokenHash: string
  role: string
  scopes: string[]
  allowedProjects?: string[]
  allowedCidrs?: string[]
  expiresAt?: string
  revokedAt?: string
  createdAt: string
}

export interface AlertRuleRecord {
  id: string
  teamId: string
  name: string
  provider: string
  metric: string
  operator: 'gt' | 'lt' | 'gte' | 'lte'
  threshold: number
  windowMinutes: number
  enabled: boolean
  createdAt: string
}

export interface MetricSampleRecord {
  id: string
  teamId: string
  resourceId: string
  metric: string
  value: number
  sampledAt: string
}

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

export function getStateDb(): Database {
  return getDb()
}

function getDb(): Database {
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
  db.exec('PRAGMA journal_mode = WAL;')
  // With a write-ahead log, NORMAL syncs at checkpoints rather than on every
  // commit. The file cannot be corrupted by a crash; only a power cut can
  // lose the last commits. INFRAHQ_SQLITE_SYNCHRONOUS=FULL restores a sync per write.
  db.exec(`PRAGMA synchronous = ${/^(?:OFF|NORMAL|FULL|EXTRA)$/i.test(process.env.INFRAHQ_SQLITE_SYNCHRONOUS ?? '') ? process.env.INFRAHQ_SQLITE_SYNCHRONOUS : 'NORMAL'};`)
  db.exec('PRAGMA busy_timeout = 5000;')
  applyGeneratedModelMigrations(db)

  ensureColumnMigrations(db)
  seedDefaultWorkspaceData(db)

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
  const db = getDb()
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
  const db = getDb()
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
  // Databases that created forge_records before these two indexes existed.
  safeAlter(`CREATE INDEX IF NOT EXISTS "forge_records_kind_idx" ON "forge_records" ("team_id", "kind")`)
  safeAlter(`CREATE INDEX IF NOT EXISTS "forge_records_server_idx" ON "forge_records" ("team_id", "kind", "server_id")`)
}

let txDepth = 0

/**
 * Re-entrant atomic SQLite IMMEDIATE transaction wrapper (#881, #974).
 * Prevents concurrent read-modify-write lost updates across compat layers and parallel API mutations.
 */
export function withStateTransaction<T>(fn: () => T): T {
  const db = getDb()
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

export function listAllTeamIds(): string[] {
  const db = getDb()
  const rows = db.query(`
    SELECT DISTINCT team_id FROM (
      SELECT id AS team_id FROM teams
      UNION SELECT team_id FROM cloud_accounts
      UNION SELECT team_id FROM projects
      UNION SELECT team_id FROM servers
    )
    WHERE team_id IS NOT NULL AND team_id != ''
  `).all() as Array<{ team_id: string }>
  const ids = rows.map(r => r.team_id)
  if (!ids.includes('team-default'))
    ids.unshift('team-default')
  return ids
}

function seedDefaultWorkspaceData(db: Database): void {
  const countAccounts = (db.query('SELECT COUNT(*) as c FROM cloud_accounts').get() as { c: number }).c
  if (countAccounts === 0) {
    const ins = db.prepare('INSERT INTO cloud_accounts (id, team_id, provider, label, region, allow_write_actions, encrypted_creds, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    ins.run('acc-aws-1', 'team-default', 'aws', 'stacks-prod', 'us-east-1', 1, 'v1.vault', 'connected', '2026-12-01T00:00:00Z')
    ins.run('acc-gcp-1', 'team-default', 'gcp', 'stacks-ai', 'us-central1', 0, 'v1.vault', 'connected', '2026-12-04T00:00:00Z')
    ins.run('acc-hetz-1', 'team-default', 'hetzner', 'stacks-eu', 'fsn1', 1, 'v1.vault', 'connected', '2026-12-08T00:00:00Z')
  }

  const countWh = (db.query('SELECT COUNT(*) as c FROM webhook_channels').get() as { c: number }).c
  if (countWh === 0) {
    db.prepare('INSERT INTO webhook_channels (id, team_id, channel, label, target_masked, events_json) VALUES (?, ?, ?, ?, ?, ?)')
      .run('wh-slack-ops', 'team-default', 'slack', '#ops-alerts', 'https://hooks.slack.com/services/T00***/B00***/***', JSON.stringify(['alert.critical', 'budget.80pct', 'deploy.failed']))
  }

  const countProjects = (db.query('SELECT COUNT(*) as c FROM projects').get() as { c: number }).c
  if (countProjects === 0) {
    db.prepare(`
      INSERT INTO projects (id, team_id, slug, name, repo_url, git_provider, default_branch, framework, root_dir, install_command, build_command, output_dir, deploy_target, provider, region, deploy_hook_token, hq_addons_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'proj-infrahq-web',
      'team-default',
      'infrahq-web',
      'InfraHQ Platform',
      'https://github.com/hqorgs/infrahq',
      'github',
      'main',
      'stacks',
      '.',
      'bun install --frozen-lockfile',
      'bun run build',
      'dist',
      'vps',
      'hetzner',
      'fsn1',
      'hook_infrahq_main_demo',
      JSON.stringify(['bughq', 'loghq', 'statushq', 'analyticshq', 'commshq', 'storagehq']),
      '2026-12-01T00:00:00Z',
    )
    db.prepare(`
      INSERT INTO projects (id, team_id, slug, name, repo_url, git_provider, default_branch, framework, root_dir, install_command, build_command, output_dir, deploy_target, provider, region, deploy_hook_token, hq_addons_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'proj-stacks-api',
      'team-default',
      'stacks-api',
      'Stacks Serverless API',
      'https://github.com/hqorgs/stacks-api',
      'github',
      'main',
      'stacks',
      '.',
      'bun install --frozen-lockfile',
      'bun run build',
      'dist',
      'serverless',
      'aws',
      'us-east-1',
      'hook_stacks_api_demo',
      JSON.stringify(['bughq', 'loghq', 'statushq']),
      '2026-12-05T00:00:00Z',
    )

    db.prepare(`
      INSERT INTO environments (id, team_id, project_id, name, kind, branch, pr_number, vanity_url, custom_domain, status, protection_mode, scale_min, scale_max, hibernation_idle_minutes, active_deployment_id, monthly_estimate_cents, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('env-prod-web', 'team-default', 'proj-infrahq-web', 'production', 'production', 'main', null, 'https://infrahq-web.infrahq.app', 'infrahq.org', 'active', 'none', 1, 4, 0, 'dep-9f82a1', 3150, '2026-12-18T10:00:00Z')
    db.prepare(`
      INSERT INTO environments (id, team_id, project_id, name, kind, branch, pr_number, vanity_url, custom_domain, status, protection_mode, scale_min, scale_max, hibernation_idle_minutes, db_branch_name, active_deployment_id, monthly_estimate_cents, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('env-pr-42', 'team-default', 'proj-infrahq-web', 'pr-42', 'preview', 'feat/canary-rollout', 42, 'https://pr-42-infrahq-web.infrahq.app', null, 'active', 'team-sso', 0, 1, 15, 'pg_branch_pr_42', 'dep-7c41e9', 400, '2026-12-18T11:20:00Z')
    db.prepare(`
      INSERT INTO environments (id, team_id, project_id, name, kind, branch, pr_number, vanity_url, custom_domain, status, protection_mode, scale_min, scale_max, hibernation_idle_minutes, active_deployment_id, monthly_estimate_cents, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('env-prod-api', 'team-default', 'proj-stacks-api', 'production', 'production', 'main', null, 'https://stacks-api.infrahq.app', 'api.infrahq.org', 'active', 'none', 0, 20, 5, 'dep-5a20b4', 5400, '2026-12-18T09:15:00Z')

    db.prepare(`
      INSERT INTO deployments (id, team_id, project_id, environment_id, branch, commit_sha, commit_message, author, status, immutable_url, preview_url, canary_pct, duration_ms, build_logs_json, phases_json, created_at, finished_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'dep-9f82a1',
      'team-default',
      'proj-infrahq-web',
      'env-prod-web',
      'main',
      'a8f29c1',
      'feat: ship zero-downtime rpx proxy and automated SSL renewal',
      'chris@stacksjs.com',
      'live',
      'https://dep-9f82a1.infrahq-web.infrahq.app',
      'https://infrahq.org',
      100,
      24800,
      JSON.stringify([
        '[00:00.1] Cloning github.com/hqorgs/infrahq@a8f29c1',
        '[00:04.2] Restored Bun package cache (98% hit rate)',
        '[00:11.6] Built STX views & TypeScript bundle in 7.4s',
        '[00:16.1] Security posture gate: 0 critical regressions',
        '[00:19.8] Applied pending migrations cleanly (0 locks)',
        '[00:22.4] Healthcheck /api/health returned 200 OK (14ms)',
        '[00:24.8] Flipped atomic /current symlink and reloaded rpx (0 dropped requests)',
      ]),
      JSON.stringify([
        { name: 'Clone', status: 'done', durationMs: 4100 },
        { name: 'Install', status: 'done', durationMs: 3200 },
        { name: 'Build', status: 'done', durationMs: 7400 },
        { name: 'Posture Gate', status: 'done', durationMs: 1400 },
        { name: 'Migrate', status: 'done', durationMs: 3700 },
        { name: 'Healthcheck & Flip', status: 'done', durationMs: 5000 },
      ]),
      '2026-12-18T09:59:35Z',
      '2026-12-18T10:00:00Z',
    )

    db.prepare(`
      INSERT INTO deployments (id, team_id, project_id, environment_id, branch, commit_sha, commit_message, author, status, immutable_url, preview_url, canary_pct, duration_ms, build_logs_json, phases_json, created_at, finished_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'dep-7c41e9',
      'team-default',
      'proj-infrahq-web',
      'env-pr-42',
      'feat/canary-rollout',
      'd31e80b',
      'feat: add 5% canary rollout with BugHQ auto-rollback trigger',
      'chris@stacksjs.com',
      'live',
      'https://dep-7c41e9.infrahq-web.infrahq.app',
      'https://pr-42-infrahq-web.infrahq.app',
      100,
      19400,
      JSON.stringify([
        '[00:00.2] Provisioned ephemeral preview env pr-42 + Postgres branch pg_branch_pr_42',
        '[00:09.1] Built preview bundle with cached Bun modules',
        '[00:15.3] Posted GitHub PR #42 comment with preview URL and cost estimate ($0.13/day)',
        '[00:19.4] Preview live behind Team SSO deployment protection',
      ]),
      JSON.stringify([
        { name: 'Clone & DB Branch', status: 'done', durationMs: 4200 },
        { name: 'Build', status: 'done', durationMs: 8900 },
        { name: 'Deploy Preview', status: 'done', durationMs: 6300 },
      ]),
      '2026-12-18T11:19:40Z',
      '2026-12-18T11:20:00Z',
    )

    db.prepare(`
      INSERT INTO deployments (id, team_id, project_id, environment_id, branch, commit_sha, commit_message, author, status, immutable_url, preview_url, canary_pct, duration_ms, build_logs_json, phases_json, created_at, finished_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'dep-5a20b4',
      'team-default',
      'proj-stacks-api',
      'env-prod-api',
      'main',
      'f04c72a',
      'perf: enable Lambda warm concurrency and R2 asset sync',
      'chris@stacksjs.com',
      'live',
      'https://dep-5a20b4.stacks-api.infrahq.app',
      'https://api.infrahq.org',
      100,
      31200,
      JSON.stringify([
        '[00:00.1] Packaging Vapor-mode Lambda HTTP + Queue + CLI functions via ts-cloud',
        '[00:14.8] Synced static assets to S3 + invalidated CloudFront distribution',
        '[00:26.0] Executed remote CLI hook: buddy migrate',
        '[00:31.2] Activated Lambda alias live -> version 42',
      ]),
      JSON.stringify([
        { name: 'Package Lambda', status: 'done', durationMs: 14800 },
        { name: 'CloudFormation Diff & Apply', status: 'done', durationMs: 11200 },
        { name: 'Remote Migrate & Activate', status: 'done', durationMs: 5200 },
      ]),
      '2026-12-18T09:14:28Z',
      '2026-12-18T09:15:00Z',
    )
  }

  const countServers = (db.query('SELECT COUNT(*) as c FROM servers').get() as { c: number }).c
  if (countServers === 0) {
    db.prepare(`
      INSERT INTO servers (id, team_id, account_id, provider, name, region, instance_type, vcpus, memory_gb, disk_gb, ipv4, ssh_user, os_image, runtime_stack_json, proxy_engine, hardened, firewall_ports_json, auto_sleep_cron, status, monthly_cents, last_probe_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('srv-hetz-fsn1', 'team-default', 'acc-hetz-1', 'hetzner', 'eu-edge-fsn1-a', 'fsn1', 'cax41', 16, 32, 320, '49.13.84.210', 'infrahq', 'ubuntu-24.04', JSON.stringify(['bun-1.4', 'rpx', 'postgres-17', 'valkey-8', 'fail2ban']), 'rpx', 1, JSON.stringify([22, 80, 443]), null, 'running', 3150, '2026-12-18T11:50:00Z', '2026-12-08T00:00:00Z')
    db.prepare(`
      INSERT INTO servers (id, team_id, account_id, provider, name, region, instance_type, vcpus, memory_gb, disk_gb, ipv4, ssh_user, os_image, runtime_stack_json, proxy_engine, hardened, firewall_ports_json, auto_sleep_cron, status, monthly_cents, last_probe_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('srv-aws-hq', 'team-default', 'acc-aws-1', 'aws', 'hq-production-app', 'us-east-1', 'r8g.xlarge', 4, 32, 160, '184.197.11.148', 'ubuntu', 'ubuntu-24.04', JSON.stringify(['bun-1.4', 'rpx', 'postgres-17', 'fail2ban']), 'rpx', 1, JSON.stringify([22, 80, 443]), null, 'running', 18400, '2026-12-18T11:50:00Z', '2026-12-01T00:00:00Z')

    db.prepare(`
      INSERT INTO sites (id, team_id, server_id, project_id, domain, root_path, loopback_port, proxy_engine, ssl_mode, ssl_expires_at, current_release_sha, maintenance_mode, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('site-infrahq', 'team-default', 'srv-aws-hq', 'proj-infrahq-web', 'infrahq.org', '/srv/infrahq/current', 3570, 'rpx', 'ondemand-tls', '2027-03-15T00:00:00Z', 'a8f29c1', 0, '2026-12-01T00:00:00Z')

    db.prepare(`
      INSERT INTO daemons (id, team_id, server_id, name, command, user, replicas, memory_high_mb, memory_max_mb, status, restarts, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('dmn-queue-1', 'team-default', 'srv-aws-hq', 'infrahq-queue-worker', 'bun --smol node_modules/@stacksjs/buddy/dist/cli.js queue:work', 'infrahq', 2, 192, 384, 'running', 0, '2026-12-18T10:00:00Z')

    db.prepare(`
      INSERT INTO cron_jobs (id, team_id, server_id, environment_id, name, schedule, command, heartbeat_token, statushq_ping_url, enabled, last_run_at, last_exit_code)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('cron-fleet-poll', 'team-default', 'srv-aws-hq', 'env-prod-web', 'Poll Multi-Cloud Fleet & Spend', '*/5 * * * *', './buddy infrahq:sync', 'hb_fleet_poll_demo', 'https://statushq.org/api/ping/hb_fleet_poll_demo', 1, '2026-12-18T11:55:00Z', 0)

    db.prepare(`
      INSERT INTO managed_databases (id, team_id, provider, name, engine, version, region, tier, size_gb, status, backup_schedule, last_backup_at, monthly_cents, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('db-pg-primary', 'team-default', 'aws', 'stacks-pg-primary', 'postgres', '17.2', 'us-east-1', 'db.r8g.large', 250, 'running', '0 3 * * *', '2026-12-18T03:00:00Z', 16200, '2026-12-01T00:00:00Z')

    db.prepare(`
      INSERT INTO backup_snapshots (id, team_id, target_type, target_id, target_name, destination, encrypted, size_mb, status, verified_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('snap-pg-001', 'team-default', 'database', 'db-pg-primary', 'stacks-pg-primary', 'r2', 1, 1480, 'verified', '2026-12-18T03:12:00Z', '2026-12-18T03:00:00Z')
  }

  const countHq = (db.query('SELECT COUNT(*) as c FROM hq_connections').get() as { c: number }).c
  if (countHq === 0) {
    const insHq = db.prepare('INSERT INTO hq_connections (id, team_id, service, url, project_slug, status, connected_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    insHq.run('hq-bughq', 'team-default', 'bughq', 'https://bughq.org', 'infrahq', 'connected', '2026-12-10T00:00:00Z')
    insHq.run('hq-loghq', 'team-default', 'loghq', 'https://loghq.org', 'infrahq', 'connected', '2026-12-10T00:00:00Z')
    insHq.run('hq-statushq', 'team-default', 'statushq', 'https://statushq.org', 'infrahq', 'connected', '2026-12-10T00:00:00Z')
    insHq.run('hq-storagehq', 'team-default', 'storagehq', 'https://storagehq.org', 'infrahq', 'connected', '2026-12-10T00:00:00Z')
  }

  const countTeams = (db.query('SELECT COUNT(*) as c FROM teams').get() as { c: number }).c
  if (countTeams === 0) {
    db.prepare('INSERT INTO teams (id, slug, name, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('team-default', 'stacks-hq', 'Stacks HQ', 'local-user', '2026-12-01T00:00:00Z')
    db.prepare('INSERT INTO team_members (id, team_id, user_id, email, role, joined_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('tm-owner-1', 'team-default', 'local-user', 'chris@infrahq.org', 'owner', '2026-12-01T00:00:00Z')
  }

  const countSubs = (db.query('SELECT COUNT(*) as c FROM team_subscriptions').get() as { c: number }).c
  if (countSubs === 0) {
    db.prepare('INSERT INTO team_subscriptions (team_id, plan, status, currency, seats_limit, build_minutes_used, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('team-default', 'team', 'active', 'USD', 15, 142, '2026-12-18T00:00:00Z')
  }

  const countRules = (db.query('SELECT COUNT(*) as c FROM alert_rules').get() as { c: number }).c
  if (countRules === 0) {
    db.prepare('INSERT INTO alert_rules (id, team_id, name, provider, metric, operator, threshold, window_minutes, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('rule-cpu-85', 'team-default', 'Sustained High CPU (> 85%)', 'all', 'cpu_pct', 'gt', 85, 5, 1, '2026-12-01T00:00:00Z')
    db.prepare('INSERT INTO alert_rules (id, team_id, name, provider, metric, operator, threshold, window_minutes, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('rule-mem-90', 'team-default', 'High Memory Pressure (> 90%)', 'all', 'mem_pct', 'gt', 90, 5, 1, '2026-12-01T00:00:00Z')
  }
}

// --- Cloud Accounts ---

export function listStoredAccounts(teamId = 'team-default'): StoredAccountRecord[] {
  const rows = getDb().query('SELECT * FROM cloud_accounts WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    provider: r.provider,
    label: r.label,
    region: r.region,
    allowWriteActions: Boolean(r.allow_write_actions),
    encryptedCreds: r.encrypted_creds,
    status: r.status,
    lastError: r.last_error || undefined,
    lastSyncedAt: r.last_synced_at || undefined,
    createdAt: r.created_at,
  }))
}

export function getStoredAccount(id: string, teamId = 'team-default'): StoredAccountRecord | null {
  const r = getDb().query('SELECT * FROM cloud_accounts WHERE id = ? AND team_id = ?').get(id, teamId) as any
  if (!r)
    return null
  return {
    id: r.id,
    teamId: r.team_id,
    provider: r.provider,
    label: r.label,
    region: r.region,
    allowWriteActions: Boolean(r.allow_write_actions),
    encryptedCreds: r.encrypted_creds,
    status: r.status,
    lastError: r.last_error || undefined,
    lastSyncedAt: r.last_synced_at || undefined,
    createdAt: r.created_at,
  }
}

export function insertStoredAccount(account: Omit<StoredAccountRecord, 'teamId'> & { teamId?: string }): void {
  const teamId = account.teamId || 'team-default'
  getDb().prepare('INSERT INTO cloud_accounts (id, team_id, provider, label, region, allow_write_actions, encrypted_creds, status, last_error, last_synced_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(account.id, teamId, account.provider, account.label, account.region, account.allowWriteActions ? 1 : 0, account.encryptedCreds, account.status, account.lastError || null, account.lastSyncedAt || null, account.createdAt)
}

export function updateAccountSyncState(id: string, status: 'connected' | 'syncing' | 'error', lastError?: string, teamId = 'team-default'): void {
  getDb().prepare('UPDATE cloud_accounts SET status = ?, last_error = ?, last_synced_at = ? WHERE id = ? AND team_id = ?')
    .run(status, lastError || null, new Date().toISOString(), id, teamId)
}

export function deleteStoredAccount(id: string, teamId = 'team-default'): boolean {
  const res = getDb().prepare('DELETE FROM cloud_accounts WHERE id = ? AND team_id = ?').run(id, teamId)
  return res.changes > 0
}

// --- Webhooks & Delivery Logs ---

export function listWebhooks(teamId = 'team-default'): WebhookChannelRecord[] {
  const rows = getDb().query('SELECT * FROM webhook_channels WHERE team_id = ? ORDER BY id DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    channel: r.channel,
    label: r.label,
    targetMasked: r.target_masked,
    urlEncrypted: r.url_encrypted || undefined,
    signingSecretEncrypted: r.signing_secret_encrypted || undefined,
    events: JSON.parse(r.events_json || '[]'),
    lastTestedAt: r.last_tested_at || undefined,
    lastStatus: r.last_status ?? undefined,
  }))
}

export function getWebhook(id: string, teamId = 'team-default'): WebhookChannelRecord | null {
  const r = getDb().query('SELECT * FROM webhook_channels WHERE id = ? AND team_id = ?').get(id, teamId) as any
  if (!r)
    return null
  return {
    id: r.id,
    teamId: r.team_id,
    channel: r.channel,
    label: r.label,
    targetMasked: r.target_masked,
    urlEncrypted: r.url_encrypted || undefined,
    signingSecretEncrypted: r.signing_secret_encrypted || undefined,
    events: JSON.parse(r.events_json || '[]'),
    lastTestedAt: r.last_tested_at || undefined,
    lastStatus: r.last_status ?? undefined,
  }
}

export function insertWebhook(wh: Omit<WebhookChannelRecord, 'teamId'> & { teamId?: string }): void {
  const teamId = wh.teamId || 'team-default'
  getDb().prepare('INSERT INTO webhook_channels (id, team_id, channel, label, target_masked, url_encrypted, signing_secret_encrypted, events_json, last_tested_at, last_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(wh.id, teamId, wh.channel, wh.label, wh.targetMasked, wh.urlEncrypted || null, wh.signingSecretEncrypted || null, JSON.stringify(wh.events), wh.lastTestedAt || null, wh.lastStatus ?? null)
}

export function markWebhookTested(id: string, iso: string, statusCode = 200, teamId = 'team-default'): boolean {
  const res = getDb().prepare('UPDATE webhook_channels SET last_tested_at = ?, last_status = ? WHERE id = ? AND team_id = ?').run(iso, statusCode, id, teamId)
  return res.changes > 0
}

export function recordWebhookDelivery(delivery: WebhookDeliveryRecord): void {
  getDb().prepare('INSERT INTO webhook_deliveries (id, team_id, webhook_id, event, status_code, ok, latency_ms, error, delivered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(delivery.id, delivery.teamId, delivery.webhookId, delivery.event, delivery.statusCode, delivery.ok ? 1 : 0, delivery.latencyMs, delivery.error || null, delivery.deliveredAt)
}

export function listWebhookDeliveries(teamId = 'team-default', limit = 25): WebhookDeliveryRecord[] {
  const rows = getDb().query('SELECT * FROM webhook_deliveries WHERE team_id = ? ORDER BY delivered_at DESC LIMIT ?').all(teamId, limit) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    webhookId: r.webhook_id,
    event: r.event,
    statusCode: r.status_code,
    ok: Boolean(r.ok),
    latencyMs: r.latency_ms,
    error: r.error || undefined,
    deliveredAt: r.delivered_at,
  }))
}

// --- Overrides & Budgets ---

export function getOverrideMap(namespace: string, teamId = 'team-default'): Map<string, string> {
  const rows = getDb().query('SELECT item_key, value FROM kv_overrides WHERE team_id = ? AND namespace = ?').all(teamId, namespace) as Array<{ item_key: string, value: string }>
  return new Map(rows.map(r => [r.item_key, r.value]))
}

export function setOverride(namespace: string, key: string, value: string, teamId = 'team-default'): void {
  getDb().prepare(`
    INSERT INTO kv_overrides (team_id, namespace, item_key, value, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(team_id, namespace, item_key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(teamId, namespace, key, value, new Date().toISOString())
}

export function getOverrideValue(namespace: string, key: string, teamId = 'team-default'): string | null {
  const row = getDb().query('SELECT value FROM kv_overrides WHERE team_id = ? AND namespace = ? AND item_key = ?').get(teamId, namespace, key) as { value: string } | null
  return row ? row.value : null
}

export function deleteOverride(namespace: string, key: string, teamId = 'team-default'): boolean {
  const res = getDb().prepare('DELETE FROM kv_overrides WHERE team_id = ? AND namespace = ? AND item_key = ?').run(teamId, namespace, key)
  return res.changes > 0
}

export function getBudgetSettings(teamId = 'team-default'): BudgetSettings {
  const map = getOverrideMap('budget', teamId)
  const currencyRaw = map.get('currency') || 'USD'
  const currency: BudgetSettings['currency'] = currencyRaw === 'EUR' || currencyRaw === 'GBP' ? currencyRaw : 'USD'
  return {
    monthlyBudgetUsd: Number(map.get('monthlyBudgetUsd') || 1000),
    budgetAlertPct: Number(map.get('budgetAlertPct') || 80),
    hardCapEnabled: map.get('hardCapEnabled') === 'true',
    autoHibernateOnCap: map.get('autoHibernateOnCap') === 'true',
    currency,
  }
}

export function saveBudgetSettings(settings: Partial<BudgetSettings> & { monthlyBudgetUsd: number, budgetAlertPct: number }, teamId = 'team-default'): BudgetSettings {
  const cur = getBudgetSettings(teamId)
  const next: BudgetSettings = {
    monthlyBudgetUsd: Math.max(50, Math.min(500_000, Number(settings.monthlyBudgetUsd ?? cur.monthlyBudgetUsd))),
    budgetAlertPct: Math.max(25, Math.min(100, Number(settings.budgetAlertPct ?? cur.budgetAlertPct))),
    hardCapEnabled: settings.hardCapEnabled ?? cur.hardCapEnabled,
    autoHibernateOnCap: settings.autoHibernateOnCap ?? cur.autoHibernateOnCap,
    currency: settings.currency ?? cur.currency,
  }
  setOverride('budget', 'monthlyBudgetUsd', String(next.monthlyBudgetUsd), teamId)
  setOverride('budget', 'budgetAlertPct', String(next.budgetAlertPct), teamId)
  setOverride('budget', 'hardCapEnabled', String(next.hardCapEnabled), teamId)
  setOverride('budget', 'autoHibernateOnCap', String(next.autoHibernateOnCap), teamId)
  setOverride('budget', 'currency', next.currency, teamId)
  return next
}

function isTestRuntime(): boolean {
  return process.env.APP_ENV === 'test' || process.env.NODE_ENV === 'test' || Boolean(process.env.CI)
}

export function getCloudCredits(teamId = 'team-default'): CloudCreditSettings {
  const map = getOverrideMap('cloud_credits', teamId)
  const testMode = isTestRuntime()
  const envAws = process.env.INFRAHQ_AWS_CREDITS_USD !== undefined
    ? Number(process.env.INFRAHQ_AWS_CREDITS_USD)
    : (testMode ? 0 : 1000)
  const envGcp = process.env.INFRAHQ_GCP_MONTHLY_CREDITS_USD !== undefined
    ? Number(process.env.INFRAHQ_GCP_MONTHLY_CREDITS_USD)
    : (testMode ? 0 : 100)
  const envHetzner = process.env.INFRAHQ_HETZNER_CREDITS_USD !== undefined
    ? Number(process.env.INFRAHQ_HETZNER_CREDITS_USD)
    : 0

  const awsBalance = map.has('aws.balanceUsd') ? Number(map.get('aws.balanceUsd')) : envAws
  const awsMode = map.get('aws.mode') === 'monthly' ? 'monthly' : 'pool'
  const awsMonthly = map.has('aws.monthlyAllowanceUsd') ? Number(map.get('aws.monthlyAllowanceUsd')) : 0
  const awsLabel = map.get('aws.label') || 'AWS Promotional Credits'
  const awsAsOf = map.get('aws.asOfDate') || process.env.INFRAHQ_AWS_CREDITS_AS_OF || undefined

  const gcpMode = map.get('gcp.mode') === 'pool' ? 'pool' : 'monthly'
  const gcpBalance = map.has('gcp.balanceUsd') ? Number(map.get('gcp.balanceUsd')) : 0
  const gcpMonthly = map.has('gcp.monthlyAllowanceUsd') ? Number(map.get('gcp.monthlyAllowanceUsd')) : envGcp
  const gcpLabel = map.get('gcp.label') || 'Google Cloud Monthly Credits'
  const gcpAsOf = map.get('gcp.asOfDate') || undefined

  const hzMode = map.get('hetzner.mode') === 'monthly' ? 'monthly' : 'pool'
  const hzBalance = map.has('hetzner.balanceUsd') ? Number(map.get('hetzner.balanceUsd')) : envHetzner
  const hzMonthly = map.has('hetzner.monthlyAllowanceUsd') ? Number(map.get('hetzner.monthlyAllowanceUsd')) : 0
  const hzLabel = map.get('hetzner.label') || 'Hetzner Credits'
  const hzAsOf = map.get('hetzner.asOfDate') || undefined

  return {
    aws: {
      mode: awsMode,
      balanceUsd: Math.max(0, Number.isFinite(awsBalance) ? awsBalance : 0),
      monthlyAllowanceUsd: Math.max(0, Number.isFinite(awsMonthly) ? awsMonthly : 0),
      label: awsLabel,
      asOfDate: awsAsOf,
    },
    gcp: {
      mode: gcpMode,
      balanceUsd: Math.max(0, Number.isFinite(gcpBalance) ? gcpBalance : 0),
      monthlyAllowanceUsd: Math.max(0, Number.isFinite(gcpMonthly) ? gcpMonthly : 0),
      label: gcpLabel,
      asOfDate: gcpAsOf,
    },
    hetzner: {
      mode: hzMode,
      balanceUsd: Math.max(0, Number.isFinite(hzBalance) ? hzBalance : 0),
      monthlyAllowanceUsd: Math.max(0, Number.isFinite(hzMonthly) ? hzMonthly : 0),
      label: hzLabel,
      asOfDate: hzAsOf,
    },
  }
}

export function saveCloudCredits(
  input: Partial<{
    aws: Partial<ProviderCreditConfig>
    gcp: Partial<ProviderCreditConfig>
    hetzner: Partial<ProviderCreditConfig>
  }>,
  teamId = 'team-default',
): CloudCreditSettings {
  const cur = getCloudCredits(teamId)
  const clampUsd = (v: unknown, fallback: number) => {
    const n = Number(v)
    return Number.isFinite(n) ? Math.max(0, Math.min(10_000_000, Number(n.toFixed(2)))) : fallback
  }
  const cleanDate = (v: unknown, fallback?: string): string | undefined => {
    if (v === '')
      return undefined
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()))
      return v.trim()
    return fallback
  }
  const next: CloudCreditSettings = {
    aws: {
      mode: input.aws?.mode === 'monthly' ? 'monthly' : (input.aws?.mode === 'pool' ? 'pool' : cur.aws.mode),
      balanceUsd: input.aws?.balanceUsd !== undefined ? clampUsd(input.aws.balanceUsd, cur.aws.balanceUsd) : cur.aws.balanceUsd,
      monthlyAllowanceUsd: input.aws?.monthlyAllowanceUsd !== undefined ? clampUsd(input.aws.monthlyAllowanceUsd, cur.aws.monthlyAllowanceUsd) : cur.aws.monthlyAllowanceUsd,
      label: input.aws?.label ? String(input.aws.label).trim().slice(0, 80) : cur.aws.label,
      asOfDate: input.aws?.asOfDate !== undefined ? cleanDate(input.aws.asOfDate, cur.aws.asOfDate) : cur.aws.asOfDate,
    },
    gcp: {
      mode: input.gcp?.mode === 'pool' ? 'pool' : (input.gcp?.mode === 'monthly' ? 'monthly' : cur.gcp.mode),
      balanceUsd: input.gcp?.balanceUsd !== undefined ? clampUsd(input.gcp.balanceUsd, cur.gcp.balanceUsd) : cur.gcp.balanceUsd,
      monthlyAllowanceUsd: input.gcp?.monthlyAllowanceUsd !== undefined ? clampUsd(input.gcp.monthlyAllowanceUsd, cur.gcp.monthlyAllowanceUsd) : cur.gcp.monthlyAllowanceUsd,
      label: input.gcp?.label ? String(input.gcp.label).trim().slice(0, 80) : cur.gcp.label,
      asOfDate: input.gcp?.asOfDate !== undefined ? cleanDate(input.gcp.asOfDate, cur.gcp.asOfDate) : cur.gcp.asOfDate,
    },
    hetzner: {
      mode: input.hetzner?.mode === 'monthly' ? 'monthly' : (input.hetzner?.mode === 'pool' ? 'pool' : cur.hetzner.mode),
      balanceUsd: input.hetzner?.balanceUsd !== undefined ? clampUsd(input.hetzner.balanceUsd, cur.hetzner.balanceUsd) : cur.hetzner.balanceUsd,
      monthlyAllowanceUsd: input.hetzner?.monthlyAllowanceUsd !== undefined ? clampUsd(input.hetzner.monthlyAllowanceUsd, cur.hetzner.monthlyAllowanceUsd) : cur.hetzner.monthlyAllowanceUsd,
      label: input.hetzner?.label ? String(input.hetzner.label).trim().slice(0, 80) : cur.hetzner.label,
      asOfDate: input.hetzner?.asOfDate !== undefined ? cleanDate(input.hetzner.asOfDate, cur.hetzner.asOfDate) : cur.hetzner.asOfDate,
    },
  }
  for (const p of ['aws', 'gcp', 'hetzner'] as const) {
    setOverride('cloud_credits', `${p}.mode`, next[p].mode, teamId)
    setOverride('cloud_credits', `${p}.balanceUsd`, String(next[p].balanceUsd), teamId)
    setOverride('cloud_credits', `${p}.monthlyAllowanceUsd`, String(next[p].monthlyAllowanceUsd), teamId)
    setOverride('cloud_credits', `${p}.label`, next[p].label, teamId)
    setOverride('cloud_credits', `${p}.asOfDate`, next[p].asOfDate || '', teamId)
  }
  return next
}

export function getSavedLocalCloudSelection(teamId = 'team-default'): { awsProfiles: string[], gcpProjects: string[] } | null {
  const raw = getOverrideValue('local_clouds', 'selection', teamId)
  if (!raw)
    return null
  try {
    const parsed = JSON.parse(raw)
    return {
      awsProfiles: Array.isArray(parsed?.awsProfiles) ? parsed.awsProfiles.map(String).filter(Boolean) : [],
      gcpProjects: Array.isArray(parsed?.gcpProjects) ? parsed.gcpProjects.map(String).filter(Boolean) : [],
    }
  }
  catch {
    return null
  }
}

export function saveLocalCloudSelectionRecord(
  teamId: string,
  selection: { awsProfiles: string[], gcpProjects: string[] },
): void {
  setOverride('local_clouds', 'selection', JSON.stringify(selection), teamId)
}

// --- Projects, Environments & Deployments ---

export function listProjects(teamId = 'team-default'): ProjectRecord[] {
  const rows = getDb().query('SELECT * FROM projects WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    slug: r.slug,
    name: r.name,
    repoUrl: r.repo_url,
    gitProvider: r.git_provider,
    defaultBranch: r.default_branch,
    framework: r.framework,
    rootDir: r.root_dir,
    installCommand: r.install_command,
    buildCommand: r.build_command,
    outputDir: r.output_dir,
    deployTarget: r.deploy_target,
    provider: r.provider,
    region: r.region,
    deployHookToken: r.deploy_hook_token,
    hqAddons: JSON.parse(r.hq_addons_json || '[]'),
    createdAt: r.created_at,
  }))
}

export function getProject(idOrSlug: string, teamId = 'team-default'): ProjectRecord | null {
  const r = getDb().query('SELECT * FROM projects WHERE (id = ? OR slug = ?) AND team_id = ?').get(idOrSlug, idOrSlug, teamId) as any
  if (!r)
    return null
  return {
    id: r.id,
    teamId: r.team_id,
    slug: r.slug,
    name: r.name,
    repoUrl: r.repo_url,
    gitProvider: r.git_provider,
    defaultBranch: r.default_branch,
    framework: r.framework,
    rootDir: r.root_dir,
    installCommand: r.install_command,
    buildCommand: r.build_command,
    outputDir: r.output_dir,
    deployTarget: r.deploy_target,
    provider: r.provider,
    region: r.region,
    deployHookToken: r.deploy_hook_token,
    hqAddons: JSON.parse(r.hq_addons_json || '[]'),
    createdAt: r.created_at,
  }
}

export function findProjectByDeployHook(token: string): ProjectRecord | null {
  const tokenHash = hashApiToken(token)
  const r = getDb().query('SELECT * FROM projects WHERE deploy_hook_token_hash = ? OR deploy_hook_token = ?').get(tokenHash, token) as any
  if (!r)
    return null
  return getProject(r.id, r.team_id)
}

export function getProjectByIdAnyTeam(idOrSlug: string): ProjectRecord | null {
  const r = getDb().query('SELECT * FROM projects WHERE id = ? OR slug = ? LIMIT 1').get(idOrSlug, idOrSlug) as any
  if (!r)
    return null
  return getProject(r.id, r.team_id)
}

export function insertProject(p: ProjectRecord): void {
  const tokenHash = hashApiToken(p.deployHookToken)
  getDb().prepare(`
    INSERT INTO projects (id, team_id, slug, name, repo_url, git_provider, default_branch, framework, root_dir, install_command, build_command, output_dir, deploy_target, provider, region, deploy_hook_token, deploy_hook_token_hash, hq_addons_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(p.id, p.teamId, p.slug, p.name, p.repoUrl, p.gitProvider, p.defaultBranch, p.framework, p.rootDir, p.installCommand, p.buildCommand, p.outputDir, p.deployTarget, p.provider, p.region, `${p.deployHookToken.slice(0, 8)}***`, tokenHash, JSON.stringify(p.hqAddons), p.createdAt)
}

export function updateProjectAddons(projectId: string, addons: string[], teamId = 'team-default'): boolean {
  const res = getDb().prepare('UPDATE projects SET hq_addons_json = ? WHERE id = ? AND team_id = ?').run(JSON.stringify(addons), projectId, teamId)
  return res.changes > 0
}

/** Replace a project's deploy hook token, so the old hook URL stops working. */
export function updateProjectDeployHook(projectId: string, token: string, teamId = 'team-default'): boolean {
  // Stored the way insertProject stores it: a masked prefix to show, and a hash to match on.
  const res = getDb().prepare('UPDATE projects SET deploy_hook_token = ?, deploy_hook_token_hash = ? WHERE id = ? AND team_id = ?')
    .run(`${token.slice(0, 8)}***`, hashApiToken(token), projectId, teamId)
  return res.changes > 0
}

/** Point a project at a different repository or branch. */
export function updateProjectSource(
  projectId: string,
  patch: { repoUrl: string, gitProvider: ProjectRecord['gitProvider'], defaultBranch: string },
  teamId = 'team-default',
): boolean {
  const res = getDb().prepare('UPDATE projects SET repo_url = ?, git_provider = ?, default_branch = ? WHERE id = ? AND team_id = ?')
    .run(patch.repoUrl, patch.gitProvider, patch.defaultBranch, projectId, teamId)
  return res.changes > 0
}

export function listEnvironments(teamId = 'team-default', projectId?: string): EnvironmentRecord[] {
  const rows = projectId
    ? getDb().query('SELECT * FROM environments WHERE team_id = ? AND project_id = ? ORDER BY updated_at DESC').all(teamId, projectId) as any[]
    : getDb().query('SELECT * FROM environments WHERE team_id = ? ORDER BY updated_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    projectId: r.project_id,
    name: r.name,
    kind: r.kind,
    branch: r.branch,
    prNumber: r.pr_number ?? undefined,
    vanityUrl: r.vanity_url,
    customDomain: r.custom_domain || undefined,
    status: r.status,
    maintenanceBypassSecret: r.maintenance_bypass_secret || undefined,
    protectionMode: r.protection_mode,
    scaleMin: r.scale_min,
    scaleMax: r.scale_max,
    hibernationIdleMinutes: r.hibernation_idle_minutes,
    dbBranchName: r.db_branch_name || undefined,
    activeDeploymentId: r.active_deployment_id || undefined,
    monthlyEstimateCents: r.monthly_estimate_cents,
    updatedAt: r.updated_at,
  }))
}

export function getEnvironment(id: string, teamId = 'team-default'): EnvironmentRecord | null {
  const list = listEnvironments(teamId)
  return list.find(e => e.id === id) ?? null
}

export function upsertEnvironment(env: EnvironmentRecord): void {
  getDb().prepare(`
    INSERT INTO environments (id, team_id, project_id, name, kind, branch, pr_number, vanity_url, custom_domain, status, maintenance_bypass_secret, protection_mode, scale_min, scale_max, hibernation_idle_minutes, db_branch_name, active_deployment_id, monthly_estimate_cents, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      branch = excluded.branch,
      custom_domain = excluded.custom_domain,
      status = excluded.status,
      maintenance_bypass_secret = excluded.maintenance_bypass_secret,
      protection_mode = excluded.protection_mode,
      scale_min = excluded.scale_min,
      scale_max = excluded.scale_max,
      hibernation_idle_minutes = excluded.hibernation_idle_minutes,
      db_branch_name = excluded.db_branch_name,
      active_deployment_id = excluded.active_deployment_id,
      monthly_estimate_cents = excluded.monthly_estimate_cents,
      updated_at = excluded.updated_at
  `).run(env.id, env.teamId, env.projectId, env.name, env.kind, env.branch, env.prNumber ?? null, env.vanityUrl, env.customDomain || null, env.status, env.maintenanceBypassSecret || null, env.protectionMode, env.scaleMin, env.scaleMax, env.hibernationIdleMinutes, env.dbBranchName || null, env.activeDeploymentId || null, env.monthlyEstimateCents, env.updatedAt)
}

export function deleteEnvironment(id: string, teamId = 'team-default'): boolean {
  const res = getDb().prepare('DELETE FROM environments WHERE id = ? AND team_id = ?').run(id, teamId)
  return res.changes > 0
}

export function listDeployments(teamId = 'team-default', projectId?: string, limit = 50): DeploymentRecord[] {
  const rows = projectId
    ? getDb().query('SELECT * FROM deployments WHERE team_id = ? AND project_id = ? ORDER BY created_at DESC LIMIT ?').all(teamId, projectId, limit) as any[]
    : getDb().query('SELECT * FROM deployments WHERE team_id = ? ORDER BY created_at DESC LIMIT ?').all(teamId, limit) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    projectId: r.project_id,
    environmentId: r.environment_id,
    branch: r.branch,
    commitSha: r.commit_sha,
    commitMessage: r.commit_message,
    author: r.author,
    status: r.status,
    immutableUrl: r.immutable_url,
    previewUrl: r.preview_url || undefined,
    canaryPct: r.canary_pct,
    durationMs: r.duration_ms,
    buildLogs: JSON.parse(r.build_logs_json || '[]'),
    phases: JSON.parse(r.phases_json || '[]'),
    rollbackOf: r.rollback_of || undefined,
    createdAt: r.created_at,
    finishedAt: r.finished_at || undefined,
  }))
}

export function getDeployment(id: string, teamId = 'team-default'): DeploymentRecord | null {
  const r = getDb().query('SELECT * FROM deployments WHERE id = ? AND team_id = ?').get(id, teamId) as any
  if (!r)
    return null
  return {
    id: r.id,
    teamId: r.team_id,
    projectId: r.project_id,
    environmentId: r.environment_id,
    branch: r.branch,
    commitSha: r.commit_sha,
    commitMessage: r.commit_message,
    author: r.author,
    status: r.status,
    immutableUrl: r.immutable_url,
    previewUrl: r.preview_url || undefined,
    canaryPct: r.canary_pct,
    durationMs: r.duration_ms,
    buildLogs: JSON.parse(r.build_logs_json || '[]'),
    phases: JSON.parse(r.phases_json || '[]'),
    rollbackOf: r.rollback_of || undefined,
    createdAt: r.created_at,
    finishedAt: r.finished_at || undefined,
  }
}

export function insertDeployment(d: DeploymentRecord): void {
  getDb().prepare(`
    INSERT INTO deployments (id, team_id, project_id, environment_id, branch, commit_sha, commit_message, author, status, immutable_url, preview_url, canary_pct, duration_ms, build_logs_json, phases_json, rollback_of, created_at, finished_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(d.id, d.teamId, d.projectId, d.environmentId, d.branch, d.commitSha, d.commitMessage, d.author, d.status, d.immutableUrl, d.previewUrl || null, d.canaryPct, d.durationMs, JSON.stringify(d.buildLogs), JSON.stringify(d.phases), d.rollbackOf || null, d.createdAt, d.finishedAt || null)
}

export function updateDeploymentStatus(id: string, patch: Partial<Pick<DeploymentRecord, 'status' | 'canaryPct' | 'durationMs' | 'buildLogs' | 'phases' | 'finishedAt'>>, teamId = 'team-default'): boolean {
  const cur = getDeployment(id, teamId)
  if (!cur)
    return false
  const res = getDb().prepare(`
    UPDATE deployments SET status = ?, canary_pct = ?, duration_ms = ?, build_logs_json = ?, phases_json = ?, finished_at = ?
    WHERE id = ? AND team_id = ?
  `).run(
    patch.status ?? cur.status,
    patch.canaryPct ?? cur.canaryPct,
    patch.durationMs ?? cur.durationMs,
    JSON.stringify(patch.buildLogs ?? cur.buildLogs),
    JSON.stringify(patch.phases ?? cur.phases),
    patch.finishedAt ?? cur.finishedAt ?? null,
    id,
    teamId,
  )
  return res.changes > 0
}

// --- Forge Servers, Sites, Daemons, Crons, Databases, Backups ---

function serverFromRow(r: any): ServerRecord {
  return {
    id: r.id,
    teamId: r.team_id,
    accountId: r.account_id || undefined,
    provider: r.provider,
    name: r.name,
    region: r.region,
    instanceType: r.instance_type,
    vcpus: r.vcpus,
    memoryGb: r.memory_gb,
    diskGb: r.disk_gb,
    ipv4: r.ipv4,
    sshUser: r.ssh_user,
    osImage: r.os_image,
    runtimeStack: JSON.parse(r.runtime_stack_json || '[]'),
    proxyEngine: r.proxy_engine,
    hardened: Boolean(r.hardened),
    firewallPorts: JSON.parse(r.firewall_ports_json || '[22,80,443]'),
    autoSleepCron: r.auto_sleep_cron || undefined,
    status: r.status,
    monthlyCents: r.monthly_cents,
    lastProbeAt: r.last_probe_at || undefined,
    createdAt: r.created_at,
  }
}

export function listServers(teamId = 'team-default'): ServerRecord[] {
  const rows = getDb().query('SELECT * FROM servers WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(serverFromRow)
}

/** One server by primary key, rather than loading and parsing the whole fleet to find it. */
export function getServer(id: string, teamId = 'team-default'): ServerRecord | null {
  const row = getDb().query('SELECT * FROM servers WHERE id = ? AND team_id = ?').get(id, teamId)
  return row ? serverFromRow(row) : null
}

export function updateServer(
  id: string,
  patch: Partial<Pick<ServerRecord, 'name' | 'ipv4' | 'status' | 'sshUser' | 'runtimeStack'>>,
  teamId = 'team-default',
): boolean {
  const sets: string[] = []
  const values: Array<string | number> = []
  if (patch.name !== undefined) {
    sets.push('name = ?')
    values.push(patch.name)
  }
  if (patch.ipv4 !== undefined) {
    sets.push('ipv4 = ?')
    values.push(patch.ipv4)
  }
  if (patch.status !== undefined) {
    sets.push('status = ?')
    values.push(patch.status)
  }
  if (patch.sshUser !== undefined) {
    sets.push('ssh_user = ?')
    values.push(patch.sshUser)
  }
  if (patch.runtimeStack !== undefined) {
    sets.push('runtime_stack_json = ?')
    values.push(JSON.stringify(patch.runtimeStack))
  }
  if (sets.length === 0)
    return false
  return getDb().prepare(`UPDATE servers SET ${sets.join(', ')} WHERE id = ? AND team_id = ?`).run(...values, id, teamId).changes > 0
}

/**
 * Remove a server and everything that only exists on it. One transaction, so
 * a failure part way through cannot leave sites or daemons pointing at a
 * server that is gone.
 */
export function deleteServer(id: string, teamId = 'team-default'): boolean {
  const db = getDb()
  return db.transaction(() => {
    db.prepare('DELETE FROM sites WHERE server_id = ? AND team_id = ?').run(id, teamId)
    db.prepare('DELETE FROM daemons WHERE server_id = ? AND team_id = ?').run(id, teamId)
    db.prepare('DELETE FROM cron_jobs WHERE server_id = ? AND team_id = ?').run(id, teamId)
    return db.prepare('DELETE FROM servers WHERE id = ? AND team_id = ?').run(id, teamId).changes > 0
  })()
}

export function insertServer(s: ServerRecord): void {
  getDb().prepare(`
    INSERT INTO servers (id, team_id, account_id, provider, name, region, instance_type, vcpus, memory_gb, disk_gb, ipv4, ssh_user, os_image, runtime_stack_json, proxy_engine, hardened, firewall_ports_json, auto_sleep_cron, status, monthly_cents, last_probe_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(s.id, s.teamId, s.accountId || null, s.provider, s.name, s.region, s.instanceType, s.vcpus, s.memoryGb, s.diskGb, s.ipv4, s.sshUser, s.osImage, JSON.stringify(s.runtimeStack), s.proxyEngine, s.hardened ? 1 : 0, JSON.stringify(s.firewallPorts), s.autoSleepCron || null, s.status, s.monthlyCents, s.lastProbeAt || null, s.createdAt)
}

export function updateServerFirewall(id: string, ports: number[], teamId = 'team-default'): boolean {
  const res = getDb().prepare('UPDATE servers SET firewall_ports_json = ? WHERE id = ? AND team_id = ?').run(JSON.stringify(ports), id, teamId)
  return res.changes > 0
}

export function listSites(teamId = 'team-default', serverId?: string): SiteRecord[] {
  const rows = serverId
    ? getDb().query('SELECT * FROM sites WHERE team_id = ? AND server_id = ? ORDER BY created_at DESC').all(teamId, serverId) as any[]
    : getDb().query('SELECT * FROM sites WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(siteFromRow)
}

function siteFromRow(r: any): SiteRecord {
  return {
    id: r.id,
    teamId: r.team_id,
    serverId: r.server_id,
    projectId: r.project_id || undefined,
    domain: r.domain,
    rootPath: r.root_path,
    loopbackPort: r.loopback_port,
    proxyEngine: r.proxy_engine,
    sslMode: r.ssl_mode,
    sslExpiresAt: r.ssl_expires_at || undefined,
    currentReleaseSha: r.current_release_sha || undefined,
    maintenanceMode: Boolean(r.maintenance_mode),
    createdAt: r.created_at,
  }
}

export function getSite(id: string, teamId = 'team-default'): SiteRecord | null {
  const row = getDb().query('SELECT * FROM sites WHERE id = ? AND team_id = ?').get(id, teamId)
  return row ? siteFromRow(row) : null
}

export function updateSite(
  id: string,
  patch: Partial<Pick<SiteRecord, 'domain' | 'projectId' | 'rootPath' | 'sslMode' | 'sslExpiresAt' | 'currentReleaseSha' | 'maintenanceMode'>>,
  teamId = 'team-default',
): boolean {
  const sets: string[] = []
  const values: Array<string | number | null> = []
  const columns: Array<[keyof typeof patch, string]> = [
    ['domain', 'domain'],
    ['projectId', 'project_id'],
    ['rootPath', 'root_path'],
    ['sslMode', 'ssl_mode'],
    ['sslExpiresAt', 'ssl_expires_at'],
    ['currentReleaseSha', 'current_release_sha'],
  ]
  for (const [key, column] of columns) {
    if (patch[key] !== undefined) {
      sets.push(`${column} = ?`)
      values.push((patch[key] as string) || null)
    }
  }
  if (patch.maintenanceMode !== undefined) {
    sets.push('maintenance_mode = ?')
    values.push(patch.maintenanceMode ? 1 : 0)
  }
  if (sets.length === 0)
    return false
  return getDb().prepare(`UPDATE sites SET ${sets.join(', ')} WHERE id = ? AND team_id = ?`).run(...values, id, teamId).changes > 0
}

export function deleteSite(id: string, teamId = 'team-default'): boolean {
  return getDb().prepare('DELETE FROM sites WHERE id = ? AND team_id = ?').run(id, teamId).changes > 0
}

export function insertSite(site: SiteRecord): void {
  getDb().prepare(`
    INSERT INTO sites (id, team_id, server_id, project_id, domain, root_path, loopback_port, proxy_engine, ssl_mode, ssl_expires_at, current_release_sha, maintenance_mode, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(site.id, site.teamId, site.serverId, site.projectId || null, site.domain, site.rootPath, site.loopbackPort, site.proxyEngine, site.sslMode, site.sslExpiresAt || null, site.currentReleaseSha || null, site.maintenanceMode ? 1 : 0, site.createdAt)
}

export function listDaemons(teamId = 'team-default', serverId?: string): DaemonRecord[] {
  const rows = serverId
    ? getDb().query('SELECT * FROM daemons WHERE team_id = ? AND server_id = ? ORDER BY name ASC').all(teamId, serverId) as any[]
    : getDb().query('SELECT * FROM daemons WHERE team_id = ? ORDER BY name ASC').all(teamId) as any[]
  return rows.map(daemonFromRow)
}

function daemonFromRow(r: any): DaemonRecord {
  return {
    id: r.id,
    teamId: r.team_id,
    serverId: r.server_id,
    name: r.name,
    command: r.command,
    user: r.user,
    replicas: r.replicas,
    memoryHighMb: r.memory_high_mb,
    memoryMaxMb: r.memory_max_mb,
    status: r.status,
    restarts: r.restarts,
    updatedAt: r.updated_at,
  }
}

export function getDaemon(id: string, teamId = 'team-default'): DaemonRecord | null {
  const row = getDb().query('SELECT * FROM daemons WHERE id = ? AND team_id = ?').get(id, teamId)
  return row ? daemonFromRow(row) : null
}

export function deleteDaemon(id: string, teamId = 'team-default'): boolean {
  return getDb().prepare('DELETE FROM daemons WHERE id = ? AND team_id = ?').run(id, teamId).changes > 0
}

export function upsertDaemon(d: DaemonRecord): void {
  getDb().prepare(`
    INSERT INTO daemons (id, team_id, server_id, name, command, user, replicas, memory_high_mb, memory_max_mb, status, restarts, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, command = excluded.command, user = excluded.user, status = excluded.status, replicas = excluded.replicas, memory_high_mb = excluded.memory_high_mb, memory_max_mb = excluded.memory_max_mb, restarts = excluded.restarts, updated_at = excluded.updated_at
  `).run(d.id, d.teamId, d.serverId, d.name, d.command, d.user, d.replicas, d.memoryHighMb, d.memoryMaxMb, d.status, d.restarts, d.updatedAt)
}

export function listCronJobs(teamId = 'team-default'): CronJobRecord[] {
  const rows = getDb().query('SELECT * FROM cron_jobs WHERE team_id = ? ORDER BY name ASC').all(teamId) as any[]
  return rows.map(cronJobFromRow)
}

function cronJobFromRow(r: any): CronJobRecord {
  return {
    id: r.id,
    teamId: r.team_id,
    serverId: r.server_id || undefined,
    environmentId: r.environment_id || undefined,
    name: r.name,
    schedule: r.schedule,
    command: r.command,
    heartbeatToken: r.heartbeat_token,
    statushqPingUrl: r.statushq_ping_url || undefined,
    enabled: Boolean(r.enabled),
    lastRunAt: r.last_run_at || undefined,
    lastExitCode: r.last_exit_code ?? undefined,
  }
}

export function getCronJob(id: string, teamId = 'team-default'): CronJobRecord | null {
  const row = getDb().query('SELECT * FROM cron_jobs WHERE id = ? AND team_id = ?').get(id, teamId)
  return row ? cronJobFromRow(row) : null
}

export function deleteCronJob(id: string, teamId = 'team-default'): boolean {
  return getDb().prepare('DELETE FROM cron_jobs WHERE id = ? AND team_id = ?').run(id, teamId).changes > 0
}

export function insertCronJob(c: CronJobRecord): void {
  getDb().prepare(`
    INSERT INTO cron_jobs (id, team_id, server_id, environment_id, name, schedule, command, heartbeat_token, statushq_ping_url, enabled, last_run_at, last_exit_code)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(c.id, c.teamId, c.serverId || null, c.environmentId || null, c.name, c.schedule, c.command, c.heartbeatToken, c.statushqPingUrl || null, c.enabled ? 1 : 0, c.lastRunAt || null, c.lastExitCode ?? null)
}

export function listManagedDatabases(teamId = 'team-default'): ManagedDatabaseRecord[] {
  const rows = getDb().query('SELECT * FROM managed_databases WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    provider: r.provider,
    name: r.name,
    engine: r.engine,
    version: r.version,
    region: r.region,
    tier: r.tier,
    sizeGb: r.size_gb,
    status: r.status,
    parentDbId: r.parent_db_id || undefined,
    branchName: r.branch_name || undefined,
    backupSchedule: r.backup_schedule,
    lastBackupAt: r.last_backup_at || undefined,
    monthlyCents: r.monthly_cents,
    createdAt: r.created_at,
  }))
}

export function insertManagedDatabase(d: ManagedDatabaseRecord): void {
  getDb().prepare(`
    INSERT INTO managed_databases (id, team_id, provider, name, engine, version, region, tier, size_gb, status, parent_db_id, branch_name, backup_schedule, last_backup_at, monthly_cents, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(d.id, d.teamId, d.provider, d.name, d.engine, d.version, d.region, d.tier, d.sizeGb, d.status, d.parentDbId || null, d.branchName || null, d.backupSchedule, d.lastBackupAt || null, d.monthlyCents, d.createdAt)
}

export function listBackupSnapshots(teamId = 'team-default'): BackupSnapshotRecord[] {
  const rows = getDb().query('SELECT * FROM backup_snapshots WHERE team_id = ? ORDER BY created_at DESC LIMIT 50').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    targetType: r.target_type,
    targetId: r.target_id,
    targetName: r.target_name,
    destination: r.destination,
    encrypted: Boolean(r.encrypted),
    sizeMb: r.size_mb,
    status: r.status,
    verifiedAt: r.verified_at || undefined,
    createdAt: r.created_at,
  }))
}

export function insertBackupSnapshot(b: BackupSnapshotRecord): void {
  getDb().prepare(`
    INSERT INTO backup_snapshots (id, team_id, target_type, target_id, target_name, destination, encrypted, size_mb, status, verified_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(b.id, b.teamId, b.targetType, b.targetId, b.targetName, b.destination, b.encrypted ? 1 : 0, b.sizeMb, b.status, b.verifiedAt || null, b.createdAt)
}

// --- Secrets, Edge/WAF Rules, Forms, Deploy Freezes ---

export function listEnvSecrets(projectId: string, teamId = 'team-default', scope?: EnvSecretRecord['scope']): EnvSecretRecord[] {
  const rows = scope
    ? getDb().query('SELECT * FROM env_secrets WHERE team_id = ? AND project_id = ? AND scope = ? ORDER BY key ASC').all(teamId, projectId, scope) as any[]
    : getDb().query('SELECT * FROM env_secrets WHERE team_id = ? AND project_id = ? ORDER BY scope ASC, key ASC').all(teamId, projectId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    projectId: r.project_id,
    scope: r.scope,
    key: r.key,
    valueEncrypted: r.value_encrypted,
    maskedValue: r.masked_value,
    version: r.version,
    updatedBy: r.updated_by,
    updatedAt: r.updated_at,
  }))
}

export function upsertEnvSecret(s: EnvSecretRecord): void {
  const db = getDb()
  const existing = db.query('SELECT version FROM env_secrets WHERE team_id = ? AND project_id = ? AND scope = ? AND key = ?').get(s.teamId, s.projectId, s.scope, s.key) as { version: number } | null
  const nextVersion = existing ? existing.version + 1 : s.version
  db.prepare(`
    INSERT INTO env_secrets (id, team_id, project_id, scope, key, value_encrypted, masked_value, version, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(team_id, project_id, scope, key) DO UPDATE SET
      value_encrypted = excluded.value_encrypted,
      masked_value = excluded.masked_value,
      version = excluded.version,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  `).run(s.id, s.teamId, s.projectId, s.scope, s.key, s.valueEncrypted, s.maskedValue, nextVersion, s.updatedBy, s.updatedAt)

  db.prepare(`
    INSERT INTO env_secret_versions (id, team_id, project_id, scope, key, version, value_encrypted, masked_value, updated_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(generateId('secv'), s.teamId, s.projectId, s.scope, s.key, nextVersion, s.valueEncrypted, s.maskedValue, s.updatedBy, s.updatedAt)
}

export function listEnvSecretVersions(projectId: string, scope: string, key: string, teamId = 'team-default'): Array<{ id: string, version: number, maskedValue: string, updatedBy: string, createdAt: string }> {
  const rows = getDb().query('SELECT id, version, masked_value, updated_by, created_at FROM env_secret_versions WHERE team_id = ? AND project_id = ? AND scope = ? AND key = ? ORDER BY version DESC LIMIT 10').all(teamId, projectId, scope, key) as any[]
  return rows.map(r => ({
    id: r.id,
    version: r.version,
    maskedValue: r.masked_value,
    updatedBy: r.updated_by,
    createdAt: r.created_at,
  }))
}

export function rollbackEnvSecretToVersion(projectId: string, scope: EnvSecretRecord['scope'], key: string, targetVersion: number, actor: string, teamId = 'team-default'): boolean {
  const db = getDb()
  const row = db.query('SELECT * FROM env_secret_versions WHERE team_id = ? AND project_id = ? AND scope = ? AND key = ? AND version = ?').get(teamId, projectId, scope, key, targetVersion) as any
  if (!row)
    return false
  upsertEnvSecret({
    id: generateId('sec'),
    teamId,
    projectId,
    scope,
    key,
    valueEncrypted: row.value_encrypted,
    maskedValue: row.masked_value,
    version: targetVersion + 1,
    updatedBy: actor,
    updatedAt: new Date().toISOString(),
  })
  return true
}

export function deleteEnvSecret(projectId: string, scope: string, key: string, teamId = 'team-default'): boolean {
  const res = getDb().prepare('DELETE FROM env_secrets WHERE team_id = ? AND project_id = ? AND scope = ? AND key = ?').run(teamId, projectId, scope, key)
  return res.changes > 0
}

export function listEdgeRules(projectId: string, teamId = 'team-default'): EdgeRuleRecord[] {
  const rows = getDb().query('SELECT * FROM edge_rules WHERE team_id = ? AND project_id = ? ORDER BY created_at DESC').all(teamId, projectId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    projectId: r.project_id,
    kind: r.kind,
    sourcePattern: r.source_pattern,
    target: r.target,
    statusCode: r.status_code ?? undefined,
    config: JSON.parse(r.config_json || '{}'),
    enabled: Boolean(r.enabled),
    createdAt: r.created_at,
  }))
}

export function insertEdgeRule(rule: EdgeRuleRecord): void {
  getDb().prepare('INSERT INTO edge_rules (id, team_id, project_id, kind, source_pattern, target, status_code, config_json, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(rule.id, rule.teamId, rule.projectId, rule.kind, rule.sourcePattern, rule.target, rule.statusCode ?? null, JSON.stringify(rule.config), rule.enabled ? 1 : 0, rule.createdAt)
}

export function insertFormSubmission(sub: FormSubmissionRecord): void {
  getDb().prepare('INSERT INTO form_submissions (id, team_id, project_id, form_name, payload_json, spam_score, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(sub.id, sub.teamId, sub.projectId, sub.formName, JSON.stringify(sub.payload), sub.spamScore, sub.createdAt)
}

export function listFormSubmissions(projectId: string, teamId = 'team-default', limit = 50): FormSubmissionRecord[] {
  const rows = getDb().query('SELECT * FROM form_submissions WHERE team_id = ? AND project_id = ? ORDER BY created_at DESC LIMIT ?').all(teamId, projectId, limit) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    projectId: r.project_id,
    formName: r.form_name,
    payload: JSON.parse(r.payload_json || '{}'),
    spamScore: r.spam_score,
    createdAt: r.created_at,
  }))
}

export function listDeployFreezes(teamId = 'team-default'): DeployFreezeRecord[] {
  const rows = getDb().query('SELECT * FROM deploy_freezes WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    projectId: r.project_id || undefined,
    reason: r.reason,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    allowOwnerOverride: Boolean(r.allow_owner_override),
    active: Boolean(r.active),
    createdBy: r.created_by,
    createdAt: r.created_at,
  }))
}

export function getActiveDeployFreeze(teamId = 'team-default', projectId?: string, nowIso = new Date().toISOString()): DeployFreezeRecord | null {
  const freezes = listDeployFreezes(teamId)
  return freezes.find(f =>
    f.active
    && (!f.projectId || !projectId || f.projectId === projectId)
    && f.startsAt <= nowIso
    && f.endsAt >= nowIso,
  ) ?? null
}

export function insertDeployFreeze(f: DeployFreezeRecord): void {
  getDb().prepare('INSERT INTO deploy_freezes (id, team_id, project_id, reason, starts_at, ends_at, allow_owner_override, active, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(f.id, f.teamId, f.projectId || null, f.reason, f.startsAt, f.endsAt, f.allowOwnerOverride ? 1 : 0, f.active ? 1 : 0, f.createdBy, f.createdAt)
}

export function deactivateDeployFreeze(id: string, teamId = 'team-default'): boolean {
  const res = getDb().prepare('UPDATE deploy_freezes SET active = 0 WHERE id = ? AND team_id = ?').run(id, teamId)
  return res.changes > 0
}

// --- Audit Logs, HQ Connections, CLI Connect, API Tokens, Alert Rules, Metrics ---

export function recordAuditLog(entry: Omit<AuditLogRecord, 'id' | 'createdAt'>): AuditLogRecord {
  const db = getDb()
  const full: AuditLogRecord = {
    ...entry,
    id: generateId('aud'),
    createdAt: new Date().toISOString(),
  }
  const metadataJson = JSON.stringify(full.metadata)
  const prevRow = db.query('SELECT entry_hash FROM audit_logs WHERE team_id = ? ORDER BY rowid DESC LIMIT 1').get(full.teamId) as { entry_hash?: string } | null
  const prevHash = prevRow?.entry_hash || 'GENESIS'
  const entryHash = computeAuditEntryHash({
    prevHash,
    id: full.id,
    teamId: full.teamId,
    actor: full.actor,
    role: full.role,
    action: full.action,
    targetType: full.targetType,
    targetId: full.targetId,
    metadataJson,
    createdAt: full.createdAt,
  })
  db.prepare('INSERT INTO audit_logs (id, team_id, actor, role, action, target_type, target_id, metadata_json, prev_hash, entry_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(full.id, full.teamId, full.actor, full.role, full.action, full.targetType, full.targetId, metadataJson, prevHash, entryHash, full.createdAt)
  return full
}

export function verifyAuditLogChain(teamId = 'team-default'): {
  valid: boolean
  checked: number
  brokenAtId?: string
  latestHash: string
} {
  const rows = getDb().query('SELECT * FROM audit_logs WHERE team_id = ? ORDER BY rowid ASC').all(teamId) as any[]
  let expectedPrev = 'GENESIS'
  for (const r of rows) {
    if (!r.entry_hash) {
      expectedPrev = r.entry_hash || expectedPrev
      continue
    }
    if (r.prev_hash !== expectedPrev) {
      return { valid: false, checked: rows.length, brokenAtId: r.id, latestHash: expectedPrev }
    }
    const recomputed = computeAuditEntryHash({
      prevHash: r.prev_hash,
      id: r.id,
      teamId: r.team_id,
      actor: r.actor,
      role: r.role,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id,
      metadataJson: r.metadata_json,
      createdAt: r.created_at,
    })
    if (recomputed !== r.entry_hash) {
      return { valid: false, checked: rows.length, brokenAtId: r.id, latestHash: expectedPrev }
    }
    expectedPrev = r.entry_hash
  }
  return { valid: true, checked: rows.length, latestHash: expectedPrev }
}

export function listAuditLogs(teamId = 'team-default', limit = 100): AuditLogRecord[] {
  const rows = getDb().query('SELECT * FROM audit_logs WHERE team_id = ? ORDER BY created_at DESC LIMIT ?').all(teamId, limit) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    actor: r.actor,
    role: r.role,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id,
    metadata: JSON.parse(r.metadata_json || '{}'),
    createdAt: r.created_at,
  }))
}

export function deleteHqConnection(teamId: string, service: HqServiceSlug): void {
  getDb().prepare('DELETE FROM hq_connections WHERE team_id = ? AND service = ?').run(teamId, service)
}

export function listHqConnections(teamId = 'team-default'): HqConnectionRecord[] {
  const rows = getDb().query('SELECT * FROM hq_connections WHERE team_id = ? ORDER BY service ASC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    service: r.service,
    url: r.url,
    projectSlug: r.project_slug,
    keyEncrypted: r.key_encrypted || undefined,
    readKeyEncrypted: r.read_key_encrypted || undefined,
    status: r.status,
    connectedAt: r.connected_at,
  }))
}

export function upsertHqConnection(conn: HqConnectionRecord): void {
  getDb().prepare(`
    INSERT INTO hq_connections (id, team_id, service, url, project_slug, key_encrypted, read_key_encrypted, status, connected_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(team_id, service) DO UPDATE SET
      url = excluded.url,
      project_slug = excluded.project_slug,
      key_encrypted = COALESCE(excluded.key_encrypted, hq_connections.key_encrypted),
      read_key_encrypted = COALESCE(excluded.read_key_encrypted, hq_connections.read_key_encrypted),
      status = excluded.status,
      connected_at = excluded.connected_at
  `).run(conn.id, conn.teamId, conn.service, conn.url, conn.projectSlug, conn.keyEncrypted || null, conn.readKeyEncrypted || null, conn.status, conn.connectedAt)
}

export function insertCliConnectSession(session: CliConnectSessionRecord): void {
  getDb().prepare('INSERT INTO cli_connect_sessions (code, confirm_code, app_name, status, team_id, project_slug, issued_key, issued_read_key, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(session.code, session.confirmCode, session.appName, session.status, session.teamId || null, session.projectSlug || null, session.issuedKey || null, session.issuedReadKey || null, session.expiresAt, session.createdAt)
}

export function getCliConnectSession(code: string): CliConnectSessionRecord | null {
  const r = getDb().query('SELECT * FROM cli_connect_sessions WHERE code = ?').get(code) as any
  if (!r)
    return null
  const unwrap = (val?: string | null) => {
    if (!val)
      return undefined
    try {
      return val.startsWith('v1.') || val.startsWith('v2.') ? decryptString(val) : val
    }
    catch {
      return val
    }
  }
  return {
    code: r.code,
    confirmCode: r.confirm_code,
    appName: r.app_name,
    status: r.status,
    teamId: r.team_id || undefined,
    projectSlug: r.project_slug || undefined,
    issuedKey: unwrap(r.issued_key),
    issuedReadKey: unwrap(r.issued_read_key),
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  }
}

export function approveCliConnectSession(code: string, teamId: string, projectSlug: string, issuedKey: string, issuedReadKey: string): boolean {
  const res = getDb().prepare(`
    UPDATE cli_connect_sessions
    SET status = 'approved', team_id = ?, project_slug = ?, issued_key = ?, issued_read_key = ?
    WHERE code = ? AND status = 'pending'
  `).run(teamId, projectSlug, encryptString(issuedKey), encryptString(issuedReadKey), code)
  return res.changes > 0
}

/**
 * Atomically consumes & decrypts one-time CLI connect keys inside a transaction so
 * two concurrent poll requests can never both receive the issued credentials.
 */
export function consumeCliConnectKeysAtomic(code: string): { key?: string, readKey?: string } {
  const db = getDb()
  const txn = db.transaction((sessionCode: string) => {
    const r = db.query('SELECT issued_key, issued_read_key FROM cli_connect_sessions WHERE code = ? AND status = ?').get(sessionCode, 'approved') as { issued_key?: string, issued_read_key?: string } | null
    if (!r || (!r.issued_key && !r.issued_read_key))
      return {}
    db.prepare('UPDATE cli_connect_sessions SET issued_key = NULL, issued_read_key = NULL WHERE code = ?').run(sessionCode)
    const unwrap = (val?: string | null) => {
      if (!val)
        return undefined
      try {
        return val.startsWith('v1.') || val.startsWith('v2.') ? decryptString(val) : val
      }
      catch {
        return val
      }
    }
    return { key: unwrap(r.issued_key), readKey: unwrap(r.issued_read_key) }
  })
  return txn(code)
}

export function consumeCliConnectKeys(code: string): void {
  getDb().prepare('UPDATE cli_connect_sessions SET issued_key = NULL, issued_read_key = NULL WHERE code = ?').run(code)
}

export function purgeExpiredCliConnectSessions(nowIso = new Date().toISOString()): number {
  const res = getDb().prepare('DELETE FROM cli_connect_sessions WHERE expires_at < ?').run(nowIso)
  return res.changes
}

/** How stale `last_used_at` may be. A token in steady use costs one write in this long, not one per request. */
const TOKEN_TOUCH_INTERVAL_MS = 60_000
const tokenTouchedAt = new Map<string, number>()

export function touchApiTokenLastUsed(id: string): void {
  const now = Date.now()
  const last = tokenTouchedAt.get(id)
  if (last !== undefined && now - last < TOKEN_TOUCH_INTERVAL_MS)
    return
  // Bounded: forgetting a token only means one early write for it.
  if (tokenTouchedAt.size >= 10_000)
    tokenTouchedAt.clear()
  tokenTouchedAt.set(id, now)
  getDb().query('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(new Date(now).toISOString(), id)
}

export function insertApiToken(t: ApiTokenRecord): void {
  getDb().prepare('INSERT INTO api_tokens (id, team_id, label, token_hash, role, scopes_json, allowed_projects_json, allowed_cidrs_json, expires_at, revoked_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(
      t.id,
      t.teamId,
      t.label,
      t.tokenHash,
      t.role,
      JSON.stringify(t.scopes),
      JSON.stringify(t.allowedProjects || []),
      JSON.stringify(t.allowedCidrs || []),
      t.expiresAt || null,
      t.revokedAt || null,
      t.createdAt,
    )
}

export function findApiTokenByHash(tokenHash: string): ApiTokenRecord | null {
  const r = getDb().query('SELECT * FROM api_tokens WHERE token_hash = ?').get(tokenHash) as any
  if (!r)
    return null
  return {
    id: r.id,
    teamId: r.team_id,
    label: r.label,
    tokenHash: r.token_hash,
    role: r.role,
    scopes: JSON.parse(r.scopes_json || '["*"]'),
    allowedProjects: JSON.parse(r.allowed_projects_json || '[]'),
    allowedCidrs: JSON.parse(r.allowed_cidrs_json || '[]'),
    expiresAt: r.expires_at || undefined,
    revokedAt: r.revoked_at || undefined,
    createdAt: r.created_at,
  }
}

export function listApiTokens(teamId = 'team-default'): Omit<ApiTokenRecord, 'tokenHash'>[] {
  const rows = getDb().query('SELECT id, team_id, label, role, scopes_json, allowed_projects_json, allowed_cidrs_json, expires_at, revoked_at, created_at FROM api_tokens WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    label: r.label,
    role: r.role,
    scopes: JSON.parse(r.scopes_json || '["*"]'),
    allowedProjects: JSON.parse(r.allowed_projects_json || '[]'),
    allowedCidrs: JSON.parse(r.allowed_cidrs_json || '[]'),
    expiresAt: r.expires_at || undefined,
    revokedAt: r.revoked_at || undefined,
    createdAt: r.created_at,
  }))
}

export function revokeApiToken(id: string, teamId = 'team-default'): boolean {
  const res = getDb().prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND team_id = ?').run(new Date().toISOString(), id, teamId)
  return res.changes > 0
}

export function listAlertRules(teamId = 'team-default'): AlertRuleRecord[] {
  const rows = getDb().query('SELECT * FROM alert_rules WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    name: r.name,
    provider: r.provider,
    metric: r.metric,
    operator: r.operator,
    threshold: r.threshold,
    windowMinutes: r.window_minutes,
    enabled: Boolean(r.enabled),
    createdAt: r.created_at,
  }))
}

export function insertAlertRule(rule: AlertRuleRecord): void {
  getDb().prepare('INSERT INTO alert_rules (id, team_id, name, provider, metric, operator, threshold, window_minutes, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(rule.id, rule.teamId, rule.name, rule.provider, rule.metric, rule.operator, rule.threshold, rule.windowMinutes, rule.enabled ? 1 : 0, rule.createdAt)
}

export function appendMetricSamples(samples: MetricSampleRecord[]): void {
  const stmt = getDb().prepare('INSERT INTO metric_samples (id, team_id, resource_id, metric, value, sampled_at) VALUES (?, ?, ?, ?, ?, ?)')
  for (const s of samples) {
    stmt.run(s.id, s.teamId, s.resourceId, s.metric, s.value, s.sampledAt)
  }
}

export function listMetricSamples(resourceId: string, teamId = 'team-default', limit = 60): MetricSampleRecord[] {
  const rows = getDb().query('SELECT * FROM metric_samples WHERE team_id = ? AND resource_id = ? ORDER BY sampled_at DESC LIMIT ?').all(teamId, resourceId, limit) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    resourceId: r.resource_id,
    metric: r.metric,
    value: r.value,
    sampledAt: r.sampled_at,
  }))
}


// --- Enterprise Teams, Subscriptions, Approvals, Heartbeats, Mesh, Push, Jobs & Key Rotation ---

export interface TeamRecord {
  id: string
  slug: string
  name: string
  createdBy: string
  createdAt: string
}

export interface TeamMemberRecord {
  id: string
  teamId: string
  userId: string
  email: string
  role: 'owner' | 'admin' | 'operator' | 'viewer'
  joinedAt: string
}

export interface TeamInviteRecord {
  id: string
  teamId: string
  email: string
  role: 'owner' | 'admin' | 'operator' | 'viewer'
  invitedBy: string
  status: 'pending' | 'accepted' | 'revoked'
  expiresAt: string
  createdAt: string
}

export interface TeamSubscriptionRecord {
  teamId: string
  plan: string
  status: 'active' | 'trialing' | 'past_due' | 'canceled'
  currency: 'USD' | 'EUR' | 'GBP'
  stripeCustomerId?: string
  stripeSubscriptionId?: string
  seatsLimit: number
  buildMinutesUsed: number
  currentPeriodEnd?: string
  updatedAt: string
}

export interface DeployApprovalRecord {
  id: string
  teamId: string
  projectId: string
  environmentId: string
  requestedBy: string
  branch: string
  commitSha: string
  commitMessage: string
  status: 'pending' | 'approved' | 'rejected'
  decidedBy?: string
  decidedAt?: string
  createdAt: string
}

export interface CronHeartbeatRecord {
  id: string
  teamId: string
  cronId: string
  status: 'ok' | 'failed'
  durationMs: number
  exitCode: number
  receivedAt: string
}

export interface MeshPeerRecord {
  id: string
  teamId: string
  serverId: string
  serverName: string
  meshIp: string
  publicKey: string
  endpoint: string
  status: 'active' | 'disabled'
  createdAt: string
}

export interface PushTokenRecord {
  id: string
  teamId: string
  userId: string
  platform: 'ios' | 'android' | 'macos'
  token: string
  createdAt: string
}

export interface BackgroundJobRecord {
  id: string
  teamId: string
  queue: string
  jobName: string
  payload: Record<string, unknown>
  status: 'queued' | 'running' | 'completed' | 'failed' | 'dlq'
  attempts: number
  maxAttempts: number
  lastError?: string
  createdAt: string
  finishedAt?: string
}

export function updateStoredAccount(
  id: string,
  teamId: string,
  patch: { allowWriteActions?: boolean, status?: StoredAccountRecord['status'], lastError?: string | null, lastSyncedAt?: string },
): boolean {
  const db = getDb()
  const row = db.query('SELECT * FROM cloud_accounts WHERE id = ? AND team_id = ?').get(id, teamId) as any
  if (!row)
    return false
  const nextWrite = patch.allowWriteActions !== undefined ? (patch.allowWriteActions ? 1 : 0) : row.allow_write_actions
  const nextStatus = patch.status ?? row.status
  const nextError = patch.lastError === undefined ? row.last_error : patch.lastError
  const nextSync = patch.lastSyncedAt ?? row.last_synced_at
  const res = db.prepare('UPDATE cloud_accounts SET allow_write_actions = ?, status = ?, last_error = ?, last_synced_at = ? WHERE id = ? AND team_id = ?')
    .run(nextWrite, nextStatus, nextError, nextSync, id, teamId)
  return res.changes > 0
}

export function listTeams(): TeamRecord[] {
  const rows = getDb().query('SELECT * FROM teams ORDER BY created_at ASC').all() as any[]
  return rows.map(r => ({
    id: r.id,
    slug: r.slug,
    name: r.name,
    createdBy: r.created_by,
    createdAt: r.created_at,
  }))
}

export function getTeam(id: string): TeamRecord | null {
  const r = getDb().query('SELECT * FROM teams WHERE id = ?').get(id) as any
  return r ? { id: r.id, slug: r.slug, name: r.name, createdBy: r.created_by, createdAt: r.created_at } : null
}

export function normalizeTeamSlug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

export function teamSlugExists(slug: string): boolean {
  return getDb().query('SELECT 1 FROM teams WHERE slug = ?').get(slug) != null
}

export function createTeamRecord(input: { name: string, slug?: string, createdBy: string, ownerEmail: string }): TeamRecord {
  const db = getDb()
  const now = new Date().toISOString()
  const base = normalizeTeamSlug(input.slug || input.name) || `team-${Date.now().toString(36)}`
  // A slug the caller asked for is theirs to resolve (teamSlugExists answers
  // it first); one derived from a name that is taken gets the next free
  // number, the way two people called Alex each get a workspace.
  let slug = base
  if (!input.slug) {
    for (let n = 2; teamSlugExists(slug); n++)
      slug = `${base}-${n}`
  }
  const team: TeamRecord = {
    id: generateId('team'),
    slug,
    name: input.name.trim(),
    createdBy: input.createdBy,
    createdAt: now,
  }
  db.prepare('INSERT INTO teams (id, slug, name, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(team.id, team.slug, team.name, team.createdBy, team.createdAt)
  db.prepare('INSERT INTO team_members (id, team_id, user_id, email, role, joined_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(generateId('tm'), team.id, input.createdBy, input.ownerEmail.toLowerCase(), 'owner', now)
  db.prepare('INSERT OR IGNORE INTO team_subscriptions (team_id, plan, status, currency, seats_limit, build_minutes_used, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(team.id, 'hobby', 'active', 'USD', 1, 0, now)
  return team
}

export function listTeamMembers(teamId = 'team-default'): TeamMemberRecord[] {
  const rows = getDb().query('SELECT * FROM team_members WHERE team_id = ? ORDER BY joined_at ASC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    userId: r.user_id,
    email: r.email,
    role: r.role,
    joinedAt: r.joined_at,
  }))
}

export function findTeamMember(teamId: string, userId: string, email?: string): TeamMemberRecord | null {
  const r = getDb().query('SELECT * FROM team_members WHERE team_id = ? AND (user_id = ? OR LOWER(email) = LOWER(?)) LIMIT 1')
    .get(teamId, userId, email || '') as any
  if (!r)
    return null
  return {
    id: r.id,
    teamId: r.team_id,
    userId: r.user_id,
    email: r.email,
    role: r.role,
    joinedAt: r.joined_at,
  }
}

export function upsertTeamMember(m: TeamMemberRecord): void {
  getDb().prepare(`
    INSERT INTO team_members (id, team_id, user_id, email, role, joined_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(team_id, email) DO UPDATE SET role = excluded.role, user_id = excluded.user_id
  `).run(m.id, m.teamId, m.userId, m.email.toLowerCase(), m.role, m.joinedAt)
}

export function updateTeamMemberRole(memberId: string, teamId: string, role: TeamMemberRecord['role']): { ok: true } | { ok: false, error: string } {
  const db = getDb()
  const target = db.query('SELECT * FROM team_members WHERE id = ? AND team_id = ?').get(memberId, teamId) as any
  if (!target)
    return { ok: false, error: 'Team member not found' }
  if (target.role === 'owner' && role !== 'owner') {
    const owners = (db.query('SELECT COUNT(*) as c FROM team_members WHERE team_id = ? AND role = ?').get(teamId, 'owner') as { c: number }).c
    if (owners <= 1)
      return { ok: false, error: 'Cannot demote the last workspace owner' }
  }
  db.prepare('UPDATE team_members SET role = ? WHERE id = ? AND team_id = ?').run(role, memberId, teamId)
  return { ok: true }
}

export function removeTeamMember(memberId: string, teamId: string): { ok: true } | { ok: false, error: string } {
  const db = getDb()
  const target = db.query('SELECT * FROM team_members WHERE id = ? AND team_id = ?').get(memberId, teamId) as any
  if (!target)
    return { ok: false, error: 'Team member not found' }
  if (target.role === 'owner') {
    const owners = (db.query('SELECT COUNT(*) as c FROM team_members WHERE team_id = ? AND role = ?').get(teamId, 'owner') as { c: number }).c
    if (owners <= 1)
      return { ok: false, error: 'Cannot remove the last workspace owner' }
  }
  db.prepare('DELETE FROM team_members WHERE id = ? AND team_id = ?').run(memberId, teamId)
  return { ok: true }
}

export function createTeamInvite(input: { teamId: string, email: string, role: TeamMemberRecord['role'], tokenHash: string, invitedBy: string, expiresAt: string }): TeamInviteRecord {
  const rec: TeamInviteRecord = {
    id: generateId('inv'),
    teamId: input.teamId,
    email: input.email.toLowerCase().trim(),
    role: input.role,
    invitedBy: input.invitedBy,
    status: 'pending',
    expiresAt: input.expiresAt,
    createdAt: new Date().toISOString(),
  }
  getDb().prepare('INSERT INTO team_invites (id, team_id, email, role, token_hash, invited_by, status, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(rec.id, rec.teamId, rec.email, rec.role, input.tokenHash, rec.invitedBy, rec.status, rec.expiresAt, rec.createdAt)
  return rec
}

export function listTeamInvites(teamId = 'team-default'): TeamInviteRecord[] {
  const rows = getDb().query('SELECT * FROM team_invites WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    email: r.email,
    role: r.role,
    invitedBy: r.invited_by,
    status: r.status,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  }))
}

export function revokeTeamInvite(id: string, teamId = 'team-default'): boolean {
  const res = getDb().prepare('UPDATE team_invites SET status = ? WHERE id = ? AND team_id = ?').run('revoked', id, teamId)
  return res.changes > 0
}

export function getTeamSubscription(teamId = 'team-default'): TeamSubscriptionRecord {
  const r = getDb().query('SELECT * FROM team_subscriptions WHERE team_id = ?').get(teamId) as any
  if (!r) {
    return {
      teamId,
      plan: 'hobby',
      status: 'active',
      currency: 'USD',
      seatsLimit: 1,
      buildMinutesUsed: 0,
      updatedAt: new Date().toISOString(),
    }
  }
  return {
    teamId: r.team_id,
    plan: r.plan,
    status: r.status,
    currency: r.currency,
    stripeCustomerId: r.stripe_customer_id || undefined,
    stripeSubscriptionId: r.stripe_subscription_id || undefined,
    seatsLimit: r.seats_limit,
    buildMinutesUsed: r.build_minutes_used,
    currentPeriodEnd: r.current_period_end || undefined,
    updatedAt: r.updated_at,
  }
}

export function upsertTeamSubscription(sub: Partial<TeamSubscriptionRecord> & { teamId: string }): TeamSubscriptionRecord {
  const cur = getTeamSubscription(sub.teamId)
  const next: TeamSubscriptionRecord = {
    ...cur,
    ...sub,
    updatedAt: new Date().toISOString(),
  }
  getDb().prepare(`
    INSERT INTO team_subscriptions (team_id, plan, status, currency, stripe_customer_id, stripe_subscription_id, seats_limit, build_minutes_used, current_period_end, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(team_id) DO UPDATE SET
      plan = excluded.plan,
      status = excluded.status,
      currency = excluded.currency,
      stripe_customer_id = COALESCE(excluded.stripe_customer_id, team_subscriptions.stripe_customer_id),
      stripe_subscription_id = COALESCE(excluded.stripe_subscription_id, team_subscriptions.stripe_subscription_id),
      seats_limit = excluded.seats_limit,
      build_minutes_used = excluded.build_minutes_used,
      current_period_end = COALESCE(excluded.current_period_end, team_subscriptions.current_period_end),
      updated_at = excluded.updated_at
  `).run(next.teamId, next.plan, next.status, next.currency, next.stripeCustomerId || null, next.stripeSubscriptionId || null, next.seatsLimit, next.buildMinutesUsed, next.currentPeriodEnd || null, next.updatedAt)
  return next
}

export function incrementTeamBuildMinutes(teamId: string, minutes: number): void {
  const cur = getTeamSubscription(teamId)
  upsertTeamSubscription({ teamId, buildMinutesUsed: cur.buildMinutesUsed + Math.max(0, Math.ceil(minutes)) })
}

export function insertDeployApproval(a: DeployApprovalRecord): void {
  getDb().prepare('INSERT INTO deploy_approvals (id, team_id, project_id, environment_id, requested_by, branch, commit_sha, commit_message, status, decided_by, decided_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(a.id, a.teamId, a.projectId, a.environmentId, a.requestedBy, a.branch, a.commitSha, a.commitMessage, a.status, a.decidedBy || null, a.decidedAt || null, a.createdAt)
}

export function listDeployApprovals(teamId = 'team-default'): DeployApprovalRecord[] {
  const rows = getDb().query('SELECT * FROM deploy_approvals WHERE team_id = ? ORDER BY created_at DESC LIMIT 50').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    projectId: r.project_id,
    environmentId: r.environment_id,
    requestedBy: r.requested_by,
    branch: r.branch,
    commitSha: r.commit_sha,
    commitMessage: r.commit_message,
    status: r.status,
    decidedBy: r.decided_by || undefined,
    decidedAt: r.decided_at || undefined,
    createdAt: r.created_at,
  }))
}

export function decideDeployApproval(id: string, teamId: string, status: 'approved' | 'rejected', decidedBy: string): DeployApprovalRecord | null {
  const db = getDb()
  const now = new Date().toISOString()
  const res = db.prepare('UPDATE deploy_approvals SET status = ?, decided_by = ?, decided_at = ? WHERE id = ? AND team_id = ? AND status = ?')
    .run(status, decidedBy, now, id, teamId, 'pending')
  if (res.changes === 0)
    return null
  const r = db.query('SELECT * FROM deploy_approvals WHERE id = ?').get(id) as any
  return r
    ? {
        id: r.id,
        teamId: r.team_id,
        projectId: r.project_id,
        environmentId: r.environment_id,
        requestedBy: r.requested_by,
        branch: r.branch,
        commitSha: r.commit_sha,
        commitMessage: r.commit_message,
        status: r.status,
        decidedBy: r.decided_by || undefined,
        decidedAt: r.decided_at || undefined,
        createdAt: r.created_at,
      }
    : null
}

export function findCronByHeartbeatToken(token: string): CronJobRecord | null {
  const r = getDb().query('SELECT * FROM cron_jobs WHERE heartbeat_token = ?').get(token) as any
  if (!r)
    return null
  return {
    id: r.id,
    teamId: r.team_id,
    serverId: r.server_id || undefined,
    environmentId: r.environment_id || undefined,
    name: r.name,
    schedule: r.schedule,
    command: r.command,
    heartbeatToken: r.heartbeat_token,
    statushqPingUrl: r.statushq_ping_url || undefined,
    enabled: Boolean(r.enabled),
    lastRunAt: r.last_run_at || undefined,
    lastExitCode: r.last_exit_code ?? undefined,
  }
}

export function recordCronHeartbeat(hb: CronHeartbeatRecord): void {
  const db = getDb()
  db.prepare('INSERT INTO cron_heartbeats (id, team_id, cron_id, status, duration_ms, exit_code, received_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(hb.id, hb.teamId, hb.cronId, hb.status, hb.durationMs, hb.exitCode, hb.receivedAt)
  db.prepare('UPDATE cron_jobs SET last_run_at = ?, last_exit_code = ? WHERE id = ? AND team_id = ?')
    .run(hb.receivedAt, hb.exitCode, hb.cronId, hb.teamId)
}

export function listCronHeartbeats(teamId = 'team-default', cronId?: string, limit = 30): CronHeartbeatRecord[] {
  const rows = cronId
    ? getDb().query('SELECT * FROM cron_heartbeats WHERE team_id = ? AND cron_id = ? ORDER BY received_at DESC LIMIT ?').all(teamId, cronId, limit) as any[]
    : getDb().query('SELECT * FROM cron_heartbeats WHERE team_id = ? ORDER BY received_at DESC LIMIT ?').all(teamId, limit) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    cronId: r.cron_id,
    status: r.status,
    durationMs: r.duration_ms,
    exitCode: r.exit_code,
    receivedAt: r.received_at,
  }))
}

export function upsertMeshPeer(peer: MeshPeerRecord): void {
  getDb().prepare(`
    INSERT INTO mesh_peers (id, team_id, server_id, server_name, mesh_ip, public_key, endpoint, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(team_id, server_id) DO UPDATE SET
      server_name = excluded.server_name,
      mesh_ip = excluded.mesh_ip,
      public_key = excluded.public_key,
      endpoint = excluded.endpoint,
      status = excluded.status
  `).run(peer.id, peer.teamId, peer.serverId, peer.serverName, peer.meshIp, peer.publicKey, peer.endpoint, peer.status, peer.createdAt)
}

export function listMeshPeers(teamId = 'team-default'): MeshPeerRecord[] {
  const rows = getDb().query('SELECT * FROM mesh_peers WHERE team_id = ? ORDER BY mesh_ip ASC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    serverId: r.server_id,
    serverName: r.server_name,
    meshIp: r.mesh_ip,
    publicKey: r.public_key,
    endpoint: r.endpoint,
    status: r.status,
    createdAt: r.created_at,
  }))
}

export function registerPushToken(input: Omit<PushTokenRecord, 'id' | 'createdAt'>): PushTokenRecord {
  const rec: PushTokenRecord = {
    ...input,
    id: generateId('push'),
    createdAt: new Date().toISOString(),
  }
  getDb().prepare(`
    INSERT INTO push_tokens (id, team_id, user_id, platform, token, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(token) DO UPDATE SET team_id = excluded.team_id, user_id = excluded.user_id, platform = excluded.platform
  `).run(rec.id, rec.teamId, rec.userId, rec.platform, rec.token, rec.createdAt)
  return rec
}

export function listPushTokens(teamId = 'team-default'): PushTokenRecord[] {
  const rows = getDb().query('SELECT * FROM push_tokens WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    userId: r.user_id,
    platform: r.platform,
    token: r.token,
    createdAt: r.created_at,
  }))
}

export function insertBackgroundJob(job: BackgroundJobRecord): void {
  getDb().prepare('INSERT INTO background_jobs (id, team_id, queue, job_name, payload_json, status, attempts, max_attempts, last_error, created_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(job.id, job.teamId, job.queue, job.jobName, JSON.stringify(job.payload), job.status, job.attempts, job.maxAttempts, job.lastError || null, job.createdAt, job.finishedAt || null)
}

export function updateBackgroundJobStatus(id: string, patch: { status: BackgroundJobRecord['status'], attempts?: number, lastError?: string, finishedAt?: string }): void {
  const db = getDb()
  const cur = db.query('SELECT attempts FROM background_jobs WHERE id = ?').get(id) as { attempts: number } | null
  if (!cur)
    return
  db.prepare('UPDATE background_jobs SET status = ?, attempts = ?, last_error = ?, finished_at = ? WHERE id = ?')
    .run(patch.status, patch.attempts ?? cur.attempts, patch.lastError ?? null, patch.finishedAt ?? null, id)
}

export function listBackgroundJobs(teamId = 'team-default', limit = 50): BackgroundJobRecord[] {
  const rows = getDb().query('SELECT * FROM background_jobs WHERE team_id = ? ORDER BY created_at DESC LIMIT ?').all(teamId, limit) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    queue: r.queue,
    jobName: r.job_name,
    payload: JSON.parse(r.payload_json || '{}'),
    status: r.status,
    attempts: r.attempts,
    maxAttempts: r.max_attempts,
    lastError: r.last_error || undefined,
    createdAt: r.created_at,
    finishedAt: r.finished_at || undefined,
  }))
}

/**
 * Re-encrypts every v1/v2 encrypted envelope across cloud_accounts, env_secrets,
 * webhook_channels, and hq_connections in a single atomic transaction.
 */
export function rotateAllEncryptedEnvelopes(oldSecret: string, newSecret: string, newKid = 'k2'): {
  rotated: { accounts: number, secrets: number, webhooks: number, hqConnections: number }
  skipped: number
} {
  const db = getDb()
  const counts = { accounts: 0, secrets: 0, webhooks: 0, hqConnections: 0 }
  let skipped = 0

  const tryRotate = (val: string | null | undefined): string | null => {
    if (!val || (!val.startsWith('v1.') && !val.startsWith('v2.'))) {
      skipped++
      return null
    }
    try {
      return rotateSecretEnvelope(val, oldSecret, newSecret, newKid)
    }
    catch {
      skipped++
      return null
    }
  }

  const txn = db.transaction(() => {
    for (const row of db.query('SELECT id, encrypted_creds FROM cloud_accounts').all() as any[]) {
      const next = tryRotate(row.encrypted_creds)
      if (next) {
        db.prepare('UPDATE cloud_accounts SET encrypted_creds = ? WHERE id = ?').run(next, row.id)
        counts.accounts++
      }
    }
    for (const row of db.query('SELECT id, value_encrypted FROM env_secrets').all() as any[]) {
      const next = tryRotate(row.value_encrypted)
      if (next) {
        db.prepare('UPDATE env_secrets SET value_encrypted = ? WHERE id = ?').run(next, row.id)
        counts.secrets++
      }
    }
    for (const row of db.query('SELECT id, url_encrypted, signing_secret_encrypted FROM webhook_channels').all() as any[]) {
      const nextUrl = tryRotate(row.url_encrypted)
      const nextSig = tryRotate(row.signing_secret_encrypted)
      if (nextUrl || nextSig) {
        db.prepare('UPDATE webhook_channels SET url_encrypted = COALESCE(?, url_encrypted), signing_secret_encrypted = COALESCE(?, signing_secret_encrypted) WHERE id = ?')
          .run(nextUrl, nextSig, row.id)
        counts.webhooks++
      }
    }
    for (const row of db.query('SELECT id, key_encrypted, read_key_encrypted FROM hq_connections').all() as any[]) {
      const nextKey = tryRotate(row.key_encrypted)
      const nextRead = tryRotate(row.read_key_encrypted)
      if (nextKey || nextRead) {
        db.prepare('UPDATE hq_connections SET key_encrypted = COALESCE(?, key_encrypted), read_key_encrypted = COALESCE(?, read_key_encrypted) WHERE id = ?')
          .run(nextKey, nextRead, row.id)
        counts.hqConnections++
      }
    }
  })
  txn()

  return { rotated: counts, skipped }
}


// --- Round 3 Enterprise Persistence: Auth Users/Sessions, JIT, Edge KV/Flags, Runbooks, GPU, Tunnels, Sandboxes, Post-Mortems ---

export interface AppUserRecord {
  id: string
  email: string
  name: string
  passwordHash: string
  totpSecretEncrypted?: string
  passkeyCredentialId?: string
  createdAt: string
}

export interface AppSessionRecord {
  id: string
  userId: string
  teamId: string
  tokenHash: string
  stepUpVerifiedAt?: string
  expiresAt: string
  createdAt: string
}

export interface JitAccessGrantRecord {
  id: string
  teamId: string
  actorEmail: string
  requestedRole: 'admin' | 'owner'
  reason: string
  status: 'pending' | 'approved' | 'rejected' | 'expired'
  approvedBy?: string
  expiresAt: string
  createdAt: string
}

export interface EdgeKvEntryRecord {
  id: string
  teamId: string
  projectId: string
  namespace: string
  key: string
  value: unknown
  updatedAt: string
}

export interface FeatureFlagRecord {
  id: string
  teamId: string
  projectId: string
  key: string
  enabled: boolean
  rolloutPct: number
  rules: Array<{ attribute: string, equals: string, serve: boolean }>
  updatedAt: string
}

export interface PolicyRunbookRecord {
  id: string
  teamId: string
  name: string
  triggerMetric: 'cpu_pct' | 'mem_pct' | 'disk_pct' | 'error_rate'
  threshold: number
  actionKind: 'prune_releases' | 'restart_daemon' | 'hibernate_previews' | 'notify_webhook'
  cooldownMinutes: number
  enabled: boolean
  lastTriggeredAt?: string
  createdAt: string
}

export interface GpuNodeRecord {
  id: string
  teamId: string
  provider: 'hetzner' | 'aws' | 'gcp' | 'runpod'
  name: string
  gpuModel: string
  vramGb: number
  vramUsedPct: number
  tokensPerSec: number
  runtime: 'vllm' | 'ollama' | 'tgi'
  modelId: string
  autoStopIdleMinutes: number
  status: 'running' | 'hibernating' | 'stopped'
  hourlyCents: number
  createdAt: string
}

export interface DevTunnelRecord {
  id: string
  teamId: string
  slug: string
  localPort: number
  publicUrl: string
  requireSso: boolean
  status: 'active' | 'closed'
  createdAt: string
}

export interface TunnelRequestRecord {
  id: string
  teamId: string
  tunnelId: string
  method: string
  path: string
  headers: Record<string, string>
  bodyText: string
  statusCode: number
  receivedAt: string
}

export interface DemoSandboxRecord {
  id: string
  teamId: string
  projectId: string
  name: string
  branch: string
  url: string
  status: 'active' | 'reaped'
  expiresAt: string
  createdAt: string
}

export interface PostmortemRecord {
  id: string
  teamId: string
  title: string
  severity: 'sev1' | 'sev2' | 'sev3'
  windowStart: string
  windowEnd: string
  markdown: string
  createdBy: string
  createdAt: string
}

export function insertAppUser(u: AppUserRecord): void {
  getDb().prepare('INSERT INTO app_users (id, email, name, password_hash, totp_secret_encrypted, passkey_credential_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(u.id, u.email.toLowerCase(), u.name, u.passwordHash, u.totpSecretEncrypted || null, u.passkeyCredentialId || null, u.createdAt)
}

export function findAppUserByEmail(email: string): AppUserRecord | null {
  const r = getDb().query('SELECT * FROM app_users WHERE LOWER(email) = LOWER(?)').get(email.trim()) as any
  if (!r)
    return null
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    passwordHash: r.password_hash,
    totpSecretEncrypted: r.totp_secret_encrypted || undefined,
    passkeyCredentialId: r.passkey_credential_id || undefined,
    createdAt: r.created_at,
  }
}

export function findAppUserById(id: string): AppUserRecord | null {
  const r = getDb().query('SELECT * FROM app_users WHERE id = ?').get(id) as any
  if (!r)
    return null
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    passwordHash: r.password_hash,
    totpSecretEncrypted: r.totp_secret_encrypted || undefined,
    passkeyCredentialId: r.passkey_credential_id || undefined,
    createdAt: r.created_at,
  }
}

export function updateAppUserSecurity(id: string, patch: { totpSecretEncrypted?: string, passkeyCredentialId?: string }): void {
  const db = getDb()
  if (patch.totpSecretEncrypted !== undefined)
    db.prepare('UPDATE app_users SET totp_secret_encrypted = ? WHERE id = ?').run(patch.totpSecretEncrypted, id)
  if (patch.passkeyCredentialId !== undefined)
    db.prepare('UPDATE app_users SET passkey_credential_id = ? WHERE id = ?').run(patch.passkeyCredentialId, id)
}

export function insertAppSession(s: AppSessionRecord): void {
  getDb().prepare('INSERT INTO app_sessions (id, user_id, team_id, token_hash, step_up_verified_at, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(s.id, s.userId, s.teamId, s.tokenHash, s.stepUpVerifiedAt || null, s.expiresAt, s.createdAt)
}

export function findAppSessionByTokenHash(tokenHash: string): AppSessionRecord | null {
  const r = getDb().query('SELECT * FROM app_sessions WHERE token_hash = ?').get(tokenHash) as any
  if (!r)
    return null
  return {
    id: r.id,
    userId: r.user_id,
    teamId: r.team_id,
    tokenHash: r.token_hash,
    stepUpVerifiedAt: r.step_up_verified_at || undefined,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  }
}

export function markSessionStepUpVerified(sessionId: string): void {
  getDb().prepare('UPDATE app_sessions SET step_up_verified_at = ? WHERE id = ?').run(new Date().toISOString(), sessionId)
}

export function deleteAppSessionByTokenHash(tokenHash: string): void {
  getDb().prepare('DELETE FROM app_sessions WHERE token_hash = ?').run(tokenHash)
}

export function consumeTeamInviteByTokenHash(tokenHash: string): TeamInviteRecord | null {
  const db = getDb()
  const r = db.query('SELECT * FROM team_invites WHERE token_hash = ? AND status = ?').get(tokenHash, 'pending') as any
  if (!r || Date.parse(r.expires_at) < Date.now())
    return null
  db.prepare('UPDATE team_invites SET status = ? WHERE id = ?').run('accepted', r.id)
  return {
    id: r.id,
    teamId: r.team_id,
    email: r.email,
    role: r.role,
    invitedBy: r.invited_by,
    status: 'accepted',
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  }
}

export function insertJitAccessGrant(g: JitAccessGrantRecord): void {
  getDb().prepare('INSERT INTO jit_access_grants (id, team_id, actor_email, requested_role, reason, status, approved_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(g.id, g.teamId, g.actorEmail.toLowerCase(), g.requestedRole, g.reason, g.status, g.approvedBy || null, g.expiresAt, g.createdAt)
}

export function listJitAccessGrants(teamId = 'team-default'): JitAccessGrantRecord[] {
  const rows = getDb().query('SELECT * FROM jit_access_grants WHERE team_id = ? ORDER BY created_at DESC LIMIT 50').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    actorEmail: r.actor_email,
    requestedRole: r.requested_role,
    reason: r.reason,
    status: r.status,
    approvedBy: r.approved_by || undefined,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  }))
}

export function decideJitAccessGrant(id: string, teamId: string, status: 'approved' | 'rejected', approvedBy: string): JitAccessGrantRecord | null {
  const db = getDb()
  const res = db.prepare('UPDATE jit_access_grants SET status = ?, approved_by = ? WHERE id = ? AND team_id = ? AND status = ?')
    .run(status, approvedBy, id, teamId, 'pending')
  if (res.changes === 0)
    return null
  return listJitAccessGrants(teamId).find(g => g.id === id) ?? null
}

export function getActiveJitRole(teamId: string, actorEmail: string, nowIso = new Date().toISOString()): 'admin' | 'owner' | null {
  const r = getDb().query('SELECT requested_role FROM jit_access_grants WHERE team_id = ? AND LOWER(actor_email) = LOWER(?) AND status = ? AND expires_at > ? ORDER BY created_at DESC LIMIT 1')
    .get(teamId, actorEmail, 'approved', nowIso) as { requested_role?: 'admin' | 'owner' } | null
  return r?.requested_role ?? null
}

export function upsertEdgeKvEntry(entry: EdgeKvEntryRecord): void {
  getDb().prepare(`
    INSERT INTO edge_kv_entries (id, team_id, project_id, namespace, key, value_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(team_id, project_id, namespace, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
  `).run(entry.id, entry.teamId, entry.projectId, entry.namespace, entry.key, JSON.stringify(entry.value), entry.updatedAt)
}

export function listEdgeKvEntries(projectId: string, teamId = 'team-default', namespace?: string): EdgeKvEntryRecord[] {
  const rows = namespace
    ? getDb().query('SELECT * FROM edge_kv_entries WHERE team_id = ? AND project_id = ? AND namespace = ? ORDER BY key ASC').all(teamId, projectId, namespace) as any[]
    : getDb().query('SELECT * FROM edge_kv_entries WHERE team_id = ? AND project_id = ? ORDER BY namespace ASC, key ASC').all(teamId, projectId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    projectId: r.project_id,
    namespace: r.namespace,
    key: r.key,
    value: JSON.parse(r.value_json || 'null'),
    updatedAt: r.updated_at,
  }))
}

export function upsertFeatureFlag(flag: FeatureFlagRecord): void {
  getDb().prepare(`
    INSERT INTO feature_flags (id, team_id, project_id, key, enabled, rollout_pct, rules_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(team_id, project_id, key) DO UPDATE SET
      enabled = excluded.enabled,
      rollout_pct = excluded.rollout_pct,
      rules_json = excluded.rules_json,
      updated_at = excluded.updated_at
  `).run(flag.id, flag.teamId, flag.projectId, flag.key, flag.enabled ? 1 : 0, flag.rolloutPct, JSON.stringify(flag.rules), flag.updatedAt)
}

export function listFeatureFlags(projectId: string, teamId = 'team-default'): FeatureFlagRecord[] {
  const rows = getDb().query('SELECT * FROM feature_flags WHERE team_id = ? AND project_id = ? ORDER BY key ASC').all(teamId, projectId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    projectId: r.project_id,
    key: r.key,
    enabled: Boolean(r.enabled),
    rolloutPct: r.rollout_pct,
    rules: JSON.parse(r.rules_json || '[]'),
    updatedAt: r.updated_at,
  }))
}

export function insertPolicyRunbook(rb: PolicyRunbookRecord): void {
  getDb().prepare('INSERT INTO policy_runbooks (id, team_id, name, trigger_metric, threshold, action_kind, cooldown_minutes, enabled, last_triggered_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(rb.id, rb.teamId, rb.name, rb.triggerMetric, rb.threshold, rb.actionKind, rb.cooldownMinutes, rb.enabled ? 1 : 0, rb.lastTriggeredAt || null, rb.createdAt)
}

export function listPolicyRunbooks(teamId = 'team-default'): PolicyRunbookRecord[] {
  const rows = getDb().query('SELECT * FROM policy_runbooks WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    name: r.name,
    triggerMetric: r.trigger_metric,
    threshold: r.threshold,
    actionKind: r.action_kind,
    cooldownMinutes: r.cooldown_minutes,
    enabled: Boolean(r.enabled),
    lastTriggeredAt: r.last_triggered_at || undefined,
    createdAt: r.created_at,
  }))
}

export function markPolicyRunbookTriggered(id: string, teamId: string, atIso = new Date().toISOString()): void {
  getDb().prepare('UPDATE policy_runbooks SET last_triggered_at = ? WHERE id = ? AND team_id = ?').run(atIso, id, teamId)
}

export function upsertGpuNode(node: GpuNodeRecord): void {
  getDb().prepare(`
    INSERT INTO gpu_nodes (id, team_id, provider, name, gpu_model, vram_gb, vram_used_pct, tokens_per_sec, runtime, model_id, auto_stop_idle_minutes, status, hourly_cents, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      vram_used_pct = excluded.vram_used_pct,
      tokens_per_sec = excluded.tokens_per_sec,
      status = excluded.status
  `).run(node.id, node.teamId, node.provider, node.name, node.gpuModel, node.vramGb, node.vramUsedPct, node.tokensPerSec, node.runtime, node.modelId, node.autoStopIdleMinutes, node.status, node.hourlyCents, node.createdAt)
}

export function listGpuNodes(teamId = 'team-default'): GpuNodeRecord[] {
  const rows = getDb().query('SELECT * FROM gpu_nodes WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    provider: r.provider,
    name: r.name,
    gpuModel: r.gpu_model,
    vramGb: r.vram_gb,
    vramUsedPct: r.vram_used_pct,
    tokensPerSec: r.tokens_per_sec,
    runtime: r.runtime,
    modelId: r.model_id,
    autoStopIdleMinutes: r.auto_stop_idle_minutes,
    status: r.status,
    hourlyCents: r.hourly_cents,
    createdAt: r.created_at,
  }))
}

export function insertDevTunnel(t: DevTunnelRecord): void {
  getDb().prepare('INSERT INTO dev_tunnels (id, team_id, slug, local_port, public_url, require_sso, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(t.id, t.teamId, t.slug, t.localPort, t.publicUrl, t.requireSso ? 1 : 0, t.status, t.createdAt)
}

export function listDevTunnels(teamId = 'team-default'): DevTunnelRecord[] {
  const rows = getDb().query('SELECT * FROM dev_tunnels WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    slug: r.slug,
    localPort: r.local_port,
    publicUrl: r.public_url,
    requireSso: Boolean(r.require_sso),
    status: r.status,
    createdAt: r.created_at,
  }))
}

export function insertTunnelRequest(req: TunnelRequestRecord): void {
  getDb().prepare('INSERT INTO tunnel_requests (id, team_id, tunnel_id, method, path, headers_json, body_text, status_code, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(req.id, req.teamId, req.tunnelId, req.method, req.path, JSON.stringify(req.headers), req.bodyText, req.statusCode, req.receivedAt)
}

export function listTunnelRequests(tunnelId: string, teamId = 'team-default', limit = 30): TunnelRequestRecord[] {
  const rows = getDb().query('SELECT * FROM tunnel_requests WHERE team_id = ? AND tunnel_id = ? ORDER BY received_at DESC LIMIT ?').all(teamId, tunnelId, limit) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    tunnelId: r.tunnel_id,
    method: r.method,
    path: r.path,
    headers: JSON.parse(r.headers_json || '{}'),
    bodyText: r.body_text,
    statusCode: r.status_code,
    receivedAt: r.received_at,
  }))
}

export function insertDemoSandbox(sb: DemoSandboxRecord): void {
  getDb().prepare('INSERT INTO demo_sandboxes (id, team_id, project_id, name, branch, url, status, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(sb.id, sb.teamId, sb.projectId, sb.name, sb.branch, sb.url, sb.status, sb.expiresAt, sb.createdAt)
}

export function listDemoSandboxes(teamId = 'team-default'): DemoSandboxRecord[] {
  const rows = getDb().query('SELECT * FROM demo_sandboxes WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    projectId: r.project_id,
    name: r.name,
    branch: r.branch,
    url: r.url,
    status: r.status,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  }))
}

export function reapExpiredDemoSandboxes(nowIso = new Date().toISOString()): number {
  const res = getDb().prepare('UPDATE demo_sandboxes SET status = ? WHERE status = ? AND expires_at <= ?').run('reaped', 'active', nowIso)
  return res.changes
}

export function insertPostmortem(pm: PostmortemRecord): void {
  getDb().prepare('INSERT INTO postmortems (id, team_id, title, severity, window_start, window_end, markdown, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(pm.id, pm.teamId, pm.title, pm.severity, pm.windowStart, pm.windowEnd, pm.markdown, pm.createdBy, pm.createdAt)
}

export function listPostmortems(teamId = 'team-default'): PostmortemRecord[] {
  const rows = getDb().query('SELECT * FROM postmortems WHERE team_id = ? ORDER BY created_at DESC LIMIT 30').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    title: r.title,
    severity: r.severity,
    windowStart: r.window_start,
    windowEnd: r.window_end,
    markdown: r.markdown,
    createdBy: r.created_by,
    createdAt: r.created_at,
  }))
}

export function getBackgroundJobById(id: string, teamId = 'team-default'): BackgroundJobRecord | null {
  const r = getDb().query('SELECT * FROM background_jobs WHERE id = ? AND team_id = ?').get(id, teamId) as any
  if (!r)
    return null
  return {
    id: r.id,
    teamId: r.team_id,
    queue: r.queue,
    jobName: r.job_name,
    payload: JSON.parse(r.payload_json || '{}'),
    status: r.status,
    attempts: r.attempts,
    maxAttempts: r.max_attempts,
    lastError: r.last_error || undefined,
    createdAt: r.created_at,
    finishedAt: r.finished_at || undefined,
  }
}
