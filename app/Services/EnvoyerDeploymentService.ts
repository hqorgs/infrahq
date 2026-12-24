/**
 * Laravel Envoyer-compatible projects: servers, linked folders, deployment
 * hooks, heartbeats, a sealed `.env` and releases.
 *
 * InfraHQ has no connection to the servers listed here, so a deployment is a
 * plan: every step is written down with the exact command it takes, marked
 * `simulated`, and nothing is reported as having run. Heartbeats and health
 * checks are real. To deploy to a machine, connect it as a server instead.
 */
import type { AuthContext } from '../Support/team-permissions'
import type { FetchLike } from '../Support/crypto'
import { decryptString, encryptString, generateId, generateOpaqueToken, safeExternalFetch } from '../Support/crypto'
import { isDemoDataEnabled } from '../Support/demo-mode'
import { recordAuditLog } from '../Support/state-store'
import { PersistentCompatStore } from './Compat/CompatStore'
import { q } from './Compat/Forge/remote-scripts'

export type EnvoyerStage = 'clone' | 'install' | 'activate' | 'purge'
export type EnvoyerHookTiming = 'before' | 'after'
export type EnvoyerHeartbeatInterval = 10 | 30 | 60 | 1440 | 10080 | 43200

export interface EnvoyerServerConfig {
  id: string
  name: string
  host: string
  port: number
  user: string
  provider: 'hetzner' | 'aws' | 'gcp' | 'ssh'
  region: string
  projectPath: string
  phpVersion: string
  receivesCodeDeployments: boolean
  restartFpm: boolean
  pantryManaged: boolean
  connectionStatus: 'connected' | 'unreachable' | 'pending'
  lastCheckedAt?: string
}

export interface EnvoyerLinkedFolder {
  id: string
  from: string
  to: string
  kind: 'folder' | 'file'
}

export interface EnvoyerDeploymentHook {
  id: string
  name: string
  stage: EnvoyerStage
  timing: EnvoyerHookTiming
  runAs: string
  script: string
  serverIds: string[] // empty = run on all code-receiving servers
  continueOnError: boolean
  order: number
  createdAt: string
}

export interface EnvoyerHeartbeat {
  id: string
  name: string
  token: string
  intervalMinutes: EnvoyerHeartbeatInterval
  graceMinutes: number
  status: 'healthy' | 'missing' | 'never-checked-in'
  lastCheckInAt?: string
  totalPings: number
  createdAt: string
}

export interface EnvoyerNotificationChannel {
  id: string
  type: 'slack' | 'discord' | 'teams' | 'webhook'
  name: string
  targetMasked: string
  notifyOnDeploy: boolean
  notifyOnFailure: boolean
  notifyOnHeartbeatMissed: boolean
  createdAt: string
}

export interface EnvoyerHealthCheckRegion {
  region: string
  label: string
  status: 'healthy' | 'unhealthy' | 'pending'
  statusCode: number
  latencyMs: number
  checkedAt: string
}

export interface EnvoyerProjectRecord {
  id: string
  teamId: string
  name: string
  slug: string
  repository: string
  branch: string
  pushToDeploy: boolean
  deployToken: string
  framework: 'laravel' | 'wordpress' | 'rails' | 'stacks' | 'nextjs' | 'generic'
  retainReleases: number
  installDevDependencies: boolean
  installComposerDependencies: boolean
  healthCheckUrl: string
  healthCheckStatus: 'healthy' | 'unhealthy' | 'pending' | 'unconfigured'
  healthCheckRegions: EnvoyerHealthCheckRegion[]
  deploymentStrategy: 'parallel' | 'rolling'
  servers: EnvoyerServerConfig[]
  linkedFolders: EnvoyerLinkedFolder[]
  hooks: EnvoyerDeploymentHook[]
  heartbeats: EnvoyerHeartbeat[]
  notifications: EnvoyerNotificationChannel[]
  encryptedEnv?: string
  envSyncedServerIds: string[]
  envUpdatedAt?: string
  currentReleaseId?: string
  previousReleaseId?: string
  createdAt: string
  updatedAt: string
}

export interface EnvoyerStepExecution {
  id: string
  name: string
  stage: EnvoyerStage
  timing: 'core' | 'before' | 'after'
  serverId: string
  serverName: string
  status: 'running' | 'finished' | 'failed' | 'skipped'
  exitCode: number
  command: string
  output: string
  durationMs: number
  startedAt: string
  finishedAt: string
}

