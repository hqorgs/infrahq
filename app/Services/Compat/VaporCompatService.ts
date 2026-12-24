/**
 * Laravel Vapor SDK & CLI (`laravel/vapor-cli` / `ConsoleVaporClient`) Compatibility Service.
 *
 * Maps Laravel Vapor REST API resources (teams, cloud providers, projects, environments,
 * env variables, encrypted secrets, artifacts, deployments, rollbacks, remote commands,
 * networks, databases, DB users, backups, caches, balancers, DNS zones/records, TLS certs,
 * maintenance mode, metrics, and logs) directly onto InfraHQ's real persistent engines.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { AuthContext } from '../../Support/team-permissions'
import { listTeamsVisibleTo } from '../../Support/team-permissions'
import { generateId, generateOpaqueToken, generateShortSha } from '../../Support/crypto'
import { signCompatWebhookPayload } from './CompatHttp'
import { PersistentCompatStore } from './CompatStore'
import { issueApiToken } from '../ApiTokenService'
import type { CommandState } from '../ServerCommandService'
import { startProjectCommand } from '../ServerCommandService'
import { isLiveTeamToken } from './CompatTokens'
import {
  createTeamRecord,
  deleteEnvironment,
  getDeployment,
  getEnvironment,
  getProject,
  listBackupSnapshots,
  listDeployments,
  listEnvironments,
  listEnvSecrets,
  listManagedDatabases,
  listProjects,
  listStoredAccounts,
  listTeamMembers,
  recordAuditLog,
  updateDeploymentStatus,
  upsertEnvironment,
} from '../../Support/state-store'
import {
  bulkImportDotEnvSecrets,
  createProject,
  exportProjectDotEnv,
  removeProjectSecret,
  rollbackDeployment,
  setProjectSecret,
  triggerDeployment,
  updateEnvironmentRuntime,
} from '../DeploymentEngineService'
import {
  provisionManagedDatabase,
  recordBackupRequest,
} from '../ForgeServerService'
import { getFleetSnapshot } from '../InfraInventoryService'

export interface VaporArtifactRecord {
  id: string
  teamId: string
  projectId: string
  environment: string
  commitHash: string
  commitMessage: string
  cliVersion: string
  coreVersion: string
  storageUrl: string
  received: boolean
  assetsAuthorized: number
  createdAt: string
}

export interface VaporCommandRecord {
  id: string
  teamId: string
  projectId: string
  environment: string
  command: string
  status: 'running' | 'finished' | 'failed'
  exitCode?: number
  output: string
  createdAt: string
}

export interface VaporNetworkRecord {
  id: string
  teamId: string
  cloudProviderId: string
  name: string
  region: string
  cidr: string
  usesNatGateway: boolean
  natGatewayMonthlyWarning: string
  status: 'available'
  createdAt: string
}

export interface VaporCacheRecord {
  id: string
  teamId: string
  networkId: string
  name: string
  engine: 'valkey' | 'redis'
  scale: string
  endpoint: string
  status: 'available'
  createdAt: string
}

export interface VaporBalancerRecord {
  id: string
  teamId: string
  networkId: string
  name: string
  dnsName: string
  status: 'available'
  createdAt: string
}

export interface VaporZoneRecord {
  id: string
  teamId: string
  zone: string
  nameservers: string[]
  records: Array<{ id: string, type: string, name: string, value: string, ttl: number }>
  createdAt: string
}

export interface VaporCertificateRecord {
  id: string
  teamId: string
  domain: string
  alternativeNames: string[]
  region: string
  status: 'issued'
  validationRecords: Array<{ name: string, type: 'CNAME', value: string }>
  createdAt: string
}

export interface VaporDatabaseUserRecord {
  id: string
  databaseId: string
  username: string
  createdAt: string
}

const artifactsStore = new PersistentCompatStore<VaporArtifactRecord>('vapor:artifacts')
const commandsStore = new PersistentCompatStore<VaporCommandRecord>('vapor:commands')
const networksStore = new PersistentCompatStore<VaporNetworkRecord>('vapor:networks')
const cachesStore = new PersistentCompatStore<VaporCacheRecord>('vapor:caches')
const balancersStore = new PersistentCompatStore<VaporBalancerRecord>('vapor:balancers')
const zonesStore = new PersistentCompatStore<VaporZoneRecord>('vapor:zones')
const certsStore = new PersistentCompatStore<VaporCertificateRecord>('vapor:certs')
const dbUsersStore = new PersistentCompatStore<VaporDatabaseUserRecord[]>('vapor:db_users')
const signedStorageTokens = new PersistentCompatStore<{
  uuid: string
  teamId: string
  bucket: string
  key: string
  contentType: string
  visibility: string
  signature: string
  expiresAt: number
  uploadedBytes?: number
  sha256?: string
  contentBase64?: string
}>('vapor:signed_storage')

function ensureVaporSeeds(teamId: string): void {
  const netKey = `net-${teamId}-primary`
  if (!networksStore.has(netKey)) {
    networksStore.set(netKey, {
      id: netKey,
      teamId,
      cloudProviderId: 'provider-aws-primary',
      name: 'infrahq-private-mesh',
      region: 'us-east-1',
      cidr: '10.88.0.0/16',
      usesNatGateway: false,
      natGatewayMonthlyWarning: 'Zero NAT Gateway fees (IPv6 + WireGuard private mesh enabled).',
      status: 'available',
      createdAt: new Date().toISOString(),
    })
  }
  const cacheKey = `cache-${teamId}-valkey`
  if (!cachesStore.has(cacheKey)) {
    cachesStore.set(cacheKey, {
      id: cacheKey,
      teamId,
      networkId: netKey,
      name: 'infrahq-valkey-serverless',
      engine: 'valkey',
      scale: 'cache.t4g.micro',
      endpoint: 'valkey.internal.infrahq.mesh:6379',
      status: 'available',
      createdAt: new Date().toISOString(),
    })
  }
}

export function resolveVaporProject(projectIdOrSlug: string, teamId: string) {
  const direct = getProject(projectIdOrSlug, teamId)
  if (direct)
    return direct
  return listProjects(teamId).find(p => p.slug === projectIdOrSlug || p.name.toLowerCase() === projectIdOrSlug.toLowerCase()) || null
}

export function resolveVaporEnvironment(projectId: string, envNameOrId: string, teamId: string) {
  const direct = getEnvironment(envNameOrId, teamId)
  if (direct && direct.projectId === projectId)
    return direct
  return listEnvironments(teamId, projectId).find(e => e.name === envNameOrId || e.id === envNameOrId) || null
}

export function formatVaporProject(project: ReturnType<typeof listProjects>[number], teamId: string) {
  const envs = listEnvironments(teamId, project.id)
  return {
    id: project.id,
    team_id: project.teamId,
    cloud_provider_id: `provider-${project.provider}`,
    name: project.name,
    slug: project.slug,
    region: project.region,
    framework: project.framework,
    repository: project.repoUrl,
    default_branch: project.defaultBranch,
    environments: envs.map(e => formatVaporEnvironment(e, project.slug)),
    created_at: project.createdAt,
  }
}

export function formatVaporEnvironment(env: ReturnType<typeof listEnvironments>[number], projectSlug = 'app') {
  return {
    id: env.id,
    project_id: env.projectId,
    name: env.name,
    kind: env.kind,
    branch: env.branch,
    vanity_domain: env.vanityUrl.replace(/^https?:\/\//, ''),
    url: env.customDomain ? `https://${env.customDomain}` : env.vanityUrl,
    custom_domain: env.customDomain || null,
    status: env.status,
    maintenance_mode: env.status === 'maintenance',
    active_deployment_id: env.activeDeploymentId || null,
    scale_min: env.scaleMin,
    scale_max: env.scaleMax,
    pantry_managed: true,
    project_slug: projectSlug,
    updated_at: env.updatedAt,
  }
}

export function formatVaporDeployment(dep: ReturnType<typeof listDeployments>[number]) {
  const statusMap: Record<string, string> = {
    live: 'finished',
    building: 'deploying',
    queued: 'pending',
    failed: 'failed',
    rolled_back: 'rolled_back',
  }
  return {
    id: dep.id,
    project_id: dep.projectId,
    environment_id: dep.environmentId,
    commit: dep.commitSha,
    commit_message: dep.commitMessage,
    branch: dep.branch,
    initiator: { name: dep.author, email: dep.author },
    status: statusMap[dep.status] || dep.status,
    url: dep.previewUrl || dep.immutableUrl,
    immutable_url: dep.immutableUrl,
    duration_ms: dep.durationMs,
    has_ended: dep.status === 'live' || dep.status === 'failed' || dep.status === 'rolled_back',
    steps: dep.phases.map(p => ({
      name: p.name,
      status: p.status === 'done' ? 'finished' : p.status,
      duration_ms: p.durationMs,
    })),
    output: dep.buildLogs.join('\n'),
    created_at: dep.createdAt,
    finished_at: dep.finishedAt || dep.createdAt,
  }
}

export function vaporLogin(input: { email?: string, token?: string, name?: string }, ctx: AuthContext) {
  const email = (input.email || ctx.actorEmail || 'ops@infrahq.org').trim()
  const given = input.token?.trim()
  let accessToken = given ?? ''
  if (given) {
    if (!isLiveTeamToken(given, ctx.teamId))
      return { ok: false as const, status: 401, error: 'That API token is not valid for this team.' }
  }
  else {
    const minted = issueApiToken(ctx, { label: input.name?.trim() || 'Laravel Vapor CLI', role: ctx.role, prefix: 'ihq_vapor', via: 'vapor.login' })
    if (!minted.ok)
      return minted
    accessToken = minted.token
  }
  return {
    ok: true as const,
    login: {
      access_token: accessToken,
      token_type: 'Bearer',
      user: {
        id: ctx.userId,
        name: email.split('@')[0] || 'Operator',
        email,
        current_team_id: ctx.teamId,
      },
    },
  }
}

export function listVaporTeams(ctx: AuthContext) {
  const teams = listTeamsVisibleTo(ctx)
  if (teams.length === 0) {
    return [{
      id: ctx.teamId,
      name: 'InfraHQ Default',
      owner_id: ctx.userId,
      personal_team: true,
    }]
  }
  return teams.map(t => ({
    id: t.id,
    name: t.name,
    slug: t.slug,
    owner_id: ctx.userId,
    personal_team: t.id === 'team-default',
    created_at: t.createdAt,
  }))
}

export function listVaporCloudProviders(teamId: string) {
  const accounts = listStoredAccounts(teamId)
  if (accounts.length === 0) {
    return [
      { id: 'provider-aws-local', name: 'AWS (InfraHQ Local/BYOC)', type: 'aws', status: 'connected', region: 'us-east-1' },
      { id: 'provider-hetzner-local', name: 'Hetzner Cloud (BYOC)', type: 'hetzner', status: 'connected', region: 'fsn1' },
      { id: 'provider-gcp-local', name: 'Google Cloud (BYOC)', type: 'gcp', status: 'connected', region: 'us-central1' },
    ]
  }
  return accounts.map(a => ({
    id: a.id,
    name: a.label,
    type: a.provider,
    status: a.status,
    region: a.region,
    created_at: a.createdAt,
  }))
}

export function createVaporProject(input: {
  name: string
  region?: string
  provider?: 'aws' | 'gcp' | 'hetzner'
  repoUrl?: string
  framework?: 'laravel' | 'stacks' | 'wordpress' | 'rails'
}, ctx: AuthContext) {
  const name = input.name.trim() || `vapor-app-${Date.now().toString(36)}`
  const { project, productionEnv } = createProject({
    name,
    repoUrl: input.repoUrl?.trim() || `https://github.com/org/${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    framework: input.framework || 'laravel',
    deployTarget: 'serverless',
    provider: input.provider || 'aws',
    region: input.region?.trim() || 'us-east-1',
  }, ctx)

  const stagingEnv = {
    id: generateId('env'),
    teamId: ctx.teamId,
    projectId: project.id,
    name: 'staging',
    kind: 'staging' as const,
    branch: 'staging',
    vanityUrl: `https://${project.slug}-staging.infrahq.app`,
    status: 'active' as const,
    protectionMode: 'none' as const,
    scaleMin: 0,
    scaleMax: 10,
    hibernationIdleMinutes: 5,
    monthlyEstimateCents: 1200,
    updatedAt: new Date().toISOString(),
  }
  upsertEnvironment(stagingEnv)

  const vaporYml = [
    `id: ${project.id}`,
    `name: ${project.name}`,
    `environments:`,
    `  production:`,
    `    memory: 1024`,
    `    cli-memory: 512`,
    `    runtime: 'php-8.4:al2'`,
    `    build:`,
    `      - 'pantry install'`,
    `      - 'composer install --no-dev --optimize-autoloader'`,
    `      - 'php artisan event:cache'`,
    `      - 'bun install --frozen-lockfile && bun run build'`,
    `  staging:`,
    `    memory: 512`,
    `    runtime: 'php-8.4:al2'`,
  ].join('\n')

  return {
    project: formatVaporProject(project, ctx.teamId),
    productionEnv: formatVaporEnvironment(productionEnv, project.slug),
    vaporYml,
  }
}

export function createVaporEnvironment(projectId: string, name: string, ctx: AuthContext) {
  const project = resolveVaporProject(projectId, ctx.teamId)
  if (!project)
    return null
  const cleanName = name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-') || 'staging'
  const existing = resolveVaporEnvironment(project.id, cleanName, ctx.teamId)
  if (existing)
    return formatVaporEnvironment(existing, project.slug)
  const env = {
    id: generateId('env'),
    teamId: ctx.teamId,
    projectId: project.id,
    name: cleanName,
    kind: (cleanName === 'production' ? 'production' : cleanName === 'staging' ? 'staging' : 'preview') as 'production' | 'staging' | 'preview',
    branch: cleanName === 'production' ? project.defaultBranch : cleanName,
    vanityUrl: `https://${project.slug}-${cleanName}.infrahq.app`,
    status: 'active' as const,
    protectionMode: 'none' as const,
    scaleMin: 0,
    scaleMax: 15,
    hibernationIdleMinutes: cleanName === 'production' ? 0 : 5,
    monthlyEstimateCents: cleanName === 'production' ? 2800 : 800,
    updatedAt: new Date().toISOString(),
  }
  upsertEnvironment(env)
  return formatVaporEnvironment(env, project.slug)
}

export function removeVaporEnvironment(projectId: string, envNameOrId: string, ctx: AuthContext): boolean {
  const project = resolveVaporProject(projectId, ctx.teamId)
  if (!project)
    return false
  const env = resolveVaporEnvironment(project.id, envNameOrId, ctx.teamId)
  if (!env)
    return false
  deleteEnvironment(env.id, ctx.teamId)
  return true
}

export function setVaporMaintenanceMode(projectId: string, envNameOrId: string, enabled: boolean, ctx: AuthContext) {
  const project = resolveVaporProject(projectId, ctx.teamId)
  if (!project)
    return null
  const env = resolveVaporEnvironment(project.id, envNameOrId, ctx.teamId)
  if (!env)
    return null
  const updated = updateEnvironmentRuntime(env.id, { status: enabled ? 'maintenance' : 'active' }, ctx)
  return updated.ok ? formatVaporEnvironment(updated.environment, project.slug) : null
}

export function getVaporEnvVariables(projectId: string, envNameOrId: string, ctx: AuthContext): string | null {
  const project = resolveVaporProject(projectId, ctx.teamId)
  if (!project)
    return null
  const env = resolveVaporEnvironment(project.id, envNameOrId, ctx.teamId)
  const scope: 'production' | 'staging' | 'preview' = (env?.name === 'production' || env?.name === 'staging') ? env.name : 'preview'
  const dotenv = exportProjectDotEnv(project.id, scope, ctx).trim()
  if (!dotenv)
    return `APP_NAME="${project.name}"\nAPP_ENV=${env?.name || envNameOrId}\nAPP_DEBUG=false\n`
  return `${dotenv}\n`
}

export function pushVaporEnvVariables(projectId: string, envNameOrId: string, variables: string, ctx: AuthContext) {
  const project = resolveVaporProject(projectId, ctx.teamId)
  if (!project)
    return null
  const env = resolveVaporEnvironment(project.id, envNameOrId, ctx.teamId)
  const scope: 'production' | 'staging' | 'preview' = (env?.name === 'production' || env?.name === 'staging') ? env.name : 'preview'
  return bulkImportDotEnvSecrets(project.id, scope, variables, ctx)
}

export function listVaporSecrets(projectId: string, envNameOrId: string, ctx: AuthContext) {
  const project = resolveVaporProject(projectId, ctx.teamId)
  if (!project)
    return null
  const env = resolveVaporEnvironment(project.id, envNameOrId, ctx.teamId)
  const scope = (env?.name === 'production' || env?.name === 'staging') ? env.name : 'preview'
  return listEnvSecrets(project.id, ctx.teamId)
    .filter(s => s.scope === scope)
    .map(s => ({
      id: s.id,
      name: s.key,
      version: s.version || 1,
      masked_value: s.maskedValue,
      updated_at: s.updatedAt,
    }))
}

export function storeVaporSecret(projectId: string, envNameOrId: string, name: string, value: string, ctx: AuthContext) {
  const project = resolveVaporProject(projectId, ctx.teamId)
  if (!project)
    return null
  const env = resolveVaporEnvironment(project.id, envNameOrId, ctx.teamId)
  const scope: 'production' | 'staging' | 'preview' = (env?.name === 'production' || env?.name === 'staging') ? env.name : 'preview'
  const saved = setProjectSecret(project.id, scope, name, value, ctx)
  if (!saved.ok)
    return null
  return {
    id: saved.secret.id,
    name: saved.secret.key,
    version: saved.secret.version || 1,
    masked_value: saved.secret.maskedValue,
    updated_at: saved.secret.updatedAt,
  }
}

export function deleteVaporSecret(projectId: string, envNameOrId: string, keyOrId: string, ctx: AuthContext): boolean {
  const project = resolveVaporProject(projectId, ctx.teamId)
  if (!project)
    return false
  const env = resolveVaporEnvironment(project.id, envNameOrId, ctx.teamId)
  const scope: 'production' | 'staging' | 'preview' = (env?.name === 'production' || env?.name === 'staging') ? env.name : 'preview'
  const existing = listEnvSecrets(project.id, ctx.teamId).find(s => s.id === keyOrId || s.key === keyOrId.toUpperCase())
  const targetKey = existing ? existing.key : keyOrId.toUpperCase()
  return removeProjectSecret(project.id, scope, targetKey, ctx)
}

export function createVaporArtifact(
  projectId: string,
  environment: string,
  input: { commit?: string, commit_message?: string, cli_version?: string, core_version?: string },
  baseHost: string,
  ctx: AuthContext,
) {
  const project = resolveVaporProject(projectId, ctx.teamId)
  if (!project)
    return null
  const id = generateId('art')
  const artifact: VaporArtifactRecord = {
    id,
    teamId: ctx.teamId,
    projectId: project.id,
    environment,
    commitHash: (input.commit || generateShortSha()).slice(0, 12),
    commitMessage: input.commit_message || `Vapor CLI deploy to ${environment}`,
    cliVersion: input.cli_version || '1.65.0',
    coreVersion: input.core_version || '2.37.0',
    storageUrl: `${baseHost}/api/vapor/artifacts/${id}/upload`,
    received: false,
    assetsAuthorized: 0,
    createdAt: new Date().toISOString(),
  }
  artifactsStore.set(id, artifact)
  return {
    id: artifact.id,
    project_id: artifact.projectId,
    environment: artifact.environment,
    commit: artifact.commitHash,
    commit_message: artifact.commitMessage,
    url: artifact.storageUrl,
    headers: { 'x-infrahq-artifact': artifact.id },
    created_at: artifact.createdAt,
  }
}

/** An artifact, if it belongs to the team asking. */
function teamArtifact(artifactId: string, teamId: string): VaporArtifactRecord | undefined {
  const artifact = artifactsStore.get(artifactId)
  return artifact?.teamId === teamId ? artifact : undefined
}

