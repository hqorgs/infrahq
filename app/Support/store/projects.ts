/** Projects, their environments and deployments, and when deploys are frozen. */
import { hashApiToken } from '../crypto'
import { isRetiredDemoToken } from '../demo-workspace'
import { getStateDb } from './connection'
import type { ProviderType } from './platform'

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
  /** Whether anyone may see /status/{slug}. */
  statusPage?: boolean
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
  /** Deploys here wait until someone other than the person asking approves them. */
  requireApproval?: boolean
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
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped'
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
  /** Recorded without building or publishing anything, because no connected server runs the project. */
  simulated?: boolean
  createdAt: string
  finishedAt?: string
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

export function projectFromRow(r: any): ProjectRecord {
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
    statusPage: Boolean(r.status_page),
    createdAt: r.created_at,
  }
}

export function listProjects(teamId = 'team-default'): ProjectRecord[] {
  return getStateDb().query('SELECT * FROM projects WHERE team_id = ? ORDER BY created_at DESC').all(teamId).map(projectFromRow)
}

export function getProject(idOrSlug: string, teamId = 'team-default'): ProjectRecord | null {
  const row = getStateDb().query('SELECT * FROM projects WHERE (id = ? OR slug = ?) AND team_id = ?').get(idOrSlug, idOrSlug, teamId)
  return row ? projectFromRow(row) : null
}

export function findProjectByDeployHook(token: string): ProjectRecord | null {
  if (!token || isRetiredDemoToken(token))
    return null
  // The other column holds the masked token people are shown, which must not open
  // anything. Only rows from before hashes were stored still keep the token there.
  const r = getStateDb().query('SELECT * FROM projects WHERE deploy_hook_token_hash = ? OR (deploy_hook_token_hash IS NULL AND deploy_hook_token = ?)')
    .get(hashApiToken(token), token) as any
  if (!r)
    return null
  return getProject(r.id, r.team_id)
}

