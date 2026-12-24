/** Servers and what runs on them: sites, daemons, cron jobs, databases and backups. */
import { isRetiredDemoToken } from '../demo-workspace'
import { getStateDb } from './connection'
import type { ProviderType } from './platform'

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
  status: 'completed' | 'verified' | 'failed' | 'simulated'
  verifiedAt?: string
  createdAt: string
}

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
  const rows = getStateDb().query('SELECT * FROM servers WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(serverFromRow)
}

/** One server by primary key, rather than loading and parsing the whole fleet to find it. */
export function getServer(id: string, teamId = 'team-default'): ServerRecord | null {
  const row = getStateDb().query('SELECT * FROM servers WHERE id = ? AND team_id = ?').get(id, teamId)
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
  return getStateDb().prepare(`UPDATE servers SET ${sets.join(', ')} WHERE id = ? AND team_id = ?`).run(...values, id, teamId).changes > 0
}

/**
 * Remove a server and everything that only exists on it. One transaction, so
 * a failure part way through cannot leave sites or daemons pointing at a
 * server that is gone.
 */
export function deleteServer(id: string, teamId = 'team-default'): boolean {
  const db = getStateDb()
  return db.transaction(() => {
    db.prepare('DELETE FROM sites WHERE server_id = ? AND team_id = ?').run(id, teamId)
    db.prepare('DELETE FROM daemons WHERE server_id = ? AND team_id = ?').run(id, teamId)
    db.prepare('DELETE FROM cron_jobs WHERE server_id = ? AND team_id = ?').run(id, teamId)
    return db.prepare('DELETE FROM servers WHERE id = ? AND team_id = ?').run(id, teamId).changes > 0
  })()
}