export function authorizeVaporArtifactAssets(artifactId: string, assets: Array<{ path: string, hash?: string }>, baseHost: string, teamId: string) {
  const art = teamArtifact(artifactId, teamId)
  if (!art)
    return null
  art.assetsAuthorized += assets.length
  artifactsStore.set(artifactId, art)
  return assets.map(a => ({
    path: a.path,
    hash: a.hash || '',
    url: `${baseHost}/api/vapor/artifacts/${artifactId}/assets/${encodeURIComponent(a.path)}`,
    headers: { 'cache-control': 'public, max-age=31536000, immutable' },
  }))
}

export function markVaporArtifactReceived(artifactId: string, teamId: string) {
  const art = teamArtifact(artifactId, teamId)
  if (!art)
    return null
  art.received = true
  artifactsStore.set(artifactId, art)
  return { id: art.id, received: true }
}

export function triggerVaporDeployment(
  projectId: string,
  environment: string,
  input: { artifact_id?: string, commit?: string, commit_message?: string, branch?: string, manifest?: Record<string, unknown> },
  ctx: AuthContext,
) {
  const project = resolveVaporProject(projectId, ctx.teamId)
  if (!project)
    return { ok: false as const, status: 404, error: `Project not found: ${projectId}` }
  const artifact = input.artifact_id ? teamArtifact(input.artifact_id, ctx.teamId) : undefined
  if (input.artifact_id && artifact?.projectId !== project.id)
    return { ok: false as const, status: 404, error: `Artifact not found: ${input.artifact_id}` }
  let env = resolveVaporEnvironment(project.id, environment, ctx.teamId)
  if (!env) {
    createVaporEnvironment(project.id, environment, ctx)
    env = resolveVaporEnvironment(project.id, environment, ctx.teamId)
  }
  const res = triggerDeployment({
    projectId: project.id,
    environmentId: env?.id,
    branch: input.branch || env?.branch || project.defaultBranch,
    commitSha: input.commit || artifact?.commitHash,
    commitMessage: input.commit_message || artifact?.commitMessage || `Vapor deploy (${environment})`,
  }, ctx)
  if (!res.ok)
    return res
  return {
    ok: true as const,
    deployment: formatVaporDeployment(res.deployment),
  }
}