export function insertProject(p: ProjectRecord): void {
  const tokenHash = hashApiToken(p.deployHookToken)
  getStateDb().prepare(`
    INSERT INTO projects (id, team_id, slug, name, repo_url, git_provider, default_branch, framework, root_dir, install_command, build_command, output_dir, deploy_target, provider, region, deploy_hook_token, deploy_hook_token_hash, hq_addons_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(p.id, p.teamId, p.slug, p.name, p.repoUrl, p.gitProvider, p.defaultBranch, p.framework, p.rootDir, p.installCommand, p.buildCommand, p.outputDir, p.deployTarget, p.provider, p.region, `${p.deployHookToken.slice(0, 8)}***`, tokenHash, JSON.stringify(p.hqAddons), p.createdAt)
}

export function updateProjectAddons(projectId: string, addons: string[], teamId = 'team-default'): boolean {
  const res = getStateDb().prepare('UPDATE projects SET hq_addons_json = ? WHERE id = ? AND team_id = ?').run(JSON.stringify(addons), projectId, teamId)
  return res.changes > 0
}

export function setProjectStatusPage(projectId: string, enabled: boolean, teamId: string): void {
  getStateDb().prepare('UPDATE projects SET status_page = ? WHERE id = ? AND team_id = ?').run(enabled ? 1 : 0, projectId, teamId)
}

/** Replace a project's deploy hook token, so the old hook URL stops working. */
export function updateProjectDeployHook(projectId: string, token: string, teamId = 'team-default'): boolean {
  // Stored the way insertProject stores it: a masked prefix to show, and a hash to match on.
  const res = getStateDb().prepare('UPDATE projects SET deploy_hook_token = ?, deploy_hook_token_hash = ? WHERE id = ? AND team_id = ?')
    .run(`${token.slice(0, 8)}***`, hashApiToken(token), projectId, teamId)
  return res.changes > 0
}

/** Point a project at a different repository or branch. */
export function updateProjectSource(
  projectId: string,
  patch: { repoUrl: string, gitProvider: ProjectRecord['gitProvider'], defaultBranch: string },
  teamId = 'team-default',
): boolean {
  const res = getStateDb().prepare('UPDATE projects SET repo_url = ?, git_provider = ?, default_branch = ? WHERE id = ? AND team_id = ?')
    .run(patch.repoUrl, patch.gitProvider, patch.defaultBranch, projectId, teamId)
  return res.changes > 0
}

function environmentFromRow(r: any): EnvironmentRecord {
  return {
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
    requireApproval: Boolean(r.require_approval),
    scaleMin: r.scale_min,
    scaleMax: r.scale_max,
    hibernationIdleMinutes: r.hibernation_idle_minutes,
    dbBranchName: r.db_branch_name || undefined,
    activeDeploymentId: r.active_deployment_id || undefined,
    monthlyEstimateCents: r.monthly_estimate_cents,
    updatedAt: r.updated_at,
  }
}

export function listEnvironments(teamId = 'team-default', projectId?: string): EnvironmentRecord[] {
  const rows = projectId
    ? getStateDb().query('SELECT * FROM environments WHERE team_id = ? AND project_id = ? ORDER BY updated_at DESC').all(teamId, projectId)
    : getStateDb().query('SELECT * FROM environments WHERE team_id = ? ORDER BY updated_at DESC').all(teamId)
  return rows.map(environmentFromRow)
}

export function getEnvironment(id: string, teamId = 'team-default'): EnvironmentRecord | null {
  const row = getStateDb().query('SELECT * FROM environments WHERE id = ? AND team_id = ?').get(id, teamId)
  return row ? environmentFromRow(row) : null
}

export function upsertEnvironment(env: EnvironmentRecord): void {
  const res = getStateDb().prepare(`
    INSERT INTO environments (id, team_id, project_id, name, kind, branch, pr_number, vanity_url, custom_domain, status, maintenance_bypass_secret, protection_mode, require_approval, scale_min, scale_max, hibernation_idle_minutes, db_branch_name, active_deployment_id, monthly_estimate_cents, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      branch = excluded.branch,
      custom_domain = excluded.custom_domain,
      status = excluded.status,
      maintenance_bypass_secret = excluded.maintenance_bypass_secret,
      protection_mode = excluded.protection_mode,
      require_approval = excluded.require_approval,
      scale_min = excluded.scale_min,
      scale_max = excluded.scale_max,
      hibernation_idle_minutes = excluded.hibernation_idle_minutes,
      db_branch_name = excluded.db_branch_name,
      active_deployment_id = excluded.active_deployment_id,
      monthly_estimate_cents = excluded.monthly_estimate_cents,
      updated_at = excluded.updated_at
    WHERE environments.team_id = excluded.team_id AND environments.project_id = excluded.project_id
  `).run(env.id, env.teamId, env.projectId, env.name, env.kind, env.branch, env.prNumber ?? null, env.vanityUrl, env.customDomain || null, env.status, env.maintenanceBypassSecret || null, env.protectionMode, env.requireApproval ? 1 : 0, env.scaleMin, env.scaleMax, env.hibernationIdleMinutes, env.dbBranchName || null, env.activeDeploymentId || null, env.monthlyEstimateCents, env.updatedAt)
  // The id is another team's. Say so, or the caller would think it was saved.
  if (res.changes === 0)
    throw new Error(`Environment ${env.id} belongs to another project.`)
}

export function deleteEnvironment(id: string, teamId = 'team-default'): boolean {
  const res = getStateDb().prepare('DELETE FROM environments WHERE id = ? AND team_id = ?').run(id, teamId)
  return res.changes > 0
}

function deploymentFromRow(r: any): DeploymentRecord {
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
    simulated: Boolean(r.simulated),
    createdAt: r.created_at,
    finishedAt: r.finished_at || undefined,
  }
}

export function listDeployments(teamId = 'team-default', projectId?: string, limit = 50): DeploymentRecord[] {
  const rows = projectId
    ? getStateDb().query('SELECT * FROM deployments WHERE team_id = ? AND project_id = ? ORDER BY created_at DESC LIMIT ?').all(teamId, projectId, limit)
    : getStateDb().query('SELECT * FROM deployments WHERE team_id = ? ORDER BY created_at DESC LIMIT ?').all(teamId, limit)
  return rows.map(deploymentFromRow)
}

export function getDeployment(id: string, teamId = 'team-default'): DeploymentRecord | null {
  const row = getStateDb().query('SELECT * FROM deployments WHERE id = ? AND team_id = ?').get(id, teamId)
  return row ? deploymentFromRow(row) : null
}

export function insertDeployment(d: DeploymentRecord): void {
  getStateDb().prepare(`
    INSERT INTO deployments (id, team_id, project_id, environment_id, branch, commit_sha, commit_message, author, status, immutable_url, preview_url, canary_pct, duration_ms, build_logs_json, phases_json, rollback_of, simulated, created_at, finished_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(d.id, d.teamId, d.projectId, d.environmentId, d.branch, d.commitSha, d.commitMessage, d.author, d.status, d.immutableUrl, d.previewUrl || null, d.canaryPct, d.durationMs, JSON.stringify(d.buildLogs), JSON.stringify(d.phases), d.rollbackOf || null, d.simulated ? 1 : 0, d.createdAt, d.finishedAt || null)
}

export function updateDeploymentStatus(id: string, patch: Partial<Pick<DeploymentRecord, 'status' | 'canaryPct' | 'durationMs' | 'buildLogs' | 'phases' | 'finishedAt' | 'commitSha' | 'commitMessage' | 'author'>>, teamId = 'team-default'): boolean {
  const cur = getDeployment(id, teamId)
  if (!cur)
    return false
  const res = getStateDb().prepare(`
    UPDATE deployments SET status = ?, canary_pct = ?, duration_ms = ?, build_logs_json = ?, phases_json = ?, finished_at = ?, commit_sha = ?, commit_message = ?, author = ?
    WHERE id = ? AND team_id = ?
  `).run(
    patch.status ?? cur.status,
    patch.canaryPct ?? cur.canaryPct,
    patch.durationMs ?? cur.durationMs,
    JSON.stringify(patch.buildLogs ?? cur.buildLogs),
    JSON.stringify(patch.phases ?? cur.phases),
    patch.finishedAt ?? cur.finishedAt ?? null,
    patch.commitSha ?? cur.commitSha,
    patch.commitMessage ?? cur.commitMessage,
    patch.author ?? cur.author,
    id,
    teamId,
  )
  return res.changes > 0
}

export function listDeployFreezes(teamId = 'team-default'): DeployFreezeRecord[] {
  const rows = getStateDb().query('SELECT * FROM deploy_freezes WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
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
  getStateDb().prepare('INSERT INTO deploy_freezes (id, team_id, project_id, reason, starts_at, ends_at, allow_owner_override, active, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(f.id, f.teamId, f.projectId || null, f.reason, f.startsAt, f.endsAt, f.allowOwnerOverride ? 1 : 0, f.active ? 1 : 0, f.createdBy, f.createdAt)
}

export function deactivateDeployFreeze(id: string, teamId = 'team-default'): boolean {
  const res = getStateDb().prepare('UPDATE deploy_freezes SET active = 0 WHERE id = ? AND team_id = ?').run(id, teamId)
  return res.changes > 0
}