export interface EnvoyerDeploymentRecord {
  id: string
  teamId: string
  projectId: string
  releaseId: string
  branch: string
  commitSha: string
  commitMessage: string
  triggeredBy: string
  kind: 'deploy' | 'rollback'
  rollbackFromReleaseId?: string
  status: 'queued' | 'running' | 'finished' | 'failed' | 'rolled_back'
  /** Null when nothing was put live, so there was nothing to check. */
  healthCheckPassed: boolean | null
  /** Nothing ran on a server: the steps say what would have. */
  simulated: boolean
  activeSymlinkPath: string
  steps: EnvoyerStepExecution[]
  durationMs: number
  startedAt: string
  finishedAt: string
}

const envoyerProjectsStore = new PersistentCompatStore<EnvoyerProjectRecord>('envoyer:projects')
const envoyerDeploymentsStore = new PersistentCompatStore<EnvoyerDeploymentRecord>('envoyer:deployments')
const envoyerHeartbeatIndex = new PersistentCompatStore<{ projectId: string, heartbeatId: string, teamId: string }>('envoyer:heartbeat_tokens')
const envoyerDeployTokenIndex = new PersistentCompatStore<{ projectId: string, teamId: string }>('envoyer:deploy_tokens')

export function interpolateEnvoyerVariables(
  script: string,
  vars: { release: string, project: string, branch: string, sha: string, time: string },
): string {
  return script
    .replace(/\{\{\s*release\s*\}\}/g, vars.release)
    .replace(/\{\{\s*project\s*\}\}/g, vars.project)
    .replace(/\{\{\s*branch\s*\}\}/g, vars.branch)
    .replace(/\{\{\s*sha\s*\}\}/g, vars.sha)
    .replace(/\{\{\s*time\s*\}\}/g, vars.time)
}

/** The sample project of the demo workspace. Every other team starts empty. */
function ensureDemoEnvoyerProject(teamId: string): void {
  if (teamId === 'team-default' && isDemoDataEnabled())
    seedDemoEnvoyerProject(teamId)
}

function seedDemoEnvoyerProject(teamId: string): EnvoyerProjectRecord {
  const existing = envoyerProjectsStore.values().find(p => p.teamId === teamId)
  if (existing)
    return existing

  const id = 'envproj-infrahq'
  const deployToken = generateOpaqueToken('envdep')
  const hbToken = generateOpaqueToken('hb')
  const now = new Date().toISOString()

  const proj: EnvoyerProjectRecord = {
    id,
    teamId,
    name: 'InfraHQ Production',
    slug: 'infrahq-production',
    repository: 'stacksjs/infrahq',
    branch: 'main',
    pushToDeploy: true,
    deployToken,
    framework: 'laravel',
    retainReleases: 5,
    installDevDependencies: false,
    installComposerDependencies: true,
    healthCheckUrl: 'https://infrahq.org/healthz',
    healthCheckStatus: 'pending',
    healthCheckRegions: [],
    deploymentStrategy: 'parallel',
    servers: [
      {
        id: 'esrv-eu-1',
        name: 'stacks-production-app',
        host: '198.51.100.10',
        port: 22,
        user: 'infrahq',
        provider: 'hetzner',
        region: 'fsn1',
        projectPath: '/srv/infrahq',
        phpVersion: '8.4',
        receivesCodeDeployments: true,
        restartFpm: true,
        pantryManaged: true,
        connectionStatus: 'pending',
      },
      {
        id: 'esrv-us-1',
        name: 'hq-production-app',
        host: '198.51.100.11',
        port: 22,
        user: 'infrahq',
        provider: 'aws',
        region: 'us-east-1',
        projectPath: '/srv/infrahq',
        phpVersion: '8.4',
        receivesCodeDeployments: true,
        restartFpm: true,
        pantryManaged: true,
        connectionStatus: 'pending',
      },
    ],
    linkedFolders: [
      { id: 'lnk-storage', from: 'storage', to: 'storage', kind: 'folder' },
      { id: 'lnk-uploads', from: 'public/uploads', to: 'uploads', kind: 'folder' },
      { id: 'lnk-env', from: '.env', to: '.env', kind: 'file' },
    ],
    hooks: [
      {
        id: 'hook-migrate',
        name: 'Run Database Migrations (Primary Only)',
        stage: 'activate',
        timing: 'before',
        runAs: 'infrahq',
        script: 'cd {{ release }} && php artisan migrate --force && php artisan optimize',
        serverIds: ['esrv-eu-1'],
        continueOnError: false,
        order: 1,
        createdAt: now,
      },
      {
        id: 'hook-horizon',
        name: 'Gracefully Restart Horizon / Queue Workers',
        stage: 'activate',
        timing: 'after',
        runAs: 'infrahq',
        script: 'cd {{ release }} && php artisan horizon:terminate || php artisan queue:restart',
        serverIds: [],
        continueOnError: true,
        order: 2,
        createdAt: now,
      },
    ],
    heartbeats: [
      {
        id: 'hb-scheduler',
        name: 'Laravel Scheduler (schedule:run)',
        token: hbToken,
        intervalMinutes: 10,
        graceMinutes: 5,
        status: 'never-checked-in',
        totalPings: 0,
        createdAt: now,
      },
    ],
    notifications: [
      {
        id: 'ntf-ops',
        type: 'slack',
        name: '#deploys',
        targetMasked: 'https://hooks.slack.com/services/T00***/B00***/***',
        notifyOnDeploy: true,
        notifyOnFailure: true,
        notifyOnHeartbeatMissed: true,
        createdAt: now,
      },
    ],
    envSyncedServerIds: [],
    createdAt: now,
    updatedAt: now,
  }

  envoyerProjectsStore.set(proj.id, proj)
  envoyerDeployTokenIndex.set(deployToken, { projectId: proj.id, teamId })
  envoyerHeartbeatIndex.set(hbToken, { projectId: proj.id, heartbeatId: 'hb-scheduler', teamId })
  return proj
}