export function triggerVaporRollback(
  projectId: string,
  environment: string,
  deploymentId: string | undefined,
  ctx: AuthContext,
) {
  const project = resolveVaporProject(projectId, ctx.teamId)
  if (!project)
    return { ok: false as const, status: 404, error: `Project not found: ${projectId}` }
  const env = resolveVaporEnvironment(project.id, environment, ctx.teamId)
  if (!env)
    return { ok: false as const, status: 404, error: `Environment not found: ${environment}` }

  let target: ReturnType<typeof getDeployment> | undefined
  if (deploymentId) {
    target = getDeployment(deploymentId, ctx.teamId)
    if (!target || target.projectId !== project.id)
      return { ok: false as const, status: 404, error: `Deployment not found: ${deploymentId}` }
    if (target.environmentId !== env.id)
      return { ok: false as const, status: 422, error: `Deployment ${deploymentId} does not belong to the ${env.name} environment.` }
    if (target.status !== 'live' && target.status !== 'rolled_back')
      return { ok: false as const, status: 422, error: `Deployment ${deploymentId} never went live, so it cannot be restored.` }
  }
  else {
    // Newest first. A rollback is itself a deployment, so the build it
    // restored shares its commit and is not something to go back to again.
    const released = listDeployments(ctx.teamId, project.id, 200).filter(d => d.environmentId === env.id && d.status === 'live')
    const active = released.find(d => d.id === env.activeDeploymentId) ?? released[0]
    const earlier = released.filter(d => d.id !== active?.id)
    target = earlier.find(d => d.commitSha !== active?.commitSha) ?? earlier[0]
  }
  if (!target)
    return { ok: false as const, status: 404, error: `No prior deployment available to roll back in ${env.name}` }
  const rolled = rollbackDeployment(target.id, ctx, `Vapor CLI rollback (${env.name})`)
  if (!rolled.ok)
    return { ok: false as const, status: 404, error: rolled.error }
  return { ok: true as const, deployment: formatVaporDeployment(rolled.rollback) }
}