export function insertServer(s: ServerRecord): void {
  getStateDb().prepare(`
    INSERT INTO servers (id, team_id, account_id, provider, name, region, instance_type, vcpus, memory_gb, disk_gb, ipv4, ssh_user, os_image, runtime_stack_json, proxy_engine, hardened, firewall_ports_json, auto_sleep_cron, status, monthly_cents, last_probe_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(s.id, s.teamId, s.accountId || null, s.provider, s.name, s.region, s.instanceType, s.vcpus, s.memoryGb, s.diskGb, s.ipv4, s.sshUser, s.osImage, JSON.stringify(s.runtimeStack), s.proxyEngine, s.hardened ? 1 : 0, JSON.stringify(s.firewallPorts), s.autoSleepCron || null, s.status, s.monthlyCents, s.lastProbeAt || null, s.createdAt)
}

export function updateServerFirewall(id: string, ports: number[], teamId = 'team-default'): boolean {
  const res = getStateDb().prepare('UPDATE servers SET firewall_ports_json = ? WHERE id = ? AND team_id = ?').run(JSON.stringify(ports), id, teamId)
  return res.changes > 0
}

export function listSites(teamId = 'team-default', serverId?: string): SiteRecord[] {
  const rows = serverId
    ? getStateDb().query('SELECT * FROM sites WHERE team_id = ? AND server_id = ? ORDER BY created_at DESC').all(teamId, serverId) as any[]
    : getStateDb().query('SELECT * FROM sites WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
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
  const row = getStateDb().query('SELECT * FROM sites WHERE id = ? AND team_id = ?').get(id, teamId)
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
  return getStateDb().prepare(`UPDATE sites SET ${sets.join(', ')} WHERE id = ? AND team_id = ?`).run(...values, id, teamId).changes > 0
}

export function deleteSite(id: string, teamId = 'team-default'): boolean {
  return getStateDb().prepare('DELETE FROM sites WHERE id = ? AND team_id = ?').run(id, teamId).changes > 0
}

export function insertSite(site: SiteRecord): void {
  getStateDb().prepare(`
    INSERT INTO sites (id, team_id, server_id, project_id, domain, root_path, loopback_port, proxy_engine, ssl_mode, ssl_expires_at, current_release_sha, maintenance_mode, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(site.id, site.teamId, site.serverId, site.projectId || null, site.domain, site.rootPath, site.loopbackPort, site.proxyEngine, site.sslMode, site.sslExpiresAt || null, site.currentReleaseSha || null, site.maintenanceMode ? 1 : 0, site.createdAt)
}

export function listDaemons(teamId = 'team-default', serverId?: string): DaemonRecord[] {
  const rows = serverId
    ? getStateDb().query('SELECT * FROM daemons WHERE team_id = ? AND server_id = ? ORDER BY name ASC').all(teamId, serverId) as any[]
    : getStateDb().query('SELECT * FROM daemons WHERE team_id = ? ORDER BY name ASC').all(teamId) as any[]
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
  const row = getStateDb().query('SELECT * FROM daemons WHERE id = ? AND team_id = ?').get(id, teamId)
  return row ? daemonFromRow(row) : null
}

export function deleteDaemon(id: string, teamId = 'team-default'): boolean {
  return getStateDb().prepare('DELETE FROM daemons WHERE id = ? AND team_id = ?').run(id, teamId).changes > 0
}

export function upsertDaemon(d: DaemonRecord): void {
  getStateDb().prepare(`
    INSERT INTO daemons (id, team_id, server_id, name, command, user, replicas, memory_high_mb, memory_max_mb, status, restarts, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, command = excluded.command, user = excluded.user, status = excluded.status, replicas = excluded.replicas, memory_high_mb = excluded.memory_high_mb, memory_max_mb = excluded.memory_max_mb, restarts = excluded.restarts, updated_at = excluded.updated_at
  `).run(d.id, d.teamId, d.serverId, d.name, d.command, d.user, d.replicas, d.memoryHighMb, d.memoryMaxMb, d.status, d.restarts, d.updatedAt)
}

export function listCronJobs(teamId = 'team-default'): CronJobRecord[] {
  const rows = getStateDb().query('SELECT * FROM cron_jobs WHERE team_id = ? ORDER BY name ASC').all(teamId) as any[]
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
  const row = getStateDb().query('SELECT * FROM cron_jobs WHERE id = ? AND team_id = ?').get(id, teamId)
  return row ? cronJobFromRow(row) : null
}

export function deleteCronJob(id: string, teamId = 'team-default'): boolean {
  return getStateDb().prepare('DELETE FROM cron_jobs WHERE id = ? AND team_id = ?').run(id, teamId).changes > 0
}

export function insertCronJob(c: CronJobRecord): void {
  getStateDb().prepare(`
    INSERT INTO cron_jobs (id, team_id, server_id, environment_id, name, schedule, command, heartbeat_token, statushq_ping_url, enabled, last_run_at, last_exit_code)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(c.id, c.teamId, c.serverId || null, c.environmentId || null, c.name, c.schedule, c.command, c.heartbeatToken, c.statushqPingUrl || null, c.enabled ? 1 : 0, c.lastRunAt || null, c.lastExitCode ?? null)
}

export function listManagedDatabases(teamId = 'team-default'): ManagedDatabaseRecord[] {
  const rows = getStateDb().query('SELECT * FROM managed_databases WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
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
  getStateDb().prepare(`
    INSERT INTO managed_databases (id, team_id, provider, name, engine, version, region, tier, size_gb, status, parent_db_id, branch_name, backup_schedule, last_backup_at, monthly_cents, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(d.id, d.teamId, d.provider, d.name, d.engine, d.version, d.region, d.tier, d.sizeGb, d.status, d.parentDbId || null, d.branchName || null, d.backupSchedule, d.lastBackupAt || null, d.monthlyCents, d.createdAt)
}

export function listBackupSnapshots(teamId = 'team-default'): BackupSnapshotRecord[] {
  const rows = getStateDb().query('SELECT * FROM backup_snapshots WHERE team_id = ? ORDER BY created_at DESC LIMIT 50').all(teamId) as any[]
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
  getStateDb().prepare(`
    INSERT INTO backup_snapshots (id, team_id, target_type, target_id, target_name, destination, encrypted, size_mb, status, verified_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(b.id, b.teamId, b.targetType, b.targetId, b.targetName, b.destination, b.encrypted ? 1 : 0, b.sizeMb, b.status, b.verifiedAt || null, b.createdAt)
}

export function findCronByHeartbeatToken(token: string): CronJobRecord | null {
  if (!token || isRetiredDemoToken(token))
    return null
  const r = getStateDb().query('SELECT * FROM cron_jobs WHERE heartbeat_token = ?').get(token) as any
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