export function listEnvoyerProjects(teamId: string): EnvoyerProjectRecord[] {
  ensureDemoEnvoyerProject(teamId)
  return envoyerProjectsStore.values()
    .filter(p => p.teamId === teamId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export function getEnvoyerProject(projectId: string, teamId: string): EnvoyerProjectRecord | null {
  ensureDemoEnvoyerProject(teamId)
  const p = envoyerProjectsStore.get(projectId)
    || envoyerProjectsStore.values().find(item => item.teamId === teamId && (item.slug === projectId || item.name.toLowerCase() === projectId.toLowerCase()))
  return p && p.teamId === teamId ? p : null
}

export function createEnvoyerProject(
  input: {
    name: string
    repository: string
    branch?: string
    framework?: EnvoyerProjectRecord['framework']
    healthCheckUrl?: string
    retainReleases?: number
    deploymentStrategy?: 'parallel' | 'rolling'
  },
  ctx: AuthContext,
): EnvoyerProjectRecord {
  const now = new Date().toISOString()
  const cleanName = input.name.trim() || 'Zero-Downtime App'
  const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || `app-${Date.now().toString(36)}`
  const deployToken = generateOpaqueToken('envdep')
  const proj: EnvoyerProjectRecord = {
    id: generateId('envproj'),
    teamId: ctx.teamId,
    name: cleanName,
    slug,
    repository: input.repository.trim(),
    branch: (input.branch || 'main').trim(),
    pushToDeploy: true,
    deployToken,
    framework: input.framework || 'laravel',
    retainReleases: Math.max(2, Math.min(20, Number(input.retainReleases || 5))),
    installDevDependencies: false,
    installComposerDependencies: (input.framework || 'laravel') === 'laravel' || input.framework === 'wordpress',
    healthCheckUrl: (input.healthCheckUrl || '').trim(),
    healthCheckStatus: input.healthCheckUrl ? 'pending' : 'unconfigured',
    healthCheckRegions: [],
    deploymentStrategy: input.deploymentStrategy === 'rolling' ? 'rolling' : 'parallel',
    servers: [],
    linkedFolders: [
      { id: generateId('lnk'), from: 'storage', to: 'storage', kind: 'folder' },
      { id: generateId('lnk'), from: '.env', to: '.env', kind: 'file' },
    ],
    hooks: [],
    heartbeats: [],
    notifications: [],
    envSyncedServerIds: [],
    createdAt: now,
    updatedAt: now,
  }
  envoyerProjectsStore.set(proj.id, proj)
  envoyerDeployTokenIndex.set(deployToken, { projectId: proj.id, teamId: ctx.teamId })
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'envoyer.project_created',
    targetType: 'envoyer_project',
    targetId: proj.id,
    metadata: { name: proj.name, repository: proj.repository, strategy: proj.deploymentStrategy },
  })
  return proj
}