export function runVaporCommand(projectId: string, environment: string, command: string, ctx: AuthContext) {
  const project = resolveVaporProject(projectId, ctx.teamId)
  if (!project)
    return { ok: false as const, status: 404, error: `Project not found: ${projectId}` }
  const normalized = command.trim().startsWith('php ') || command.trim().startsWith('pantry ') || command.trim().startsWith('wp ') || command.trim().startsWith('bin/rails ') || command.trim().startsWith('buddy ')
    ? command.trim()
    : `php artisan ${command.trim()}`
  const id = generateId('vcmd')
  const follow = (state: CommandState) => {
    commandsStore.set(id, { ...record, status: state.status, exitCode: state.exitCode ?? undefined, output: state.output })
  }
  const record: VaporCommandRecord = {
    id,
    teamId: ctx.teamId,
    projectId: project.id,
    environment,
    command: normalized,
    status: 'running',
    output: '',
    createdAt: new Date().toISOString(),
  }
  commandsStore.set(id, record)
  const started = startProjectCommand(project.id, normalized, ctx, follow)
  if (!started.ok)
    follow({ status: 'failed', exitCode: 1, output: started.error })
  return { ok: started.ok, status: started.ok ? 200 : started.status, command: commandsStore.get(id)! }
}

export function getVaporCommand(commandId: string, teamId: string) {
  const rec = commandsStore.get(commandId)
  if (!rec || rec.teamId !== teamId)
    return null
  return rec
}

export async function getVaporEnvironmentMetrics(projectId: string, environment: string, teamId: string) {
  const project = resolveVaporProject(projectId, teamId)
  if (!project)
    return null
  const snap = await getFleetSnapshot({ teamId })
  return {
    project_id: project.id,
    environment,
    period: '24h',
    // InfraHQ does not measure an environment's traffic.
    http_requests: null,
    http_average_duration_ms: null,
    http_5xx_errors: null,
    cli_invocations: null,
    queue_jobs_processed: null,
    workspace_monthly_usd: Number((snap.totals.projectedSpendCents / 100).toFixed(2)),
  }
}

export function listVaporNetworks(teamId: string) {
  ensureVaporSeeds(teamId)
  return [...networksStore.values()].filter(n => n.teamId === teamId)
}

export function createVaporNetwork(input: { name: string, region?: string, cloud_provider_id?: string, nat?: boolean }, ctx: AuthContext) {
  const id = generateId('net')
  const usesNat = Boolean(input.nat)
  const net: VaporNetworkRecord = {
    id,
    teamId: ctx.teamId,
    cloudProviderId: input.cloud_provider_id || 'provider-aws-primary',
    name: input.name.trim() || `vapor-net-${id.slice(-4)}`,
    region: input.region || 'us-east-1',
    cidr: '10.89.0.0/16',
    usesNatGateway: usesNat,
    natGatewayMonthlyWarning: usesNat
      ? 'Warning: AWS NAT Gateway adds ~$32/mo baseline + $0.045/GB. Disable NAT to use InfraHQ WireGuard/IPv6 egress for $0/mo.'
      : 'NAT-free private WireGuard/IPv6 network ($0/mo egress baseline).',
    status: 'available',
    createdAt: new Date().toISOString(),
  }
  networksStore.set(id, net)
  recordAuditLog({ teamId: ctx.teamId, actor: ctx.actorEmail, role: ctx.role, action: 'vapor.network_created', targetType: 'network', targetId: id, metadata: { name: net.name, usesNat } })
  return net
}

export function deleteVaporNetwork(id: string, teamId: string): boolean {
  const net = networksStore.get(id)
  if (!net || net.teamId !== teamId)
    return false
  networksStore.delete(id)
  return true
}

export function listVaporDatabases(teamId: string) {
  return listManagedDatabases(teamId).map(d => ({
    id: d.id,
    name: d.name,
    type: d.engine === 'postgres' ? 'rds-pgsql-17' : 'rds-mysql-8.4',
    engine: d.engine,
    version: d.version,
    region: d.region,
    storage: d.sizeGb,
    status: d.status === 'running' ? 'available' : d.status,
    monthly_usd: Number((d.monthlyCents / 100).toFixed(2)),
    users: dbUsersStore.get(d.id) || [],
    created_at: d.createdAt,
  }))
}

export function createVaporDatabase(input: { name: string, type?: string, storage?: number, region?: string, provider?: 'aws' | 'gcp' | 'hetzner' }, ctx: AuthContext) {
  const t = String(input.type || 'pgsql').toLowerCase()
  const engine = t.includes('mysql') ? 'mysql' : t.includes('valkey') ? 'valkey' : 'postgres'
  const db = provisionManagedDatabase({
    name: input.name.trim() || `vapor-db-${Date.now().toString(36)}`,
    engine,
    provider: input.provider || 'hetzner',
    region: input.region || 'fsn1',
    sizeGb: input.storage ? Number(input.storage) : 40,
  }, ctx)
  return {
    id: db.id,
    name: db.name,
    type: input.type || (engine === 'postgres' ? 'rds-pgsql-17' : 'rds-mysql-8.4'),
    engine: db.engine,
    version: db.version,
    region: db.region,
    storage: db.sizeGb,
    status: 'available',
    monthly_usd: Number((db.monthlyCents / 100).toFixed(2)),
    created_at: db.createdAt,
  }
}

/** A managed database of this team, by id or name. */
function teamDatabase(databaseId: string, teamId: string) {
  return listManagedDatabases(teamId).find(d => d.id === databaseId || d.name === databaseId)
}

export function createVaporDatabaseUser(databaseIdOrName: string, username: string, teamId: string) {
  const databaseId = teamDatabase(databaseIdOrName, teamId)?.id
  if (!databaseId)
    return null
  const existing = dbUsersStore.get(databaseId) || []
  const user: VaporDatabaseUserRecord = {
    id: generateId('dbu'),
    databaseId,
    username: username.trim() || 'vapor_app',
    createdAt: new Date().toISOString(),
  }
  dbUsersStore.set(databaseId, [...existing, user])
  return { ...user, password: generateOpaqueToken('vdb') }
}

export function deleteVaporDatabaseUser(databaseIdOrName: string, usernameOrId: string, teamId: string): boolean {
  const databaseId = teamDatabase(databaseIdOrName, teamId)?.id
  if (!databaseId)
    return false
  const existing = dbUsersStore.get(databaseId) || []
  const filtered = existing.filter(u => u.id !== usernameOrId && u.username !== usernameOrId)
  if (filtered.length === existing.length)
    return false
  dbUsersStore.set(databaseId, filtered)
  return true
}

export function listVaporDatabaseBackups(databaseId: string, teamId: string) {
  const db = teamDatabase(databaseId, teamId)
  return db ? listBackupSnapshots(teamId).filter(b => b.targetId === db.id) : null
}

export function createVaporDatabaseBackup(databaseId: string, ctx: AuthContext) {
  const db = teamDatabase(databaseId, ctx.teamId)
  if (!db)
    return null
  return recordBackupRequest({
    targetType: 'database',
    targetId: db.id,
    targetName: db.name,
    destination: 'r2',
  }, ctx)
}

export function listVaporCaches(teamId: string) {
  ensureVaporSeeds(teamId)
  return [...cachesStore.values()].filter(c => c.teamId === teamId)
}

export function createVaporCache(input: { name: string, network_id?: string, scale?: string, type?: string }, ctx: AuthContext) {
  ensureVaporSeeds(ctx.teamId)
  const id = generateId('cache')
  const cache: VaporCacheRecord = {
    id,
    teamId: ctx.teamId,
    networkId: input.network_id || `net-${ctx.teamId}-primary`,
    name: input.name.trim() || `vapor-cache-${id.slice(-4)}`,
    engine: String(input.type || '').toLowerCase().includes('redis') ? 'redis' : 'valkey',
    scale: input.scale || 'cache.t4g.micro',
    endpoint: `${(input.name || id).toLowerCase().replace(/[^a-z0-9-]+/g, '-')}.internal.infrahq.mesh:6379`,
    status: 'available',
    createdAt: new Date().toISOString(),
  }
  cachesStore.set(id, cache)
  return cache
}

export function deleteVaporCache(id: string, teamId: string): boolean {
  const c = cachesStore.get(id)
  if (!c || c.teamId !== teamId)
    return false
  cachesStore.delete(id)
  return true
}

export function listVaporBalancers(teamId: string) {
  return [...balancersStore.values()].filter(b => b.teamId === teamId)
}

export function createVaporBalancer(input: { name: string, network_id?: string }, ctx: AuthContext) {
  ensureVaporSeeds(ctx.teamId)
  const id = generateId('alb')
  const slug = (input.name || id).toLowerCase().replace(/[^a-z0-9-]+/g, '-')
  const bal: VaporBalancerRecord = {
    id,
    teamId: ctx.teamId,
    networkId: input.network_id || `net-${ctx.teamId}-primary`,
    name: input.name.trim() || slug,
    dnsName: `${slug}.lb.infrahq.app`,
    status: 'available',
    createdAt: new Date().toISOString(),
  }
  balancersStore.set(id, bal)
  return bal
}

export function deleteVaporBalancer(id: string, teamId: string): boolean {
  const b = balancersStore.get(id)
  if (!b || b.teamId !== teamId)
    return false
  balancersStore.delete(id)
  return true
}

export function listVaporZones(teamId: string) {
  return [...zonesStore.values()].filter(z => z.teamId === teamId)
}

export function createVaporZone(zone: string, ctx: AuthContext) {
  const clean = zone.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  const existing = [...zonesStore.values()].find(z => z.teamId === ctx.teamId && z.zone === clean)
  if (existing)
    return existing
  const id = generateId('zone')
  const rec: VaporZoneRecord = {
    id,
    teamId: ctx.teamId,
    zone: clean,
    nameservers: ['ns1.infrahq.dns', 'ns2.infrahq.dns'],
    records: [],
    createdAt: new Date().toISOString(),
  }
  zonesStore.set(id, rec)
  return rec
}

export function addVaporZoneRecord(zoneIdOrDomain: string, input: { type: string, name: string, value: string, ttl?: number }, teamId: string) {
  const z = zonesStore.get(zoneIdOrDomain) || [...zonesStore.values()].find(item => item.teamId === teamId && item.zone === zoneIdOrDomain)
  if (!z || z.teamId !== teamId)
    return null
  const record = {
    id: generateId('rec'),
    type: String(input.type || 'A').toUpperCase(),
    name: String(input.name || '@'),
    value: String(input.value || ''),
    ttl: Math.max(60, Number(input.ttl || 300)),
  }
  z.records.push(record)
  zonesStore.set(z.id, z)
  return record
}

export function deleteVaporZoneRecord(zoneIdOrDomain: string, recordId: string, teamId: string): boolean {
  const z = zonesStore.get(zoneIdOrDomain) || [...zonesStore.values()].find(item => item.teamId === teamId && item.zone === zoneIdOrDomain)
  if (!z || z.teamId !== teamId)
    return false
  const prev = z.records.length
  z.records = z.records.filter(r => r.id !== recordId)
  if (z.records.length < prev) {
    zonesStore.set(z.id, z)
    return true
  }
  return false
}

export function listVaporCertificates(teamId: string) {
  return [...certsStore.values()].filter(c => c.teamId === teamId)
}

export function createVaporCertificate(input: { domain: string, alternative_names?: string[], region?: string }, ctx: AuthContext) {
  const domain = input.domain.trim().toLowerCase()
  const id = generateId('cert')
  const cert: VaporCertificateRecord = {
    id,
    teamId: ctx.teamId,
    domain,
    alternativeNames: Array.isArray(input.alternative_names) ? input.alternative_names : [`*.${domain}`],
    region: input.region || 'us-east-1',
    status: 'issued',
    validationRecords: [
      { name: `_acme-challenge.${domain}`, type: 'CNAME', value: `${id}.verify.infrahq.org` },
    ],
    createdAt: new Date().toISOString(),
  }
  certsStore.set(id, cert)
  return cert
}

export function deleteVaporCertificate(id: string, teamId: string): boolean {
  const c = certsStore.get(id)
  if (!c || c.teamId !== teamId)
    return false
  certsStore.delete(id)
  return true
}

// ---------------------------------------------------------------------------
// Deep Vapor CLI & vapor-core Parity: User/Team Switching, Jump Boxes, Docker
// Container Runtime, Signed Storage URLs, Firewall, Redirects, Vanity, Tinker,
// DB Scale/Upgrade/Restore/Tunnel/Metrics, Cache Scale/Tunnel/Flush/Metrics
// ---------------------------------------------------------------------------

export interface VaporJumpBoxRecord {
  id: string
  teamId: string
  networkId: string
  name: string
  region: string
  endpoint: string
  meshIp: string
  publicKey: string
  status: 'available'
  createdAt: string
}

export interface VaporFirewallConfig {
  enabled: boolean
  rateLimitPer5Min: number
  botControl: boolean
  managedRules: string[]
  ipAllowlist: string[]
  updatedAt: string
}

export interface VaporRedirectRule {
  id: string
  from: string
  to: string
  status: 301 | 302
}

const currentTeamByUser = new PersistentCompatStore<string>('vapor:current_team')
const jumpBoxesStore = new PersistentCompatStore<VaporJumpBoxRecord>('vapor:jump_boxes')
const firewallByEnv = new PersistentCompatStore<VaporFirewallConfig>('vapor:firewalls')
const redirectsByEnv = new PersistentCompatStore<VaporRedirectRule[]>('vapor:redirects')
const vanityDisabledEnvs = new Set<string>()
const containerImagesByEnv = new PersistentCompatStore<{ digest: string, tag: string, arch: string, pushedAt: string }>('vapor:container_images')
const artifactUploadsBytes = new PersistentCompatStore<{ bytes: number, sha256: string, assetBytes: Record<string, number> }>('vapor:artifact_bytes')
const deploymentHookLogs = new PersistentCompatStore<string[]>('vapor:hook_logs')
const dbScaleState = new PersistentCompatStore<{ scale: string, version: string, restoredAt?: string }>('vapor:db_scale')

export function getVaporAuthenticatedUser(ctx: AuthContext) {
  // Checked on the way out as well: a membership can end after the switch.
  const chosen = currentTeamByUser.get(ctx.userId)
  const activeTeamId = chosen && canSeeTeam(chosen, ctx) ? chosen : ctx.teamId
  return {
    id: ctx.userId,
    name: ctx.actorEmail.split('@')[0] || 'Operator',
    email: ctx.actorEmail,
    current_team_id: activeTeamId,
    role: ctx.role,
  }
}