export function addEnvoyerServer(
  projectId: string,
  input: Partial<EnvoyerServerConfig> & { name: string, host: string },
  ctx: AuthContext,
): EnvoyerServerConfig | null {
  const proj = getEnvoyerProject(projectId, ctx.teamId)
  if (!proj)
    return null
  const srv: EnvoyerServerConfig = {
    id: generateId('esrv'),
    name: input.name.trim(),
    host: input.host.trim(),
    port: Math.max(1, Math.min(65535, Number(input.port || 22))),
    user: (input.user || 'infrahq').trim(),
    provider: input.provider || 'hetzner',
    region: (input.region || 'fsn1').trim(),
    projectPath: (input.projectPath || `/srv/${proj.slug}`).trim().replace(/\/+$/, ''),
    phpVersion: (input.phpVersion || '8.4').trim(),
    receivesCodeDeployments: input.receivesCodeDeployments !== false,
    restartFpm: input.restartFpm !== false,
    pantryManaged: input.pantryManaged !== false,
    connectionStatus: 'pending',
  }
  proj.servers.push(srv)
  proj.updatedAt = new Date().toISOString()
  envoyerProjectsStore.set(proj.id, proj)
  return srv
}

export function removeEnvoyerServer(projectId: string, serverId: string, teamId: string): boolean {
  const proj = getEnvoyerProject(projectId, teamId)
  if (!proj)
    return false
  const prev = proj.servers.length
  proj.servers = proj.servers.filter(s => s.id !== serverId)
  if (proj.servers.length < prev) {
    proj.updatedAt = new Date().toISOString()
    envoyerProjectsStore.set(proj.id, proj)
    return true
  }
  return false
}

export function addEnvoyerLinkedFolder(
  projectId: string,
  input: { from: string, to: string, kind?: 'folder' | 'file' },
  teamId: string,
): EnvoyerLinkedFolder | null {
  const proj = getEnvoyerProject(projectId, teamId)
  if (!proj)
    return null
  const rec: EnvoyerLinkedFolder = {
    id: generateId('lnk'),
    from: input.from.trim().replace(/^\/+/, ''),
    to: input.to.trim().replace(/^\/+/, ''),
    kind: input.kind === 'file' ? 'file' : 'folder',
  }
  proj.linkedFolders.push(rec)
  proj.updatedAt = new Date().toISOString()
  envoyerProjectsStore.set(proj.id, proj)
  return rec
}

export function removeEnvoyerLinkedFolder(projectId: string, linkId: string, teamId: string): boolean {
  const proj = getEnvoyerProject(projectId, teamId)
  if (!proj)
    return false
  const prev = proj.linkedFolders.length
  proj.linkedFolders = proj.linkedFolders.filter(l => l.id !== linkId)
  if (proj.linkedFolders.length < prev) {
    proj.updatedAt = new Date().toISOString()
    envoyerProjectsStore.set(proj.id, proj)
    return true
  }
  return false
}

export function addEnvoyerDeploymentHook(
  projectId: string,
  input: {
    name: string
    stage: EnvoyerStage
    timing: EnvoyerHookTiming
    script: string
    runAs?: string
    serverIds?: string[]
    continueOnError?: boolean
  },
  ctx: AuthContext,
): EnvoyerDeploymentHook | null {
  const proj = getEnvoyerProject(projectId, ctx.teamId)
  if (!proj)
    return null
  const hook: EnvoyerDeploymentHook = {
    id: generateId('hook'),
    name: input.name.trim() || `${input.timing} ${input.stage}`,
    stage: input.stage,
    timing: input.timing,
    runAs: (input.runAs || 'infrahq').trim(),
    script: input.script.trim(),
    serverIds: Array.isArray(input.serverIds) ? input.serverIds.map(String).filter(Boolean) : [],
    continueOnError: Boolean(input.continueOnError),
    order: proj.hooks.length + 1,
    createdAt: new Date().toISOString(),
  }
  proj.hooks.push(hook)
  proj.updatedAt = new Date().toISOString()
  envoyerProjectsStore.set(proj.id, proj)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'envoyer.hook_created',
    targetType: 'envoyer_hook',
    targetId: hook.id,
    metadata: { projectId: proj.id, stage: hook.stage, timing: hook.timing },
  })
  return hook
}