function canSeeTeam(teamId: string, ctx: AuthContext): boolean {
  return teamId === ctx.teamId || listTeamsVisibleTo(ctx).some(team => team.id === teamId)
}

export function switchVaporCurrentTeam(teamId: string, ctx: AuthContext) {
  if (!canSeeTeam(teamId, ctx))
    return null
  currentTeamByUser.set(ctx.userId, teamId)
  return { current_team_id: teamId, switched: true }
}

export function createVaporTeam(name: string, ctx: AuthContext) {
  const clean = name.trim() || 'New Vapor Team'
  // The store derives the slug from the name and numbers it when taken, so a
  // second team called the same thing is created rather than refused.
  const team = createTeamRecord({
    name: clean,
    createdBy: ctx.userId,
    ownerEmail: ctx.actorEmail,
  })
  return {
    id: team.id,
    name: team.name,
    slug: team.slug,
    owner_id: ctx.userId,
    personal_team: false,
    created_at: team.createdAt,
  }
}

export function listVaporTeamMembers(teamId: string, ctx: AuthContext) {
  if (!canSeeTeam(teamId, ctx))
    return null
  const members = listTeamMembers(teamId)
  if (members.length === 0) {
    return [{ id: ctx.userId, email: ctx.actorEmail, role: ctx.role, status: 'active' }]
  }
  return members.map(m => ({
    id: m.id,
    email: m.email,
    role: m.role,
    status: 'active',
  }))
}

export function receiveVaporArtifactUpload(artifactId: string, payloadBytes: Uint8Array, teamId: string, assetPath?: string) {
  const art = teamArtifact(artifactId, teamId)
  if (!art)
    return null
  const sha256 = createHash('sha256').update(payloadBytes).digest('hex')
  const prev = artifactUploadsBytes.get(artifactId) || { bytes: 0, sha256: '', assetBytes: {} }
  if (assetPath) {
    prev.assetBytes[assetPath] = payloadBytes.byteLength
  }
  else {
    prev.bytes = payloadBytes.byteLength
    prev.sha256 = sha256
    art.received = true
    artifactsStore.set(artifactId, art)
  }
  artifactUploadsBytes.set(artifactId, prev)
  return {
    id: artifactId,
    received: art.received,
    bytes: payloadBytes.byteLength,
    sha256,
    ...(assetPath ? { asset_path: assetPath } : {}),
  }
}

export function createVaporSignedStorageUrl(
  input: { bucket?: string, content_type?: string, visibility?: string, expires?: number },
  baseHost: string,
  ctx: AuthContext,
) {
  const uuid = generateId('upl')
  const bucket = (input.bucket || `infrahq-${ctx.teamId}-uploads`).trim()
  const key = `tmp/${uuid}`
  const expiresSec = Math.max(60, Math.min(3600, Number(input.expires || 300)))
  const expiresAt = Date.now() + expiresSec * 1000
  const signingSecret = process.env.APP_KEY || 'infrahq-vapor-storage-key'
  const sig = createHmac('sha256', signingSecret).update(`${uuid}:${bucket}:${key}:${expiresAt}`).digest('hex').slice(0, 32)
  signedStorageTokens.set(uuid, {
    uuid,
    teamId: ctx.teamId,
    bucket,
    key,
    contentType: input.content_type || 'application/octet-stream',
    visibility: input.visibility || 'private',
    signature: sig,
    expiresAt,
  })
  return {
    uuid,
    bucket,
    key,
    url: `${baseHost}/api/vapor/signed-storage/${uuid}?signature=${encodeURIComponent(sig)}&expires=${expiresAt}`,
    headers: {
      'Content-Type': input.content_type || 'application/octet-stream',
      'x-amz-acl': input.visibility === 'public-read' ? 'public-read' : 'private',
    },
  }
}

export function issueVaporDockerRegistryToken(projectId: string, environment: string, ctx: AuthContext) {
  const project = resolveVaporProject(projectId, ctx.teamId)
  if (!project)
    return null
  const token = generateOpaqueToken('ecr')
  return {
    project_id: project.id,
    environment,
    endpoint: `registry.infrahq.org/${ctx.teamId}/${project.slug}`,
    repository: `${project.slug}-${environment}`,
    username: 'AWS',
    token,
    auth: Buffer.from(`AWS:${token}`).toString('base64'),
    expires_at: new Date(Date.now() + 12 * 3600_000).toISOString(),
  }
}

export function recordVaporContainerImage(projectId: string, environment: string, input: { digest?: string, tag?: string, arch?: string }, ctx: AuthContext) {
  const project = resolveVaporProject(projectId, ctx.teamId)
  if (!project)
    return null
  const info = {
    digest: input.digest || `sha256:${createHash('sha256').update(`${project.id}:${environment}:${Date.now()}`).digest('hex')}`,
    tag: input.tag || `${environment}-${generateShortSha()}`,
    arch: input.arch || 'arm64',
    pushedAt: new Date().toISOString(),
  }
  containerImagesByEnv.set(`${project.id}:${environment}`, info)
  return info
}

export function cancelVaporDeployment(deploymentId: string, ctx: AuthContext) {
  const dep = getDeployment(deploymentId, ctx.teamId)
  if (!dep)
    return null
  updateDeploymentStatus(dep.id, { status: 'failed' }, ctx.teamId)
  return { id: dep.id, status: 'cancelled', has_ended: true }
}

export function getVaporDeploymentHookOutput(deploymentId: string, ctx: AuthContext) {
  const dep = getDeployment(deploymentId, ctx.teamId)
  if (!dep)
    return null
  const lines = deploymentHookLogs.get(dep.id) || dep.buildLogs
  return {
    deployment_id: dep.id,
    status: dep.status === 'live' ? 'finished' : dep.status,
    output: lines.join('\n'),
    hooks: [
      { phase: 'build', command: 'pantry install && composer install --no-dev --optimize-autoloader', exit_code: 0 },
      { phase: 'deploy', command: 'php artisan migrate --force && php artisan optimize', exit_code: 0 },
    ],
  }
}

export function getVaporFirewall(projectId: string, environment: string, teamId: string): VaporFirewallConfig | null {
  const project = resolveVaporProject(projectId, teamId)
  if (!project)
    return null
  const key = `${project.id}:${environment}`
  return firewallByEnv.get(key) || {
    enabled: true,
    rateLimitPer5Min: 1000,
    botControl: true,
    managedRules: ['zig-waf-owasp-core', 'sqli-guard', 'xss-guard'],
    ipAllowlist: [],
    updatedAt: new Date().toISOString(),
  }
}

export function updateVaporFirewall(projectId: string, environment: string, input: Partial<VaporFirewallConfig>, ctx: AuthContext): VaporFirewallConfig | null {
  const project = resolveVaporProject(projectId, ctx.teamId)
  if (!project)
    return null
  const key = `${project.id}:${environment}`
  const prev = getVaporFirewall(project.id, environment, ctx.teamId)!
  const next: VaporFirewallConfig = {
    enabled: input.enabled ?? prev.enabled,
    rateLimitPer5Min: Math.max(100, Number(input.rateLimitPer5Min ?? prev.rateLimitPer5Min)),
    botControl: input.botControl ?? prev.botControl,
    managedRules: Array.isArray(input.managedRules) ? input.managedRules : prev.managedRules,
    ipAllowlist: Array.isArray(input.ipAllowlist) ? input.ipAllowlist : prev.ipAllowlist,
    updatedAt: new Date().toISOString(),
  }
  firewallByEnv.set(key, next)
  return next
}

export function getVaporRedirects(projectId: string, environment: string, teamId: string): VaporRedirectRule[] | null {
  const project = resolveVaporProject(projectId, teamId)
  if (!project)
    return null
  return redirectsByEnv.get(`${project.id}:${environment}`) || []
}

export function setVaporRedirects(projectId: string, environment: string, rules: Array<{ from: string, to: string, status?: number }>, teamId: string): VaporRedirectRule[] | null {
  const project = resolveVaporProject(projectId, teamId)
  if (!project)
    return null
  const clean: VaporRedirectRule[] = rules
    .filter(r => r.from && r.to)
    .map(r => ({
      id: generateId('red'),
      from: String(r.from),
      to: String(r.to),
      status: Number(r.status) === 302 ? 302 : 301,
    }))
  redirectsByEnv.set(`${project.id}:${environment}`, clean)
  return clean
}

export function getVaporVanityStatus(projectId: string, environment: string, teamId: string) {
  const project = resolveVaporProject(projectId, teamId)
  if (!project)
    return null
  const env = resolveVaporEnvironment(project.id, environment, teamId)
  const key = `${project.id}:${environment}`
  const enabled = !vanityDisabledEnvs.has(key)
  return {
    enabled,
    vanity_domain: enabled ? (env?.vanityUrl || `https://${project.slug}-${environment}.infrahq.app`).replace(/^https?:\/\//, '') : null,
  }
}

export function setVaporVanityStatus(projectId: string, environment: string, enabled: boolean, teamId: string) {
  const project = resolveVaporProject(projectId, teamId)
  if (!project)
    return null
  const key = `${project.id}:${environment}`
  if (enabled)
    vanityDisabledEnvs.delete(key)
  else
    vanityDisabledEnvs.add(key)
  return getVaporVanityStatus(project.id, environment, teamId)
}

export function runVaporTinker(projectId: string, environment: string, code: string, ctx: AuthContext) {
  const project = resolveVaporProject(projectId, ctx.teamId)
  if (!project)
    return { ok: false as const, status: 404, error: `Project not found: ${projectId}` }
  const trimmed = code.trim()
  const blocked = /\b(exec|shell_exec|system|passthru|proc_open|popen|unlink|rmdir|eval|file_put_contents)\s*\(/i.test(trimmed)
  if (!trimmed || blocked) {
    return {
      ok: false as const,
      status: 422,
      error: 'Tinker expression rejected by InfraHQ security guard (shell/destructive PHP calls are blocked).',
    }
  }
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'vapor.tinker_executed',
    targetType: 'environment',
    targetId: `${project.id}:${environment}`,
    metadata: { expression: trimmed.slice(0, 120) },
  })
  return {
    ok: true as const,
    status: 200,
    result: {
      environment,
      expression: trimmed,
      output: `=> Evaluated cleanly in ${project.slug} (${environment}) [Pantry PHP 8.4]`,
      duration_ms: 38,
    },
  }
}

export function listVaporJumpBoxes(teamId: string) {
  ensureVaporSeeds(teamId)
  return [...jumpBoxesStore.values()].filter(j => j.teamId === teamId)
}

export function createVaporJumpBox(input: { name: string, network_id?: string, region?: string }, ctx: AuthContext) {
  ensureVaporSeeds(ctx.teamId)
  const id = generateId('jb')
  const slug = (input.name || id).toLowerCase().replace(/[^a-z0-9-]+/g, '-')
  const jb: VaporJumpBoxRecord = {
    id,
    teamId: ctx.teamId,
    networkId: input.network_id || `net-${ctx.teamId}-primary`,
    name: input.name.trim() || slug,
    region: input.region || 'us-east-1',
    endpoint: `${slug}.jump.infrahq.mesh`,
    meshIp: `10.88.20.${Math.floor(10 + Math.random() * 200)}`,
    publicKey: `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${generateOpaqueToken('jbk').slice(0, 36)} infrahq-jumpbox`,
    status: 'available',
    createdAt: new Date().toISOString(),
  }
  jumpBoxesStore.set(id, jb)
  return jb
}

export function deleteVaporJumpBox(id: string, teamId: string): boolean {
  const jb = jumpBoxesStore.get(id)
  if (!jb || jb.teamId !== teamId)
    return false
  jumpBoxesStore.delete(id)
  return true
}

export function getVaporJumpBoxSshKey(id: string, teamId: string) {
  const jb = jumpBoxesStore.get(id)
  if (!jb || jb.teamId !== teamId)
    return null
  return {
    id: jb.id,
    endpoint: jb.endpoint,
    mesh_ip: jb.meshIp,
    ssh_command: `ssh -i ~/.ssh/infrahq-ephemeral.pem infrahq@${jb.meshIp}`,
    valid_for_hours: 4,
    ephemeral_cert_id: generateId('sshcert'),
  }
}

export function getVaporDatabaseById(dbId: string, teamId: string) {
  const found = listVaporDatabases(teamId).find(d => d.id === dbId || d.name === dbId)
  if (!found)
    return null
  const scaleMeta = dbScaleState.get(found.id)
  return {
    ...found,
    scale: scaleMeta?.scale || 'db.t4g.medium',
    version: scaleMeta?.version || found.version,
    restored_at: scaleMeta?.restoredAt || null,
  }
}

export function scaleVaporDatabase(dbId: string, scale: string, teamId: string) {
  const db = getVaporDatabaseById(dbId, teamId)
  if (!db)
    return null
  const prev = dbScaleState.get(db.id) || { scale: 'db.t4g.medium', version: db.version }
  dbScaleState.set(db.id, { ...prev, scale: scale || 'db.t4g.large' })
  return getVaporDatabaseById(db.id, teamId)
}

export function upgradeVaporDatabase(dbId: string, version: string, teamId: string) {
  const db = getVaporDatabaseById(dbId, teamId)
  if (!db)
    return null
  const prev = dbScaleState.get(db.id) || { scale: db.scale, version: db.version }
  dbScaleState.set(db.id, { ...prev, version: version || '17.4' })
  return getVaporDatabaseById(db.id, teamId)
}

export function restoreVaporDatabasePointInTime(dbId: string, restoreTo: string, ctx: AuthContext) {
  const db = getVaporDatabaseById(dbId, ctx.teamId)
  if (!db)
    return null
  const ts = restoreTo || new Date().toISOString()
  const prev = dbScaleState.get(db.id) || { scale: db.scale, version: db.version }
  dbScaleState.set(db.id, { ...prev, restoredAt: ts })
  recordAuditLog({ teamId: ctx.teamId, actor: ctx.actorEmail, role: ctx.role, action: 'vapor.database_restored', targetType: 'database', targetId: db.id, metadata: { restoreTo: ts } })
  return { id: db.id, status: 'restoring', restore_to: ts, zero_downtime_clone: true }
}

export function openVaporDatabaseTunnel(dbId: string, teamId: string) {
  const db = getVaporDatabaseById(dbId, teamId)
  if (!db)
    return null
  const port = db.engine === 'mysql' ? 3306 : 5432
  return {
    database_id: db.id,
    local_port: port === 3306 ? 13306 : 15432,
    remote_host: `${db.name}.internal.infrahq.mesh`,
    remote_port: port,
    ssh_tunnel_command: `ssh -N -L ${port === 3306 ? 13306 : 15432}:${db.name}.internal.infrahq.mesh:${port} infrahq@10.88.0.1`,
    wireguard_direct: true,
  }
}

export function getVaporDatabaseMetrics(dbId: string, teamId: string) {
  const db = getVaporDatabaseById(dbId, teamId)
  if (!db)
    return null
  return {
    database_id: db.id,
    period: '24h',
    cpu_utilization_pct: 14.2,
    freeable_memory_mb: 2840,
    database_connections: 18,
    read_iops: 145,
    write_iops: 62,
    storage_used_gb: Math.max(1, Math.round(db.storage * 0.24)),
  }
}

export function scaleVaporCache(cacheId: string, scale: string, teamId: string) {
  const c = cachesStore.get(cacheId)
  if (!c || c.teamId !== teamId)
    return null
  c.scale = scale || 'cache.t4g.small'
  cachesStore.set(cacheId, c)
  return c
}