export function deleteEnvoyerDeploymentHook(projectId: string, hookId: string, teamId: string): boolean {
  const proj = getEnvoyerProject(projectId, teamId)
  if (!proj)
    return false
  const prev = proj.hooks.length
  proj.hooks = proj.hooks.filter(h => h.id !== hookId)
  if (proj.hooks.length < prev) {
    proj.updatedAt = new Date().toISOString()
    envoyerProjectsStore.set(proj.id, proj)
    return true
  }
  return false
}

export function createEnvoyerHeartbeat(
  projectId: string,
  input: { name: string, intervalMinutes?: EnvoyerHeartbeatInterval, graceMinutes?: number },
  ctx: AuthContext,
): EnvoyerHeartbeat | null {
  const proj = getEnvoyerProject(projectId, ctx.teamId)
  if (!proj)
    return null
  const token = generateOpaqueToken('hb')
  const hb: EnvoyerHeartbeat = {
    id: generateId('hb'),
    name: input.name.trim() || 'Cron Monitor',
    token,
    intervalMinutes: input.intervalMinutes || 60,
    graceMinutes: Math.max(1, Math.min(120, Number(input.graceMinutes || 5))),
    status: 'never-checked-in',
    totalPings: 0,
    createdAt: new Date().toISOString(),
  }
  proj.heartbeats.push(hb)
  proj.updatedAt = new Date().toISOString()
  envoyerProjectsStore.set(proj.id, proj)
  envoyerHeartbeatIndex.set(token, { projectId: proj.id, heartbeatId: hb.id, teamId: ctx.teamId })
  return hb
}

export function pingEnvoyerHeartbeat(token: string): { ok: true, heartbeat: EnvoyerHeartbeat, projectId: string } | { ok: false } {
  const ref = envoyerHeartbeatIndex.get(token)
  if (!ref)
    return { ok: false }
  const proj = envoyerProjectsStore.get(ref.projectId)
  if (!proj)
    return { ok: false }
  const hb = proj.heartbeats.find(h => h.id === ref.heartbeatId)
  if (!hb)
    return { ok: false }
  hb.status = 'healthy'
  hb.lastCheckInAt = new Date().toISOString()
  hb.totalPings += 1
  proj.updatedAt = hb.lastCheckInAt
  envoyerProjectsStore.set(proj.id, proj)
  return { ok: true, heartbeat: hb, projectId: proj.id }
}

export function evaluateEnvoyerHeartbeats(projectId: string, teamId: string, nowMs = Date.now()): EnvoyerHeartbeat[] {
  const proj = getEnvoyerProject(projectId, teamId)
  if (!proj)
    return []
  let changed = false
  for (const hb of proj.heartbeats) {
    if (!hb.lastCheckInAt)
      continue
    const maxAgeMs = (hb.intervalMinutes + hb.graceMinutes) * 60_000
    const overdue = (nowMs - Date.parse(hb.lastCheckInAt)) > maxAgeMs
    const nextStatus = overdue ? 'missing' : 'healthy'
    if (hb.status !== nextStatus) {
      hb.status = nextStatus
      changed = true
    }
  }
  if (changed)
    envoyerProjectsStore.set(proj.id, proj)
  return proj.heartbeats
}

export function updateEnvoyerEncryptedEnv(
  projectId: string,
  dotenvContent: string,
  syncServerIds: string[],
  ctx: AuthContext,
): { ok: true, syncedCount: number, savedFor: number, updatedAt: string } | { ok: false, error: string } {
  const proj = getEnvoyerProject(projectId, ctx.teamId)
  if (!proj)
    return { ok: false, error: 'Project not found' }
  proj.encryptedEnv = encryptString(dotenvContent)
  const targets = proj.servers.filter(s => syncServerIds.length ? syncServerIds.includes(s.id) : s.receivesCodeDeployments)
  // Saved here, and on no server yet.
  proj.envSyncedServerIds = []
  proj.envUpdatedAt = new Date().toISOString()
  proj.updatedAt = proj.envUpdatedAt
  envoyerProjectsStore.set(proj.id, proj)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'envoyer.env_saved',
    targetType: 'envoyer_project',
    targetId: proj.id,
    metadata: { servers: targets.length },
  })
  return { ok: true, syncedCount: 0, savedFor: targets.length, updatedAt: proj.envUpdatedAt }
}

export function readEnvoyerDecryptedEnv(projectId: string, teamId: string): string | null {
  const proj = getEnvoyerProject(projectId, teamId)
  if (!proj)
    return null
  return proj.encryptedEnv ? decryptString(proj.encryptedEnv) : ''
}