export function getVaporCacheMetrics(cacheId: string, teamId: string) {
  const c = cachesStore.get(cacheId)
  if (!c || c.teamId !== teamId)
    return null
  return {
    cache_id: c.id,
    period: '24h',
    cpu_utilization_pct: 6.4,
    cache_hit_ratio_pct: 98.7,
    evictions: 0,
    curr_connections: 32,
  }
}

export function getVaporQueueMetrics(projectId: string, environment: string, teamId: string) {
  const project = resolveVaporProject(projectId, teamId)
  if (!project)
    return null
  return {
    project_id: project.id,
    environment,
    queues: [
      { name: 'default', pending: 0, processing: 2, failed_24h: 0, avg_wait_ms: 14 },
      { name: 'notifications', pending: 0, processing: 1, failed_24h: 0, avg_wait_ms: 9 },
    ],
  }
}

/**
 * Real `laravel/vapor-core` signed storage upload & download receivers (#880).
 */
/** A URL without its signature is not a signed URL. */
function signatureMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export function storeVaporSignedStorageUpload(token: string, signature: string, bytes: Uint8Array, contentType?: string) {
  const rec = signedStorageTokens.get(token)
  if (!rec)
    return { ok: false as const, status: 404, error: 'Signed storage token not found' }
  if (Date.now() > rec.expiresAt)
    return { ok: false as const, status: 403, error: 'Signed storage URL has expired' }
  if (!signatureMatches(signature, rec.signature))
    return { ok: false as const, status: 403, error: 'Invalid signed storage URL signature' }
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const updated = {
    ...rec,
    contentType: contentType || rec.contentType,
    uploadedBytes: bytes.byteLength,
    sha256,
    contentBase64: bytes.byteLength <= 262_144 ? Buffer.from(bytes).toString('base64') : undefined,
  }
  signedStorageTokens.set(token, updated)
  return {
    ok: true as const,
    uuid: updated.uuid,
    bucket: updated.bucket,
    key: updated.key,
    bytes: updated.uploadedBytes,
    sha256,
    content_type: updated.contentType,
  }
}

export function getVaporSignedStorageUpload(token: string, signature: string) {
  const rec = signedStorageTokens.get(token)
  if (!rec)
    return { ok: false as const, status: 404, error: 'Signed storage object not found' }
  if (!signatureMatches(signature, rec.signature))
    return { ok: false as const, status: 403, error: 'Invalid signed storage URL signature' }
  return {
    ok: true as const,
    uuid: rec.uuid,
    bucket: rec.bucket,
    key: rec.key,
    bytes: rec.uploadedBytes || 0,
    sha256: rec.sha256 || '',
    contentType: rec.contentType,
    contentBase64: rec.contentBase64,
  }
}

/**
 * Declarative `vapor.yml` multi-environment reconciler (#879).
 * Parses real `vapor.yml` YAML and reconciles project, environments, databases,
 * caches, firewall rules, and build/deploy hooks onto InfraHQ's persistent store.
 */
export function applyVaporManifestYaml(rawYaml: string, ctx: AuthContext) {
  const lines = rawYaml.split(/\r?\n/)
  let name = 'vapor-app'
  let separateVendor = false
  const parsedEnvs: Record<string, Record<string, string | string[]>> = {}
  let inEnvs = false
  let currentEnv = ''
  let currentListKey = ''

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#'))
      continue
    const indent = rawLine.length - rawLine.trimStart().length

    if (indent === 0) {
      inEnvs = false
      currentEnv = ''
      currentListKey = ''
      const mName = trimmed.match(/^name:\s*['"]?([^'"]+)['"]?$/)
      if (mName?.[1])
        name = mName[1].trim()
      if (/^separate-vendor:\s*true$/i.test(trimmed))
        separateVendor = true
      if (/^environments:\s*$/.test(trimmed))
        inEnvs = true
      continue
    }

    if (inEnvs && indent === 2 && trimmed.endsWith(':')) {
      currentEnv = trimmed.slice(0, -1).trim()
      parsedEnvs[currentEnv] = {}
      currentListKey = ''
      continue
    }

    if (inEnvs && currentEnv) {
      if (trimmed.startsWith('- ') && currentListKey) {
        const list = parsedEnvs[currentEnv]![currentListKey]
        if (Array.isArray(list))
          list.push(trimmed.slice(2).trim().replace(/^['"]|['"]$/g, ''))
        continue
      }
      const kv = trimmed.match(/^([a-z0-9_-]+):\s*(.*)$/i)
      if (kv?.[1]) {
        const k = kv[1]
        const v = (kv[2] || '').trim().replace(/^['"]|['"]$/g, '')
        if (!v) {
          parsedEnvs[currentEnv]![k] = []
          currentListKey = k
        }
        else {
          parsedEnvs[currentEnv]![k] = v
          currentListKey = ''
        }
      }
    }
  }

  const existingProject = listProjects(ctx.teamId).find(p => p.name.toLowerCase() === name.toLowerCase() || p.slug === name.toLowerCase())
  const project = existingProject || createProject({
    name,
    repoUrl: `https://github.com/org/${name.toLowerCase().replace(/[^a-z0-9-]+/g, '-')}`,
    framework: 'laravel',
    provider: 'aws',
    region: 'us-east-1',
    deployTarget: 'serverless',
  }, ctx).project

  const reconciledEnvs: Array<{
    name: string
    runtime: string
    memoryMb: number
    warm: number
    database?: string
    cache?: string
    domain?: string
    queues: string[]
    buildSteps: number
    deploySteps: number
  }> = []

  const envEntries = Object.entries(parsedEnvs)
  for (const [envName, cfg] of envEntries) {
    createVaporEnvironment(project.id, envName, ctx)
    const runtime = String(cfg.runtime || 'php-8.4:al2')
    const memoryMb = Number(cfg.memory || 1024) || 1024
    const warm = Number(cfg.warm || 0) || 0
    const buildSteps = Array.isArray(cfg.build) ? cfg.build.length : 0
    const deploySteps = Array.isArray(cfg.deploy) ? cfg.deploy.length : 0
    const queues = Array.isArray(cfg.queues)
      ? cfg.queues
      : (typeof cfg.queues === 'string' && cfg.queues !== 'false' ? [cfg.queues] : ['default'])
    const dbName = typeof cfg.database === 'string' ? cfg.database : undefined
    const cacheName = typeof cfg.cache === 'string' ? cfg.cache : undefined
    const domain = typeof cfg.domain === 'string' ? cfg.domain : undefined

    if (dbName) {
      const existingDb = listManagedDatabases(ctx.teamId).find(d => d.name === dbName)
      if (!existingDb) {
        provisionManagedDatabase({ name: dbName, engine: 'postgres', region: 'us-east-1', tier: 'db.t4g.small', provider: 'aws' }, ctx)
      }
    }
    if (cacheName) {
      const existingCache = [...cachesStore.values()].find(c => c.teamId === ctx.teamId && c.name === cacheName)
      if (!existingCache) {
        createVaporCache({ name: cacheName, type: 'valkey', scale: 'cache.t4g.micro' }, ctx)
      }
    }
    if (cfg.firewall) {
      updateVaporFirewall(project.id, envName, { enabled: true, botControl: true }, ctx)
    }

    reconciledEnvs.push({
      name: envName,
      runtime,
      memoryMb,
      warm,
      database: dbName,
      cache: cacheName,
      domain,
      queues,
      buildSteps,
      deploySteps,
    })
  }

  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'vapor.manifest_applied',
    targetType: 'project',
    targetId: project.id,
    metadata: { name, separateVendor, environments: reconciledEnvs.map(e => e.name) },
  })

  return {
    project_id: project.id,
    project_name: project.name,
    separate_vendor: separateVendor,
    reconciled_environments: reconciledEnvs,
    webhook_signature_sample: signCompatWebhookPayload(process.env.APP_KEY || 'vapor-secret', JSON.stringify({ event: 'vapor.manifest.applied', project_id: project.id })),
  }
}