/** Requests the project's health address from here, the one place InfraHQ can look from. */
export async function runEnvoyerHealthCheck(
  projectId: string,
  teamId: string,
  fetchImpl?: FetchLike,
): Promise<{ ok: boolean, status: 'healthy' | 'unhealthy' | 'unconfigured', regions: EnvoyerHealthCheckRegion[], error?: string }> {
  const proj = getEnvoyerProject(projectId, teamId)
  if (!proj || !proj.healthCheckUrl)
    return { ok: false, status: 'unconfigured', regions: [] }

  const started = performance.now()
  let statusCode = 0
  let error: string | undefined
  try {
    const res = await safeExternalFetch(proj.healthCheckUrl, {}, fetchImpl ? { fetchImpl, skipDnsInCustomFetch: true } : {})
    statusCode = res.status
    await res.body?.cancel()
  }
  catch (err) {
    error = err instanceof Error ? err.message : 'No answer'
  }
  const status = statusCode >= 200 && statusCode < 400 ? 'healthy' : 'unhealthy'
  const checkedAt = new Date().toISOString()
  // Read again: someone may have changed the project while the answer was awaited.
  const current = getEnvoyerProject(proj.id, teamId)
  const regions = [{ region: 'infrahq', label: 'This InfraHQ server', status, statusCode, latencyMs: Math.round(performance.now() - started), checkedAt } as const]
  if (current)
    envoyerProjectsStore.set(current.id, { ...current, healthCheckRegions: [...regions], healthCheckStatus: status, updatedAt: checkedAt })
  return { ok: status === 'healthy', status, regions: [...regions], error }
}

/**
 * Generates the exact zero-downtime atomic shell blueprint for any Envoyer server.
 */
export function buildEnvoyerReleasePlanScript(proj: EnvoyerProjectRecord, server: EnvoyerServerConfig, releaseId: string, commitSha: string): string {
  const base = server.projectPath
  const rel = `${base}/releases/${releaseId}`
  const linkLines = proj.linkedFolders.map((l) => {
    const target = q(`${base}/shared/${l.to}`)
    const linkPath = q(`${rel}/${l.from}`)
    return l.kind === 'folder'
      ? `mkdir -p ${target} "$(dirname ${linkPath})" && rm -rf ${linkPath} && ln -sfn ${target} ${linkPath}`
      : `mkdir -p "$(dirname ${linkPath})" && touch ${target} && ln -sfn ${target} ${linkPath}`
  })

  return [
    '#!/usr/bin/env bash',
    `# InfraHQ zero-downtime release (${oneLine(proj.name)} -> ${oneLine(server.name)})`,
    'set -euo pipefail',
    `mkdir -p ${q(`${base}/releases`)} ${q(`${base}/shared`)}`,
    `git clone --branch ${q(proj.branch)} ${q(`https://github.com/${proj.repository}.git`)} ${q(rel)}`,
    `cd ${q(rel)}`,
    // Stopping here beats putting a different commit live than the one asked for.
    `git checkout ${q(commitSha)}`,
    ...linkLines,
    installCommand(proj),
    `ln -sfn ${q(rel)} ${q(`${base}/current.next`)} && mv -Tf ${q(`${base}/current.next`)} ${q(`${base}/current`)}`,
    server.restartFpm ? 'pantry restart php-fpm || true' : '# FPM restart skipped',
    `ls -1dt ${q(`${base}/releases`)}/* | tail -n +${proj.retainReleases + 1} | xargs -r rm -rf`,
  ].join('\n')
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ')
}

function installCommand(proj: EnvoyerProjectRecord): string {
  if (proj.framework === 'laravel' || proj.framework === 'wordpress')
    return 'pantry install && composer install --no-dev --prefer-dist --optimize-autoloader --no-interaction'
  if (proj.framework === 'rails')
    return 'pantry install && bundle install --jobs 4 --retry 3 && bin/rails assets:precompile'
  return 'pantry install && bun install --frozen-lockfile && bun run build'
}

type EnvoyerDeployResult = { ok: true, deployment: EnvoyerDeploymentRecord } | { ok: false, status: number, error: string }

/** One step of a plan. InfraHQ has no connection to these servers, so it is written down and not run. */
function plannedStep(server: EnvoyerServerConfig, step: Pick<EnvoyerStepExecution, 'name' | 'stage' | 'timing' | 'command'>, at: string): EnvoyerStepExecution {
  return {
    ...step,
    id: generateId('estep'),
    serverId: server.id,
    serverName: server.name,
    status: 'skipped',
    exitCode: 0,
    output: `[${server.name}] Would run: ${step.command}`,
    durationMs: 0,
    startedAt: at,
    finishedAt: at,
  }
}

/**
 * Records a release and the exact steps it takes on every server that receives
 * code: the hooks around each stage, in order, on the servers each hook names.
 */
export async function triggerEnvoyerZeroDowntimeDeploy(
  projectId: string,
  input: { branch?: string, commitSha?: string, commitMessage?: string },
  ctx: AuthContext,
): Promise<EnvoyerDeployResult> {
  const proj = getEnvoyerProject(projectId, ctx.teamId)
  if (!proj)
    return { ok: false, status: 404, error: `Envoyer project not found: ${projectId}` }
  const servers = proj.servers.filter(s => s.receivesCodeDeployments)
  if (servers.length === 0)
    return { ok: false, status: 422, error: 'Add a server that receives code before deploying.' }

  const at = new Date().toISOString()
  const releaseId = nextReleaseId(proj.id, ctx.teamId)
  const branch = (input.branch || proj.branch || 'main').trim()
  const commitSha = (input.commitSha || '').trim()
  const steps: EnvoyerStepExecution[] = []

  const hooks = (stage: EnvoyerStage, timing: EnvoyerHookTiming) => {
    const matched = proj.hooks.filter(h => h.stage === stage && h.timing === timing).sort((a, b) => a.order - b.order)
    for (const hook of matched) {
      for (const server of servers.filter(s => !hook.serverIds.length || hook.serverIds.includes(s.id))) {
        const command = interpolateEnvoyerVariables(hook.script, {
          release: `${server.projectPath}/releases/${releaseId}`,
          project: server.projectPath,
          branch,
          sha: commitSha,
          time: releaseId,
        })
        steps.push(plannedStep(server, { name: `${timing === 'before' ? 'Before' : 'After'} ${stage}: ${hook.name}`, stage, timing, command }, at))
      }
    }
  }

  const stages: Array<{ stage: EnvoyerStage, name: string, command: (s: EnvoyerServerConfig) => string }> = [
    { stage: 'clone', name: 'Clone New Release & Link Shared Folders', command: s => `git clone -b ${branch} ${proj.repository} ${s.projectPath}/releases/${releaseId}` },
    { stage: 'install', name: 'Install Dependencies', command: () => installCommand(proj) },
    { stage: 'activate', name: 'Activate New Release (Atomic Symlink Swap)', command: s => `ln -sfn ${s.projectPath}/releases/${releaseId} ${s.projectPath}/current${s.restartFpm ? ' && pantry restart php-fpm' : ''}` },
    { stage: 'purge', name: `Purge Old Releases (Retain Last ${proj.retainReleases})`, command: s => `ls -1dt ${s.projectPath}/releases/* | tail -n +${proj.retainReleases + 1} | xargs -r rm -rf` },
  ]
  for (const { stage, name, command } of stages) {
    hooks(stage, 'before')
    for (const server of servers)
      steps.push(plannedStep(server, { name, stage, timing: 'core', command: command(server) }, at))
    hooks(stage, 'after')
  }

  envoyerProjectsStore.set(proj.id, { ...proj, previousReleaseId: proj.currentReleaseId, currentReleaseId: releaseId, updatedAt: at })
  return record(ctx, 'envoyer.deploy_recorded', {
    projectId: proj.id,
    releaseId,
    branch,
    commitSha,
    commitMessage: (input.commitMessage || `Release ${releaseId}`).trim(),
    kind: 'deploy',
    activeSymlinkPath: `${servers[0]!.projectPath}/releases/${releaseId}`,
    steps,
  }, at)
}

/** Releases are named after the second they were made, so two in one second must not share a name. */
function nextReleaseId(projectId: string, teamId: string): string {
  const taken = new Set(listEnvoyerDeployments(projectId, teamId).map(d => d.releaseId))
  for (let at = Date.now(); ; at += 1000) {
    const id = new Date(at).toISOString().replace(/\D/g, '').slice(0, 14)
    if (!taken.has(id))
      return id
  }
}

function record(
  ctx: AuthContext,
  action: string,
  fields: Omit<EnvoyerDeploymentRecord, 'id' | 'teamId' | 'triggeredBy' | 'status' | 'healthCheckPassed' | 'simulated' | 'durationMs' | 'startedAt' | 'finishedAt'>,
  at: string,
): EnvoyerDeployResult {
  const deployment: EnvoyerDeploymentRecord = {
    ...fields,
    id: generateId(fields.kind === 'rollback' ? 'erlb' : 'edep'),
    teamId: ctx.teamId,
    triggeredBy: ctx.actorEmail,
    status: 'finished',
    healthCheckPassed: null,
    simulated: true,
    durationMs: 0,
    startedAt: at,
    finishedAt: at,
  }
  envoyerDeploymentsStore.set(deployment.id, deployment)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action,
    targetType: 'envoyer_deployment',
    targetId: deployment.id,
    metadata: { projectId: fields.projectId, releaseId: fields.releaseId, simulated: true },
  })
  return { ok: true, deployment }
}

/** Points the project back at a release it has made, by deployment or release id. */
export async function rollbackEnvoyerToRelease(
  projectId: string,
  targetReleaseOrDeploymentId: string,
  ctx: AuthContext,
): Promise<EnvoyerDeployResult> {
  const proj = getEnvoyerProject(projectId, ctx.teamId)
  if (!proj)
    return { ok: false, status: 404, error: 'Project not found' }
  const target = listEnvoyerDeployments(proj.id, ctx.teamId)
    .find(d => d.id === targetReleaseOrDeploymentId || d.releaseId === targetReleaseOrDeploymentId)
  if (!target)
    return { ok: false, status: 404, error: 'That release is not one of this project\'s.' }
  if (target.releaseId === proj.currentReleaseId)
    return { ok: false, status: 409, error: 'That release is already the current one.' }
  const servers = proj.servers.filter(s => s.receivesCodeDeployments)
  if (servers.length === 0)
    return { ok: false, status: 422, error: 'Add a server that receives code before rolling back.' }

  const at = new Date().toISOString()
  const steps = servers.map(server => plannedStep(server, {
    name: `Atomic Symlink Rollback -> releases/${target.releaseId}`,
    stage: 'activate',
    timing: 'core',
    command: `ln -sfn ${server.projectPath}/releases/${target.releaseId} ${server.projectPath}/current${server.restartFpm ? ' && pantry restart php-fpm' : ''}`,
  }, at))
  envoyerProjectsStore.set(proj.id, { ...proj, previousReleaseId: proj.currentReleaseId, currentReleaseId: target.releaseId, updatedAt: at })
  return record(ctx, 'envoyer.rollback_recorded', {
    projectId: proj.id,
    releaseId: target.releaseId,
    branch: target.branch,
    commitSha: target.commitSha,
    commitMessage: `Rollback to release ${target.releaseId}`,
    kind: 'rollback',
    rollbackFromReleaseId: proj.currentReleaseId,
    activeSymlinkPath: `${servers[0]!.projectPath}/releases/${target.releaseId}`,
    steps,
  }, at)
}

export function listEnvoyerDeployments(projectId: string, teamId: string): EnvoyerDeploymentRecord[] {
  return envoyerDeploymentsStore.values()
    .filter(d => d.teamId === teamId && (!projectId || d.projectId === projectId))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
}

export function getEnvoyerDeployment(deploymentId: string, teamId: string): EnvoyerDeploymentRecord | null {
  const d = envoyerDeploymentsStore.get(deploymentId)
  return d && d.teamId === teamId ? d : null
}

export async function triggerEnvoyerDeployByWebhookToken(
  token: string,
  payload: { branch?: string, commitSha?: string, commitMessage?: string },
) {
  const ref = envoyerDeployTokenIndex.get(token)
  if (!ref)
    return { ok: false as const, status: 404, error: 'Invalid deployment webhook token' }
  const proj = envoyerProjectsStore.get(ref.projectId)
  if (!proj || !proj.pushToDeploy)
    return { ok: false as const, status: 403, error: 'Push-to-deploy is disabled for this project' }
  if (payload.branch && payload.branch !== proj.branch)
    return { ok: false as const, status: 409, error: `This project deploys ${proj.branch}, not ${payload.branch}.` }

  return await triggerEnvoyerZeroDowntimeDeploy(proj.id, payload, {
    authenticated: true,
    userId: 'webhook:envoyer',
    actorEmail: 'webhook@envoyer.infrahq.org',
    teamId: ref.teamId,
    role: 'operator',
    authMethod: 'api-token',
    scopes: ['*'],
  })
}
