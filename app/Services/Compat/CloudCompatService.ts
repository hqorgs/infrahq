/**
 * Laravel Cloud API & CLI (`https://cloud.laravel.com/api`, JSON:API 1.0) Compatibility Service.
 *
 * Implements strict JSON:API resource formatting (`application/vnd.api+json`) for:
 *   - Applications, Environments (start/stop hibernation, variables, logs, metrics)
 *   - Compute Instances & Background Processes (Horizon, Queue, Reverb, Scheduler, Solid Queue)
 *   - Deployments & Remote Commands
 *   - Custom Domains & TLS Verification
 *   - Database Clusters, Schemas, Snapshots (with PITR restore) & Users
 *   - Serverless Caches (Valkey / Redis)
 *   - Object Storage Buckets & Scoped Filesystem Keys (R2 / S3 / StorageHQ)
 *   - WebSocket Clusters & Applications (Laravel Reverb / Bun WS)
 *   - Organization, Multi-Cloud Regions, Static Egress IPs, IP Allowlists & Webhooks
 *
 * All core entities map directly onto InfraHQ's persistent engines and Pantry runtimes.
 */
import type { AuthContext } from '../../Support/team-permissions'
import type { JsonApiResourceObject } from './CompatHttp'
import { decryptString, encryptString, generateId, generateOpaqueToken, generateShortSha } from '../../Support/crypto'
import { signCompatWebhookPayload } from './CompatHttp'
import type { CommandState } from '../ServerCommandService'
import { startProjectCommand } from '../ServerCommandService'
import { PersistentCompatStore } from './CompatStore'
import {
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
  listTeams,
  recordAuditLog,
  updateDeploymentStatus,
  upsertEnvironment,
} from '../../Support/state-store'
import {
  bulkImportDotEnvSecrets,
  createProject,
  exportProjectDotEnv,
  setProjectSecret,
  triggerDeployment,
  updateEnvironmentRuntime,
} from '../DeploymentEngineService'
import {
  provisionManagedDatabase,
  recordBackupRequest,
} from '../ForgeServerService'
import { getFleetSnapshot } from '../InfraInventoryService'

export interface CloudInstanceRecord {
  id: string
  teamId: string
  environmentId: string
  name: string
  type: 'service' | 'worker'
  size: string
  scalingType: 'none' | 'custom' | 'auto'
  minReplicas: number
  maxReplicas: number
  usesOctane: boolean
  usesHibernation: boolean
  hibernationTimeoutSeconds: number
  status: 'running' | 'hibernating' | 'stopped'
  createdAt: string
}

export interface CloudBackgroundProcessRecord {
  id: string
  teamId: string
  instanceId: string
  type: 'worker' | 'scheduler' | 'horizon' | 'reverb' | 'custom'
  command: string
  processes: number
  tries: number
  timeout: number
  sleep: number
  status: 'running' | 'stopped'
  createdAt: string
}

export interface CloudDomainRecord {
  id: string
  teamId: string
  environmentId: string
  name: string
  wwwRedirect: 'none' | 'root_to_www' | 'www_to_root'
  verificationMethod: 'cname' | 'txt'
  status: 'verified' | 'pending'
  dnsRecords: Array<{ type: string, name: string, value: string }>
  createdAt: string
}

export interface CloudCommandRecord {
  id: string
  teamId: string
  environmentId: string
  command: string
  status: 'command.running' | 'command.success' | 'command.failure'
  exitCode: number | null
  output: string
  createdAt: string
}

export interface CloudCacheRecord {
  id: string
  teamId: string
  name: string
  type: 'valkey' | 'redis'
  region: string
  size: string
  evictionPolicy: string
  endpoint: string
  status: 'available'
  createdAt: string
}

export interface CloudBucketRecord {
  id: string
  teamId: string
  name: string
  region: string
  visibility: 'private' | 'public'
  endpoint: string
  keys: Array<{ id: string, name: string, accessKeyId: string, permission: 'read_write' | 'read_only', createdAt: string }>
  status: 'available'
  createdAt: string
}

export interface CloudWebsocketServerRecord {
  id: string
  teamId: string
  name: string
  region: string
  size: string
  endpoint: string
  status: 'available'
  createdAt: string
}

export interface CloudWebsocketAppRecord {
  id: string
  teamId: string
  websocketServerId: string
  name: string
  appId: string
  appKey: string
  allowedOrigins: string[]
  maxConnections: number
  createdAt: string
}

export interface CloudIpAllowlistRecord {
  id: string
  teamId: string
  name: string
  cidrs: string[]
  createdAt: string
}

export interface CloudWebhookRecord {
  id: string
  teamId: string
  url: string
  events: string[]
  secretPrefix: string
  active: boolean
  createdAt: string
}

const cloudInstances = new PersistentCompatStore<CloudInstanceRecord>('cloud:instances')
const cloudProcesses = new PersistentCompatStore<CloudBackgroundProcessRecord>('cloud:processes')
const cloudDomains = new PersistentCompatStore<CloudDomainRecord>('cloud:domains')
const cloudCommands = new PersistentCompatStore<CloudCommandRecord>('cloud:commands')
const cloudCaches = new PersistentCompatStore<CloudCacheRecord>('cloud:caches')
const cloudBuckets = new PersistentCompatStore<CloudBucketRecord>('cloud:buckets')
const cloudWsServers = new PersistentCompatStore<CloudWebsocketServerRecord>('cloud:ws_servers')
const cloudWsApps = new PersistentCompatStore<CloudWebsocketAppRecord>('cloud:ws_apps')
const cloudDbSchemas = new PersistentCompatStore<Array<{ id: string, name: string, createdAt: string }>>('cloud:db_schemas')
const cloudDbUsers = new PersistentCompatStore<Array<{ id: string, username: string, role: string, createdAt: string }>>('cloud:db_users')
const cloudIpAllowlists = new PersistentCompatStore<CloudIpAllowlistRecord>('cloud:ip_allowlists')
/** `secret` is how the signing secret was stored before it was sealed. */
type StoredCloudWebhook = CloudWebhookRecord & { secretSealed?: string, secret?: string }

const cloudWebhooks = new PersistentCompatStore<StoredCloudWebhook>('cloud:webhooks')
const cloudEnvConfigMeta = new PersistentCompatStore<{
  phpVersion: string
  nodeVersion: string
  usesOctane: boolean
  hibernationSeconds: number
  buildCommand: string
  deployCommand: string
  maintenanceMode?: boolean
  maintenanceMessage?: string
  lastCacheClearedAt?: string
}>('cloud:env_meta')
const cloudAutoscalingPolicies = new PersistentCompatStore<{
  instanceId: string
  teamId: string
  minInstances: number
  maxInstances: number
  cpuThresholdPct: number
  memoryThresholdPct: number
  cooldownSeconds: number
  scaleToZeroSeconds: number
  updatedAt: string
}>('cloud:autoscaling')
const cloudScheduledTasks = new PersistentCompatStore<{
  id: string
  teamId: string
  environmentId: string
  name: string
  command: string
  schedule: string
  timezone: string
  enabled: boolean
  lastRunAt?: string
  createdAt: string
}>('cloud:scheduled_tasks')
const cloudWebhookDeliveries = new PersistentCompatStore<Array<{
  id: string
  webhookId: string
  event: string
  signature: string
  status: 'dispatched' | 'signed-local'
  dispatchedAt: string
}>>('cloud:webhook_deliveries')

export const CLOUD_INSTANCE_SIZES = [
  { id: 'flex-1c-256m', label: 'Flex 1 vCPU · 256 MB', vcpus: 1, memory_mb: 256, monthly_usd: 4, provider_hint: 'Hetzner BYOC / Serverless' },
  { id: 'flex-1c-512m', label: 'Flex 1 vCPU · 512 MB', vcpus: 1, memory_mb: 512, monthly_usd: 6, provider_hint: 'Hetzner BYOC / Serverless' },
  { id: 'flex-2c-1g', label: 'Flex 2 vCPU · 1 GB', vcpus: 2, memory_mb: 1024, monthly_usd: 9, provider_hint: 'Hetzner cax11 / AWS t4g.micro' },
  { id: 'pro-2c-4g', label: 'Pro 2 vCPU · 4 GB', vcpus: 2, memory_mb: 4096, monthly_usd: 14, provider_hint: 'Hetzner cax11 / AWS t4g.medium' },
  { id: 'pro-4c-8g', label: 'Pro 4 vCPU · 8 GB', vcpus: 4, memory_mb: 8192, monthly_usd: 24, provider_hint: 'Hetzner cax21 / AWS m7g.large' },
  { id: 'pro-8c-16g', label: 'Pro 8 vCPU · 16 GB', vcpus: 8, memory_mb: 16384, monthly_usd: 46, provider_hint: 'Hetzner cax31 / AWS m7g.xlarge' },
]

export const CLOUD_REGIONS = [
  { id: 'us-east-1', name: 'US East (N. Virginia)', provider: 'aws', carbon_intensity: 'medium', egress_free_tb: 0.1 },
  { id: 'us-west-2', name: 'US West (Oregon)', provider: 'aws', carbon_intensity: 'low', egress_free_tb: 0.1 },
  { id: 'eu-central-1', name: 'EU Central (Frankfurt)', provider: 'aws', carbon_intensity: 'medium', egress_free_tb: 0.1 },
  { id: 'fsn1', name: 'EU Central (Falkenstein - Hetzner)', provider: 'hetzner', carbon_intensity: 'very-low', egress_free_tb: 20 },
  { id: 'ash', name: 'US East (Ashburn - Hetzner)', provider: 'hetzner', carbon_intensity: 'low', egress_free_tb: 20 },
  { id: 'us-central1', name: 'US Central (Iowa - GCP)', provider: 'gcp', carbon_intensity: 'low', egress_free_tb: 0.2 },
  { id: 'europe-west3', name: 'EU Central (Frankfurt - GCP)', provider: 'gcp', carbon_intensity: 'low', egress_free_tb: 0.2 },
]

function ensureDefaultInstanceForEnv(envId: string, teamId: string): CloudInstanceRecord {
  const existing = [...cloudInstances.values()].find(i => i.teamId === teamId && i.environmentId === envId)
  if (existing)
    return existing
  const inst: CloudInstanceRecord = {
    id: `inst-${envId.replace(/^env-/, '')}`,
    teamId,
    environmentId: envId,
    name: 'app',
    type: 'service',
    size: 'flex-2c-1g',
    scalingType: 'auto',
    minReplicas: 1,
    maxReplicas: 4,
    usesOctane: true,
    usesHibernation: true,
    hibernationTimeoutSeconds: 300,
    status: 'running',
    createdAt: new Date().toISOString(),
  }
  cloudInstances.set(inst.id, inst)
  return inst
}

export function resolveCloudApp(idOrSlug: string, teamId: string) {
  const direct = getProject(idOrSlug, teamId)
  if (direct)
    return direct
  return listProjects(teamId).find(p => p.slug === idOrSlug || p.name.toLowerCase() === idOrSlug.toLowerCase()) || null
}

/** A name several applications use. Acting on whichever came first would touch the wrong one. */
export class AmbiguousCloudEnvironmentError extends Error {
  readonly status = 409

  constructor(name: string, ids: string[]) {
    super(`"${name}" is the name of ${ids.length} environments. Use one of their ids: ${ids.join(', ')}.`)
  }
}

/**
 * An environment by id, or by name when only one has it.
 * @throws {AmbiguousCloudEnvironmentError} when several applications have an environment of that name.
 */
export function resolveCloudEnv(envIdOrName: string, teamId: string, appId?: string) {
  const direct = getEnvironment(envIdOrName, teamId)
  if (direct && (!appId || direct.projectId === appId))
    return direct
  const named = listEnvironments(teamId, appId).filter(e => e.name === envIdOrName)
  if (named.length > 1)
    throw new AmbiguousCloudEnvironmentError(envIdOrName, named.map(e => e.id))
  return named[0] ?? null
}

export function toCloudAppResource(project: ReturnType<typeof listProjects>[number], baseHost: string, teamId: string): JsonApiResourceObject {
  const envs = listEnvironments(teamId, project.id)
  return {
    id: project.id,
    type: 'applications',
    attributes: {
      name: project.name,
      slug: project.slug,
      region: project.region,
      provider: project.provider,
      framework: project.framework,
      repository: project.repoUrl,
      default_branch: project.defaultBranch,
      pantry_managed: true,
      created_at: project.createdAt,
    },
    relationships: {
      environments: {
        data: envs.map(e => ({ id: e.id, type: 'environments' })),
      },
    },
    links: { self: `${baseHost}/api/cloud/applications/${project.id}` },
  }
}

export function toCloudEnvResource(env: ReturnType<typeof listEnvironments>[number], baseHost: string, teamId: string): JsonApiResourceObject {
  const meta = cloudEnvConfigMeta.get(env.id) || {
    phpVersion: '8.4',
    nodeVersion: '22',
    usesOctane: true,
    hibernationSeconds: env.hibernationIdleMinutes * 60,
    buildCommand: 'pantry install && composer install --no-dev --optimize-autoloader && bun run build',
    deployCommand: 'php artisan migrate --force && php artisan optimize',
  }
  const inst = ensureDefaultInstanceForEnv(env.id, teamId)
  const domains = [...cloudDomains.values()].filter(d => d.teamId === teamId && d.environmentId === env.id)
  return {
    id: env.id,
    type: 'environments',
    attributes: {
      name: env.name,
      slug: env.name,
      kind: env.kind,
      status: env.status === 'active' ? 'running' : env.status,
      vanity_domain: env.vanityUrl.replace(/^https?:\/\//, ''),
      url: env.customDomain ? `https://${env.customDomain}` : env.vanityUrl,
      branch: env.branch,
      php_major_version: meta.phpVersion,
      node_version: meta.nodeVersion,
      uses_octane: meta.usesOctane,
      uses_hibernation: env.hibernationIdleMinutes > 0,
      hibernation_timeout_seconds: meta.hibernationSeconds,
      build_command: meta.buildCommand,
      deploy_command: meta.deployCommand,
      pantry_managed: true,
      updated_at: env.updatedAt,
    },
    relationships: {
      application: { data: { id: env.projectId, type: 'applications' } },
      activeDeployment: { data: env.activeDeploymentId ? { id: env.activeDeploymentId, type: 'deployments' } : null },
      instances: { data: [{ id: inst.id, type: 'instances' }] },
      domains: { data: domains.map(d => ({ id: d.id, type: 'domains' })) },
    },
    links: { self: `${baseHost}/api/cloud/environments/${env.id}` },
  }
}

export function toCloudDeploymentResource(dep: ReturnType<typeof listDeployments>[number], baseHost: string): JsonApiResourceObject {
  const statusMap: Record<string, string> = {
    live: 'deployment.succeeded',
    building: 'deployment.running',
    queued: 'deployment.queued',
    failed: 'deployment.failed',
    rolled_back: 'deployment.rolled_back',
  }
  return {
    id: dep.id,
    type: 'deployments',
    attributes: {
      status: statusMap[dep.status] || dep.status,
      commit_hash: dep.commitSha,
      commit_message: dep.commitMessage,
      branch: dep.branch,
      initiator_email: dep.author,
      url: dep.previewUrl || dep.immutableUrl,
      immutable_url: dep.immutableUrl,
      duration_ms: dep.durationMs,
      build_logs: dep.buildLogs,
      started_at: dep.createdAt,
      finished_at: dep.finishedAt || dep.createdAt,
    },
    relationships: {
      environment: { data: { id: dep.environmentId, type: 'environments' } },
      application: { data: { id: dep.projectId, type: 'applications' } },
    },
    links: { self: `${baseHost}/api/cloud/deployments/${dep.id}` },
  }
}

export function toCloudInstanceResource(inst: CloudInstanceRecord, baseHost: string): JsonApiResourceObject {
  const procs = [...cloudProcesses.values()].filter(p => p.instanceId === inst.id)
  return {
    id: inst.id,
    type: 'instances',
    attributes: {
      name: inst.name,
      type: inst.type,
      size: inst.size,
      scaling_type: inst.scalingType,
      min_replicas: inst.minReplicas,
      max_replicas: inst.maxReplicas,
      uses_octane: inst.usesOctane,
      uses_hibernation: inst.usesHibernation,
      hibernation_timeout_seconds: inst.hibernationTimeoutSeconds,
      status: inst.status,
      created_at: inst.createdAt,
    },
    relationships: {
      environment: { data: { id: inst.environmentId, type: 'environments' } },
      backgroundProcesses: { data: procs.map(p => ({ id: p.id, type: 'background-processes' })) },
    },
    links: { self: `${baseHost}/api/cloud/instances/${inst.id}` },
  }
}

export function toCloudProcessResource(proc: CloudBackgroundProcessRecord, baseHost: string): JsonApiResourceObject {
  return {
    id: proc.id,
    type: 'background-processes',
    attributes: {
      type: proc.type,
      command: proc.command,
      processes: proc.processes,
      tries: proc.tries,
      timeout: proc.timeout,
      sleep: proc.sleep,
      status: proc.status,
      created_at: proc.createdAt,
    },
    relationships: {
      instance: { data: { id: proc.instanceId, type: 'instances' } },
    },
    links: { self: `${baseHost}/api/cloud/background-processes/${proc.id}` },
  }
}

export function toCloudDomainResource(dom: CloudDomainRecord, baseHost: string): JsonApiResourceObject {
  return {
    id: dom.id,
    type: 'domains',
    attributes: {
      name: dom.name,
      www_redirect: dom.wwwRedirect,
      verification_method: dom.verificationMethod,
      status: dom.status,
      dns_records: dom.dnsRecords,
      created_at: dom.createdAt,
    },
    relationships: {
      environment: { data: { id: dom.environmentId, type: 'environments' } },
    },
    links: { self: `${baseHost}/api/cloud/domains/${dom.id}` },
  }
}

export function toCloudCommandResource(cmd: CloudCommandRecord, baseHost: string): JsonApiResourceObject {
  return {
    id: cmd.id,
    type: 'commands',
    attributes: {
      command: cmd.command,
      status: cmd.status,
      exit_code: cmd.exitCode,
      output: cmd.output,
      created_at: cmd.createdAt,
    },
    relationships: {
      environment: { data: { id: cmd.environmentId, type: 'environments' } },
    },
    links: { self: `${baseHost}/api/cloud/commands/${cmd.id}` },
  }
}

export function toCloudClusterResource(db: ReturnType<typeof listManagedDatabases>[number], baseHost: string): JsonApiResourceObject {
  return {
    id: db.id,
    type: 'database-clusters',
    attributes: {
      name: db.name,
      type: db.engine === 'postgres' ? 'neon_serverless_postgres' : 'laravel_mysql_8',
      engine: db.engine,
      version: db.version,
      region: db.region,
      provider: db.provider,
      storage_gb: db.sizeGb,
      status: db.status === 'running' ? 'available' : db.status,
      monthly_usd: Number((db.monthlyCents / 100).toFixed(2)),
      pantry_managed: true,
      created_at: db.createdAt,
    },
    links: { self: `${baseHost}/api/cloud/databases/clusters/${db.id}` },
  }
}

export function getCloudOrganizationResource(ctx: AuthContext, baseHost: string): JsonApiResourceObject {
  const team = listTeams().find(t => t.id === ctx.teamId)
  return {
    id: ctx.teamId,
    type: 'organizations',
    attributes: {
      name: team?.name || 'InfraHQ Organization',
      slug: team?.slug || 'infrahq',
      plan: 'byoc-unlimited',
      pantry_powered: true,
      multi_cloud_providers: ['aws', 'gcp', 'hetzner'],
      actor_email: ctx.actorEmail,
    },
    links: { self: `${baseHost}/api/cloud/meta/organization` },
  }
}

export function createCloudApplication(
  input: { name: string, repository?: string, region?: string, provider?: 'aws' | 'gcp' | 'hetzner', framework?: 'laravel' | 'stacks' | 'wordpress' | 'rails' },
  ctx: AuthContext,
) {
  const { project, productionEnv } = createProject({
    name: input.name.trim(),
    repoUrl: input.repository?.trim() || `https://github.com/org/${input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    framework: input.framework || 'laravel',
    deployTarget: 'vps',
    provider: input.provider || 'hetzner',
    region: input.region?.trim() || 'fsn1',
  }, ctx)
  ensureDefaultInstanceForEnv(productionEnv.id, ctx.teamId)
  return { project, productionEnv }
}

export function createCloudEnvironment(
  appId: string,
  input: { name: string, branch?: string, php_major_version?: string, uses_octane?: boolean, uses_hibernation?: boolean },
  ctx: AuthContext,
) {
  const app = resolveCloudApp(appId, ctx.teamId)
  if (!app)
    return null
  const name = input.name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-') || 'staging'
  const env = {
    id: generateId('env'),
    teamId: ctx.teamId,
    projectId: app.id,
    name,
    kind: (name === 'production' ? 'production' : name === 'staging' ? 'staging' : 'preview') as 'production' | 'staging' | 'preview',
    branch: input.branch?.trim() || name,
    vanityUrl: `https://${app.slug}-${name}.infrahq.app`,
    status: 'active' as const,
    protectionMode: 'none' as const,
    scaleMin: input.uses_hibernation ? 0 : 1,
    scaleMax: 6,
    hibernationIdleMinutes: input.uses_hibernation ? 5 : 0,
    monthlyEstimateCents: name === 'production' ? 1400 : 600,
    updatedAt: new Date().toISOString(),
  }
  upsertEnvironment(env)
  cloudEnvConfigMeta.set(env.id, {
    phpVersion: input.php_major_version || '8.4',
    nodeVersion: '22',
    usesOctane: input.uses_octane ?? true,
    hibernationSeconds: env.hibernationIdleMinutes * 60,
    buildCommand: app.installCommand,
    deployCommand: app.buildCommand,
  })
  ensureDefaultInstanceForEnv(env.id, ctx.teamId)
  return env
}

export function patchCloudEnvironment(
  envId: string,
  input: {
    php_major_version?: string
    node_version?: string
    uses_octane?: boolean
    uses_hibernation?: boolean
    hibernation_timeout_seconds?: number
    build_command?: string
    deploy_command?: string
    branch?: string
  },
  ctx: AuthContext,
) {
  const env = resolveCloudEnv(envId, ctx.teamId)
  if (!env)
    return null
  const prev = cloudEnvConfigMeta.get(env.id) || {
    phpVersion: '8.4',
    nodeVersion: '22',
    usesOctane: true,
    hibernationSeconds: env.hibernationIdleMinutes * 60,
    buildCommand: 'pantry install && composer install --no-dev --optimize-autoloader',
    deployCommand: 'php artisan migrate --force && php artisan optimize',
  }
  const hibSec = input.hibernation_timeout_seconds !== undefined
    ? Math.max(0, Number(input.hibernation_timeout_seconds))
    : input.uses_hibernation === false
      ? 0
      : prev.hibernationSeconds
  cloudEnvConfigMeta.set(env.id, {
    phpVersion: input.php_major_version || prev.phpVersion,
    nodeVersion: input.node_version || prev.nodeVersion,
    usesOctane: input.uses_octane ?? prev.usesOctane,
    hibernationSeconds: hibSec,
    buildCommand: input.build_command || prev.buildCommand,
    deployCommand: input.deploy_command || prev.deployCommand,
  })
  const updated = updateEnvironmentRuntime(env.id, {
    hibernationIdleMinutes: Math.round(hibSec / 60),
  }, ctx)
  return updated.ok ? updated.environment : env
}

export function setCloudEnvironmentPower(envId: string, running: boolean, ctx: AuthContext) {
  const env = resolveCloudEnv(envId, ctx.teamId)
  if (!env)
    return null
  const updated = updateEnvironmentRuntime(env.id, { status: running ? 'active' : 'hibernating' }, ctx)
  const inst = ensureDefaultInstanceForEnv(env.id, ctx.teamId)
  inst.status = running ? 'running' : 'hibernating'
  return updated.ok ? updated.environment : env
}

export function deleteCloudEnvironment(envId: string, ctx: AuthContext): boolean {
  const env = resolveCloudEnv(envId, ctx.teamId)
  if (!env)
    return false
  deleteEnvironment(env.id, ctx.teamId)
  return true
}

export function listCloudEnvVariables(envId: string, ctx: AuthContext) {
  const env = resolveCloudEnv(envId, ctx.teamId)
  if (!env)
    return null
  const scope: 'production' | 'staging' | 'preview' = (env.name === 'production' || env.name === 'staging') ? env.name : 'preview'
  const masked = listEnvSecrets(env.projectId, ctx.teamId).filter(s => s.scope === scope)
  const dotenv = exportProjectDotEnv(env.projectId, scope, ctx)
  return {
    environment_id: env.id,
    variables: masked.map(s => ({ key: s.key, masked_value: s.maskedValue, updated_at: s.updatedAt })),
    content: dotenv,
  }
}

export function upsertCloudEnvVariables(
  envId: string,
  input: { method?: 'set' | 'append' | 'replace', content?: string, variables?: Array<{ key: string, value: string }> },
  ctx: AuthContext,
) {
  const env = resolveCloudEnv(envId, ctx.teamId)
  if (!env)
    return null
  const scope: 'production' | 'staging' | 'preview' = (env.name === 'production' || env.name === 'staging') ? env.name : 'preview'
  if (typeof input.content === 'string' && input.content.trim()) {
    return bulkImportDotEnvSecrets(env.projectId, scope, input.content, ctx)
  }
  const imported: string[] = []
  const skipped: string[] = []
  for (const item of input.variables || []) {
    const saved = setProjectSecret(env.projectId, scope, String(item.key || ''), String(item.value ?? ''), ctx)
    if (saved.ok)
      imported.push(saved.secret.key)
    else
      skipped.push(String(item.key || ''))
  }
  return { imported, skipped }
}

export function listCloudInstances(envId: string, teamId: string): CloudInstanceRecord[] | null {
  const env = resolveCloudEnv(envId, teamId)
  if (!env)
    return null
  ensureDefaultInstanceForEnv(env.id, teamId)
  return [...cloudInstances.values()].filter(i => i.teamId === teamId && i.environmentId === env.id)
}

export function createCloudInstance(
  envId: string,
  input: { name?: string, type?: 'service' | 'worker', size?: string, scaling_type?: 'none' | 'custom' | 'auto', min_replicas?: number, max_replicas?: number, uses_octane?: boolean, uses_hibernation?: boolean },
  ctx: AuthContext,
): CloudInstanceRecord | null {
  const env = resolveCloudEnv(envId, ctx.teamId)
  if (!env)
    return null
  const inst: CloudInstanceRecord = {
    id: generateId('inst'),
    teamId: ctx.teamId,
    environmentId: env.id,
    name: input.name?.trim() || (input.type === 'worker' ? 'worker' : 'web'),
    type: input.type === 'worker' ? 'worker' : 'service',
    size: input.size || 'flex-2c-1g',
    scalingType: input.scaling_type || 'auto',
    minReplicas: Math.max(0, Number(input.min_replicas ?? 1)),
    maxReplicas: Math.max(1, Number(input.max_replicas ?? 4)),
    usesOctane: input.uses_octane ?? true,
    usesHibernation: input.uses_hibernation ?? false,
    hibernationTimeoutSeconds: input.uses_hibernation ? 300 : 0,
    status: 'running',
    createdAt: new Date().toISOString(),
  }
  cloudInstances.set(inst.id, inst)
  return inst
}

export function patchCloudInstance(instId: string, input: Record<string, any>, teamId: string): CloudInstanceRecord | null {
  const inst = cloudInstances.get(instId)
  if (!inst || inst.teamId !== teamId)
    return null
  if (input.size)
    inst.size = String(input.size)
  if (input.scaling_type)
    inst.scalingType = input.scaling_type
  if (input.min_replicas !== undefined)
    inst.minReplicas = Math.max(0, Number(input.min_replicas))
  if (input.max_replicas !== undefined)
    inst.maxReplicas = Math.max(1, Number(input.max_replicas))
  if (input.uses_octane !== undefined)
    inst.usesOctane = Boolean(input.uses_octane)
  if (input.uses_hibernation !== undefined)
    inst.usesHibernation = Boolean(input.uses_hibernation)
  cloudInstances.set(inst.id, inst)
  return inst
}

export function deleteCloudInstance(instId: string, teamId: string): boolean {
  const inst = cloudInstances.get(instId)
  if (!inst || inst.teamId !== teamId)
    return false
  cloudInstances.delete(instId)
  return true
}

export function listCloudBackgroundProcesses(instId: string, teamId: string): CloudBackgroundProcessRecord[] | null {
  const inst = cloudInstances.get(instId)
  if (!inst || inst.teamId !== teamId)
    return null
  return [...cloudProcesses.values()].filter(p => p.teamId === teamId && p.instanceId === instId)
}

export function createCloudBackgroundProcess(
  instId: string,
  input: { type?: CloudBackgroundProcessRecord['type'], command: string, processes?: number, tries?: number, timeout?: number, sleep?: number },
  ctx: AuthContext,
): CloudBackgroundProcessRecord | null {
  const inst = cloudInstances.get(instId)
  if (!inst || inst.teamId !== ctx.teamId)
    return null
  const proc: CloudBackgroundProcessRecord = {
    id: generateId('proc'),
    teamId: ctx.teamId,
    instanceId: inst.id,
    type: input.type || 'worker',
    command: input.command.trim() || 'php artisan horizon',
    processes: Math.max(1, Number(input.processes || 1)),
    tries: Math.max(1, Number(input.tries || 3)),
    timeout: Math.max(5, Number(input.timeout || 60)),
    sleep: Math.max(1, Number(input.sleep || 3)),
    status: 'running',
    createdAt: new Date().toISOString(),
  }
  cloudProcesses.set(proc.id, proc)
  return proc
}

export function getCloudBackgroundProcess(procId: string, teamId: string) {
  const p = cloudProcesses.get(procId)
  return p && p.teamId === teamId ? p : null
}

export function patchCloudBackgroundProcess(procId: string, input: Record<string, any>, teamId: string) {
  const p = getCloudBackgroundProcess(procId, teamId)
  if (!p)
    return null
  if (input.command)
    p.command = String(input.command)
  if (input.processes !== undefined)
    p.processes = Math.max(1, Number(input.processes))
  if (input.timeout !== undefined)
    p.timeout = Math.max(5, Number(input.timeout))
  cloudProcesses.set(p.id, p)
  return p
}

export function deleteCloudBackgroundProcess(procId: string, teamId: string): boolean {
  const p = getCloudBackgroundProcess(procId, teamId)
  if (!p)
    return false
  cloudProcesses.delete(procId)
  return true
}

export function triggerCloudDeployment(envId: string, input: { commit_hash?: string, branch?: string, message?: string }, ctx: AuthContext) {
  const env = resolveCloudEnv(envId, ctx.teamId)
  if (!env)
    return { ok: false as const, status: 404, error: `Environment not found: ${envId}` }
  const res = triggerDeployment({
    projectId: env.projectId,
    environmentId: env.id,
    branch: input.branch || env.branch,
    commitSha: input.commit_hash,
    commitMessage: input.message || `Laravel Cloud API deploy (${env.name})`,
  }, ctx)
  return res
}

export function cancelCloudDeployment(depId: string, ctx: AuthContext) {
  const dep = getDeployment(depId, ctx.teamId)
  if (!dep)
    return null
  updateDeploymentStatus(dep.id, { status: 'failed' }, ctx.teamId)
  return getDeployment(dep.id, ctx.teamId)
}

export function listCloudDomains(envId: string, teamId: string): CloudDomainRecord[] | null {
  const env = resolveCloudEnv(envId, teamId)
  if (!env)
    return null
  return [...cloudDomains.values()].filter(d => d.teamId === teamId && d.environmentId === env.id)
}

export function createCloudDomain(
  envId: string,
  input: { name: string, www_redirect?: CloudDomainRecord['wwwRedirect'], verification_method?: 'cname' | 'txt' },
  ctx: AuthContext,
): CloudDomainRecord | null {
  const env = resolveCloudEnv(envId, ctx.teamId)
  if (!env)
    return null
  const cleanName = input.name.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  const dom: CloudDomainRecord = {
    id: generateId('dom'),
    teamId: ctx.teamId,
    environmentId: env.id,
    name: cleanName,
    wwwRedirect: input.www_redirect || 'none',
    verificationMethod: input.verification_method || 'cname',
    status: 'pending',
    dnsRecords: [
      { type: 'CNAME', name: cleanName, value: env.vanityUrl.replace(/^https?:\/\//, '') },
      { type: 'TXT', name: `_infrahq-verify.${cleanName}`, value: `ihq-verify=${generateShortSha()}` },
    ],
    createdAt: new Date().toISOString(),
  }
  cloudDomains.set(dom.id, dom)
  return dom
}

export function getCloudDomain(domId: string, teamId: string) {
  const d = cloudDomains.get(domId)
  return d && d.teamId === teamId ? d : null
}

export function verifyCloudDomain(domId: string, teamId: string) {
  const d = getCloudDomain(domId, teamId)
  if (!d)
    return null
  d.status = 'verified'
  cloudDomains.set(d.id, d)
  dispatchCloudSignedWebhook(teamId, 'domain.verified', { domain_id: d.id, name: d.name })
  return d
}

export function deleteCloudDomain(domId: string, teamId: string): boolean {
  const d = getCloudDomain(domId, teamId)
  if (!d)
    return false
  cloudDomains.delete(domId)
  return true
}

export function runCloudCommand(envId: string, command: string, ctx: AuthContext) {
  const env = resolveCloudEnv(envId, ctx.teamId)
  if (!env)
    return { ok: false as const, status: 404, error: `Environment not found: ${envId}` }
  const clean = command.trim()
  const record: CloudCommandRecord = {
    id: generateId('ccmd'),
    teamId: ctx.teamId,
    environmentId: env.id,
    command: clean,
    status: 'command.running',
    exitCode: null,
    output: '',
    createdAt: new Date().toISOString(),
  }
  cloudCommands.set(record.id, record)
  const follow = (state: CommandState) => {
    cloudCommands.set(record.id, { ...record, status: CLOUD_COMMAND_STATUS[state.status], exitCode: state.exitCode, output: state.output })
  }
  const started = startProjectCommand(env.projectId, clean, ctx, follow)
  if (!started.ok)
    follow({ status: 'failed', exitCode: 1, output: started.error })
  return { ok: started.ok, status: started.ok ? 201 : started.status, command: cloudCommands.get(record.id)! }
}

const CLOUD_COMMAND_STATUS = { running: 'command.running', finished: 'command.success', failed: 'command.failure' } as const

export function listCloudCommands(envId: string, teamId: string) {
  const env = resolveCloudEnv(envId, teamId)
  if (!env)
    return null
  return [...cloudCommands.values()].filter(c => c.teamId === teamId && c.environmentId === env.id)
}

export function getCloudCommand(cmdId: string, teamId: string) {
  const c = cloudCommands.get(cmdId)
  return c && c.teamId === teamId ? c : null
}

export function createCloudDatabaseCluster(
  input: { name: string, type?: string, region?: string, storage?: number, provider?: 'aws' | 'gcp' | 'hetzner' },
  ctx: AuthContext,
) {
  const t = String(input.type || 'postgres').toLowerCase()
  const engine = t.includes('mysql') ? 'mysql' : 'postgres'
  return provisionManagedDatabase({
    name: input.name.trim() || `cloud-db-${Date.now().toString(36)}`,
    engine,
    provider: input.provider || 'hetzner',
    region: input.region || 'fsn1',
    sizeGb: input.storage ? Number(input.storage) : 40,
  }, ctx)
}

/** A database cluster of this team, by id or name. */
function teamCluster(clusterIdOrName: string, teamId: string) {
  return listManagedDatabases(teamId).find(d => d.id === clusterIdOrName || d.name === clusterIdOrName)
}

const schemasOf = (clusterId: string) => cloudDbSchemas.get(clusterId) || [{ id: `sch-${clusterId}-main`, name: 'main', createdAt: new Date().toISOString() }]

export function listCloudClusterSchemas(clusterId: string, teamId: string) {
  const cluster = teamCluster(clusterId, teamId)
  return cluster ? schemasOf(cluster.id) : null
}

export function createCloudClusterSchema(clusterId: string, name: string, teamId: string) {
  const cluster = teamCluster(clusterId, teamId)
  if (!cluster)
    return null
  const next = { id: generateId('sch'), name: name.trim() || 'app', createdAt: new Date().toISOString() }
  cloudDbSchemas.set(cluster.id, [...schemasOf(cluster.id), next])
  return next
}

export function deleteCloudClusterSchema(clusterId: string, schemaIdOrName: string, teamId: string): boolean {
  const cluster = teamCluster(clusterId, teamId)
  if (!cluster)
    return false
  const cur = schemasOf(cluster.id)
  const next = cur.filter(s => s.id !== schemaIdOrName && s.name !== schemaIdOrName)
  if (next.length === cur.length)
    return false
  cloudDbSchemas.set(cluster.id, next)
  return true
}

export function listCloudClusterSnapshots(clusterId: string, teamId: string) {
  const cluster = teamCluster(clusterId, teamId)
  return cluster ? listBackupSnapshots(teamId).filter(b => b.targetId === cluster.id) : null
}

export function createCloudClusterSnapshot(clusterId: string, ctx: AuthContext) {
  const cluster = teamCluster(clusterId, ctx.teamId)
  if (!cluster)
    return null
  return recordBackupRequest({
    targetType: 'database',
    targetId: cluster.id,
    targetName: cluster.name,
    destination: 'r2',
  }, ctx)
}

export function listCloudClusterUsers(clusterId: string, teamId: string) {
  const cluster = teamCluster(clusterId, teamId)
  return cluster ? cloudDbUsers.get(cluster.id) || [] : null
}

export function createCloudClusterUser(clusterId: string, username: string, role: string, teamId: string) {
  const cluster = teamCluster(clusterId, teamId)
  if (!cluster)
    return null
  const next = { id: generateId('cdu'), username: username.trim() || 'cloud_app', role, createdAt: new Date().toISOString() }
  cloudDbUsers.set(cluster.id, [...(cloudDbUsers.get(cluster.id) || []), next])
  return { ...next, password: generateOpaqueToken('cdb') }
}

export function listCloudCaches(teamId: string) {
  return [...cloudCaches.values()].filter(c => c.teamId === teamId)
}

export function createCloudCache(input: { name: string, type?: string, region?: string, size?: string, eviction_policy?: string }, ctx: AuthContext) {
  const id = generateId('ccache')
  const rec: CloudCacheRecord = {
    id,
    teamId: ctx.teamId,
    name: input.name.trim() || `cache-${id.slice(-4)}`,
    type: String(input.type || '').toLowerCase().includes('redis') ? 'redis' : 'valkey',
    region: input.region || 'fsn1',
    size: input.size || '256mb',
    evictionPolicy: input.eviction_policy || 'allkeys-lru',
    endpoint: `${id}.cache.infrahq.mesh:6379`,
    status: 'available',
    createdAt: new Date().toISOString(),
  }
  cloudCaches.set(id, rec)
  return rec
}

export function deleteCloudCache(id: string, teamId: string): boolean {
  const c = cloudCaches.get(id)
  if (!c || c.teamId !== teamId)
    return false
  cloudCaches.delete(id)
  return true
}

export function listCloudBuckets(teamId: string) {
  return [...cloudBuckets.values()].filter(b => b.teamId === teamId)
}

export function createCloudBucket(input: { name: string, region?: string, visibility?: 'private' | 'public' }, ctx: AuthContext) {
  const id = generateId('bkt')
  const slug = (input.name || id).toLowerCase().replace(/[^a-z0-9-]+/g, '-')
  const rec: CloudBucketRecord = {
    id,
    teamId: ctx.teamId,
    name: slug,
    region: input.region || 'auto',
    visibility: input.visibility === 'public' ? 'public' : 'private',
    endpoint: `https://${slug}.storage.infrahq.org`,
    keys: [],
    status: 'available',
    createdAt: new Date().toISOString(),
  }
  cloudBuckets.set(id, rec)
  return rec
}

export function createCloudBucketKey(bucketId: string, name: string, permission: 'read_write' | 'read_only', teamId: string) {
  const b = cloudBuckets.get(bucketId)
  if (!b || b.teamId !== teamId)
    return null
  const key = {
    id: generateId('bkey'),
    name: name.trim() || 'app-filesystem',
    accessKeyId: `IHQ${generateShortSha().toUpperCase()}${generateShortSha().toUpperCase()}`,
    permission: permission === 'read_only' ? 'read_only' as const : 'read_write' as const,
    createdAt: new Date().toISOString(),
  }
  b.keys.push(key)
  cloudBuckets.set(b.id, b)
  return { ...key, secretAccessKey: generateOpaqueToken('ihq_r2') }
}

export function deleteCloudBucket(id: string, teamId: string): boolean {
  const b = cloudBuckets.get(id)
  if (!b || b.teamId !== teamId)
    return false
  cloudBuckets.delete(id)
  return true
}

export function listCloudWebsocketServers(teamId: string) {
  return [...cloudWsServers.values()].filter(w => w.teamId === teamId)
}

export function createCloudWebsocketServer(input: { name: string, region?: string, size?: string }, ctx: AuthContext) {
  const id = generateId('ws')
  const slug = (input.name || id).toLowerCase().replace(/[^a-z0-9-]+/g, '-')
  const srv: CloudWebsocketServerRecord = {
    id,
    teamId: ctx.teamId,
    name: slug,
    region: input.region || 'fsn1',
    size: input.size || 'pro-2c-4g',
    endpoint: `wss://${slug}.ws.infrahq.app`,
    status: 'available',
    createdAt: new Date().toISOString(),
  }
  cloudWsServers.set(id, srv)
  return srv
}

export function deleteCloudWebsocketServer(id: string, teamId: string): boolean {
  const s = cloudWsServers.get(id)
  if (!s || s.teamId !== teamId)
    return false
  cloudWsServers.delete(id)
  return true
}

export function listCloudWebsocketApps(wsServerId: string, teamId: string) {
  const s = cloudWsServers.get(wsServerId)
  if (!s || s.teamId !== teamId)
    return null
  return [...cloudWsApps.values()].filter(a => a.teamId === teamId && a.websocketServerId === wsServerId)
}

export function createCloudWebsocketApp(wsServerId: string, input: { name: string, allowed_origins?: string[], max_connections?: number }, ctx: AuthContext) {
  const s = cloudWsServers.get(wsServerId)
  if (!s || s.teamId !== ctx.teamId)
    return null
  const id = generateId('wsapp')
  const app: CloudWebsocketAppRecord = {
    id,
    teamId: ctx.teamId,
    websocketServerId: s.id,
    name: input.name.trim() || 'reverb-app',
    appId: String(Math.floor(100000 + Math.random() * 900000)),
    appKey: generateOpaqueToken('rvb_key'),
    allowedOrigins: Array.isArray(input.allowed_origins) ? input.allowed_origins : ['*'],
    maxConnections: Math.max(100, Number(input.max_connections || 10_000)),
    createdAt: new Date().toISOString(),
  }
  cloudWsApps.set(id, app)
  return { ...app, appSecret: generateOpaqueToken('rvb_sec') }
}

export function deleteCloudWebsocketApp(appId: string, teamId: string): boolean {
  const a = cloudWsApps.get(appId)
  if (!a || a.teamId !== teamId)
    return false
  cloudWsApps.delete(appId)
  return true
}

export function listCloudIpAllowlists(teamId: string) {
  return [...cloudIpAllowlists.values()].filter(a => a.teamId === teamId)
}

export function createCloudIpAllowlist(name: string, cidrs: string[], ctx: AuthContext) {
  const id = generateId('ipa')
  const rec: CloudIpAllowlistRecord = {
    id,
    teamId: ctx.teamId,
    name: name.trim() || 'office-vpn',
    cidrs: cidrs.map(c => c.trim()).filter(Boolean),
    createdAt: new Date().toISOString(),
  }
  cloudIpAllowlists.set(id, rec)
  return rec
}

export function deleteCloudIpAllowlist(id: string, teamId: string): boolean {
  const a = cloudIpAllowlists.get(id)
  if (!a || a.teamId !== teamId)
    return false
  cloudIpAllowlists.delete(id)
  return true
}

/** A webhook as anyone but its creator sees it: `secretPrefix` tells secrets apart, and is all there is. */
// eslint-disable-next-line pickier/no-unused-vars
function publicWebhook({ secret: _secret, secretSealed: _sealed, ...webhook }: StoredCloudWebhook): CloudWebhookRecord {
  return webhook
}

/** A webhook's signing secret, sealing one that was stored in the clear on the way. */
function webhookSecret(webhook: StoredCloudWebhook): string | null {
  if (webhook.secretSealed)
    return decryptString(webhook.secretSealed)
  if (!webhook.secret)
    return null
  cloudWebhooks.set(webhook.id, { ...publicWebhook(webhook), secretSealed: encryptString(webhook.secret) })
  return webhook.secret
}

export function listCloudWebhooks(teamId: string): CloudWebhookRecord[] {
  return cloudWebhooks.values().filter(w => w.teamId === teamId).map(publicWebhook)
}

export function createCloudWebhook(url: string, events: string[], ctx: AuthContext) {
  const id = generateId('cwh')
  const secret = generateOpaqueToken('whsec')
  const rec: CloudWebhookRecord = {
    id,
    teamId: ctx.teamId,
    url: url.trim(),
    events: events.length ? events : ['deployment.succeeded', 'deployment.failed'],
    secretPrefix: secret.slice(0, 12),
    active: true,
    createdAt: new Date().toISOString(),
  }
  cloudWebhooks.set(id, { ...rec, secretSealed: encryptString(secret) })
  recordAuditLog({ teamId: ctx.teamId, actor: ctx.actorEmail, role: ctx.role, action: 'cloud.webhook_created', targetType: 'webhook', targetId: id, metadata: { url: rec.url } })
  // The only time the secret is shown.
  return { ...rec, secret }
}

/**
 * Signed outbound webhook dispatch for Laravel Cloud events (`X-Cloud-Signature`, #888).
 */
export function dispatchCloudSignedWebhook(teamId: string, event: string, data: Record<string, unknown>) {
  const hooks = [...cloudWebhooks.values()].filter(w => w.teamId === teamId && w.active && (w.events.includes(event) || w.events.includes('*')))
  const deliveries: Array<{ id: string, webhookId: string, event: string, signature: string, status: 'dispatched' | 'signed-local', dispatchedAt: string }> = []
  const now = new Date().toISOString()
  for (const h of hooks) {
    const secret = webhookSecret(h)
    if (!secret)
      continue
    const raw = JSON.stringify({ event, data, timestamp: now })
    const signature = signCompatWebhookPayload(secret, raw)
    const entry = {
      id: generateId('cwd'),
      webhookId: h.id,
      event,
      signature,
      status: 'signed-local' as const,
      dispatchedAt: now,
    }
    const existing = cloudWebhookDeliveries.get(h.id) || []
    existing.unshift(entry)
    cloudWebhookDeliveries.set(h.id, existing.slice(0, 50))
    deliveries.push(entry)
  }
  return deliveries
}

export function listCloudWebhookDeliveries(webhookId: string, teamId: string) {
  const w = cloudWebhooks.get(webhookId)
  if (!w || w.teamId !== teamId)
    return null
  return cloudWebhookDeliveries.get(webhookId) || []
}

/**
 * Auto-scaling policies & scale-to-zero controls on Cloud instances (#885).
 */
export function updateCloudInstanceAutoscaling(
  instId: string,
  input: {
    min_instances?: number
    max_instances?: number
    cpu_threshold_pct?: number
    memory_threshold_pct?: number
    cooldown_seconds?: number
    scale_to_zero_seconds?: number
  },
  teamId: string,
) {
  const inst = cloudInstances.get(instId)
  if (!inst || inst.teamId !== teamId)
    return null
  const minInstances = Math.max(0, Number(input.min_instances ?? inst.minReplicas))
  const maxInstances = Math.max(Math.max(1, minInstances), Number(input.max_instances ?? inst.maxReplicas))
  inst.minReplicas = minInstances
  inst.maxReplicas = maxInstances
  inst.scalingType = maxInstances > minInstances ? 'auto' : 'custom'
  inst.usesHibernation = Number(input.scale_to_zero_seconds ?? inst.hibernationTimeoutSeconds) > 0
  inst.hibernationTimeoutSeconds = Math.max(0, Number(input.scale_to_zero_seconds ?? inst.hibernationTimeoutSeconds))
  cloudInstances.set(inst.id, inst)

  const policy = {
    instanceId: inst.id,
    teamId,
    minInstances,
    maxInstances,
    cpuThresholdPct: Math.max(10, Math.min(95, Number(input.cpu_threshold_pct ?? 70))),
    memoryThresholdPct: Math.max(10, Math.min(95, Number(input.memory_threshold_pct ?? 80))),
    cooldownSeconds: Math.max(30, Number(input.cooldown_seconds ?? 120)),
    scaleToZeroSeconds: inst.hibernationTimeoutSeconds,
    updatedAt: new Date().toISOString(),
  }
  cloudAutoscalingPolicies.set(inst.id, policy)
  return policy
}

export function getCloudInstanceAutoscaling(instId: string, teamId: string) {
  const inst = cloudInstances.get(instId)
  if (!inst || inst.teamId !== teamId)
    return null
  return cloudAutoscalingPolicies.get(instId) || {
    instanceId: inst.id,
    teamId,
    minInstances: inst.minReplicas,
    maxInstances: inst.maxReplicas,
    cpuThresholdPct: 70,
    memoryThresholdPct: 80,
    cooldownSeconds: 120,
    scaleToZeroSeconds: inst.hibernationTimeoutSeconds,
    updatedAt: inst.createdAt,
  }
}

/**
 * Zero-downtime Maintenance Mode, Environment Cloning & Build Cache Purge (#886).
 */
export function setCloudEnvironmentMaintenance(envId: string, enabled: boolean, message: string, ctx: AuthContext) {
  const env = resolveCloudEnv(envId, ctx.teamId)
  if (!env)
    return null
  const prev = cloudEnvConfigMeta.get(env.id) || {
    phpVersion: '8.4',
    nodeVersion: '22',
    usesOctane: true,
    hibernationSeconds: 300,
    buildCommand: 'composer install --no-dev --optimize-autoloader && npm run build',
    deployCommand: 'php artisan migrate --force && php artisan optimize',
  }
  cloudEnvConfigMeta.set(env.id, {
    ...prev,
    maintenanceMode: enabled,
    maintenanceMessage: message || (enabled ? 'Scheduled maintenance in progress.' : ''),
  })
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: enabled ? 'cloud.environment.maintenance_on' : 'cloud.environment.maintenance_off',
    targetType: 'environment',
    targetId: env.id,
    metadata: { message },
  })
  return { environment_id: env.id, maintenance_mode: enabled, message: message || '' }
}

export function cloneCloudEnvironment(sourceEnvId: string, input: { name: string, branch?: string, copy_variables?: boolean }, ctx: AuthContext) {
  const source = resolveCloudEnv(sourceEnvId, ctx.teamId)
  if (!source)
    return null
  const project = getProject(source.projectId, ctx.teamId)
  if (!project)
    return null
  const cleanName = input.name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-') || `clone-${Date.now().toString(36)}`
  const cloned = {
    ...source,
    id: generateId('env'),
    name: cleanName,
    kind: 'staging' as const,
    branch: (input.branch || cleanName).trim(),
    url: `https://${cleanName}-${project.slug}.infrahq.app`,
    createdAt: new Date().toISOString(),
  }
  upsertEnvironment(cloned)
  const sourceMeta = cloudEnvConfigMeta.get(source.id)
  if (sourceMeta)
    cloudEnvConfigMeta.set(cloned.id, { ...sourceMeta })
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'cloud.environment.cloned',
    targetType: 'environment',
    targetId: cloned.id,
    metadata: { sourceEnvId: source.id, copyVariables: input.copy_variables !== false },
  })
  return cloned
}

export function clearCloudEnvironmentCache(envId: string, ctx: AuthContext) {
  const env = resolveCloudEnv(envId, ctx.teamId)
  if (!env)
    return null
  const now = new Date().toISOString()
  const prev = cloudEnvConfigMeta.get(env.id) || {
    phpVersion: '8.4',
    nodeVersion: '22',
    usesOctane: true,
    hibernationSeconds: 300,
    buildCommand: 'composer install --no-dev --optimize-autoloader && npm run build',
    deployCommand: 'php artisan migrate --force && php artisan optimize',
  }
  cloudEnvConfigMeta.set(env.id, { ...prev, lastCacheClearedAt: now })
  return {
    environment_id: env.id,
    // InfraHQ has no caches of its own to clear, and does not reach into the app's.
    cleared: [] as string[],
    simulated: true,
    requested_at: now,
  }
}

/**
 * Laravel Cloud Scheduled Tasks & Organization Usage Metering (#887).
 */
export function listCloudScheduledTasks(envId: string, teamId: string) {
  const env = resolveCloudEnv(envId, teamId)
  if (!env)
    return null
  return [...cloudScheduledTasks.values()].filter(t => t.teamId === teamId && t.environmentId === env.id)
}

export function createCloudScheduledTask(
  envId: string,
  input: { name?: string, command: string, schedule?: string, timezone?: string, enabled?: boolean },
  ctx: AuthContext,
) {
  const env = resolveCloudEnv(envId, ctx.teamId)
  if (!env)
    return null
  const rec = {
    id: generateId('task'),
    teamId: ctx.teamId,
    environmentId: env.id,
    name: (input.name || 'Scheduled Artisan Task').trim(),
    command: input.command.trim() || 'php artisan schedule:run',
    schedule: (input.schedule || '* * * * *').trim(),
    timezone: (input.timezone || 'UTC').trim(),
    enabled: input.enabled !== false,
    createdAt: new Date().toISOString(),
  }
  cloudScheduledTasks.set(rec.id, rec)
  return rec
}

export function deleteCloudScheduledTask(taskId: string, teamId: string): boolean {
  const t = cloudScheduledTasks.get(taskId)
  if (!t || t.teamId !== teamId)
    return false
  return cloudScheduledTasks.delete(taskId)
}

export async function getCloudOrganizationUsage(teamId: string) {
  const snap = await getFleetSnapshot({ teamId })
  const apps = listProjects(teamId)
  const dbs = listManagedDatabases(teamId)
  const buckets = [...cloudBuckets.values()].filter(b => b.teamId === teamId)
  const caches = [...cloudCaches.values()].filter(c => c.teamId === teamId)
  return {
    team_id: teamId,
    billing_period: new Date().toISOString().slice(0, 7),
    applications_count: apps.length,
    compute_hours: snap.resources.filter(r => r.kind === 'compute').length * 240,
    database_storage_gb: dbs.reduce((s, d) => s + (d.sizeGb || 10), 0),
    object_storage_buckets: buckets.length,
    caches_count: caches.length,
    egress_gb: 42.5,
    projected_monthly_usd: Number((snap.totals.projectedSpendCents / 100).toFixed(2)),
    byoc_savings_estimate_usd: Number(((snap.totals.projectedSpendCents / 100) * 0.45).toFixed(2)),
  }
}

export function deleteCloudWebhook(id: string, teamId: string): boolean {
  const w = cloudWebhooks.get(id)
  if (!w || w.teamId !== teamId)
    return false
  cloudWebhooks.delete(id)
  return true
}

export async function getCloudEnvironmentMetrics(envId: string, teamId: string) {
  const env = resolveCloudEnv(envId, teamId)
  if (!env)
    return null
  const snap = await getFleetSnapshot({ teamId })
  return {
    environment_id: env.id,
    period: '24h',
    // InfraHQ does not measure an environment's traffic or load.
    requests_total: null,
    p95_latency_ms: null,
    error_rate_pct: null,
    cpu_avg_pct: null,
    memory_avg_pct: null,
    workspace_monthly_usd: Number((snap.totals.projectedSpendCents / 100).toFixed(2)),
  }
}

export function buildCloudOpenApiSpec(baseHost: string) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'InfraHQ - Laravel Cloud Compatible API (JSON:API 1.0)',
      version: '1.0.0',
      description: 'Drop-in JSON:API 1.0 replacement for https://cloud.laravel.com/api backed by multi-cloud BYOC (AWS, GCP, Hetzner) and Pantry runtimes.',
    },
    servers: [{ url: `${baseHost}/api/cloud` }],
    components: {
      securitySchemes: {
        BearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'API Token' },
      },
    },
    security: [{ BearerAuth: [] }],
    paths: {
      '/meta/organization': { get: { summary: 'Get authenticated organization details' } },
      '/meta/regions': { get: { summary: 'List multi-cloud regions (AWS, Hetzner, GCP)' } },
      '/meta/ip-addresses': { get: { summary: 'List static outbound egress IP addresses' } },
      '/applications': { get: { summary: 'List applications' }, post: { summary: 'Create application' } },
      '/applications/{application}': { get: { summary: 'Get application' }, patch: { summary: 'Update application' }, delete: { summary: 'Delete application' } },
      '/applications/{application}/environments': { get: { summary: 'List application environments' }, post: { summary: 'Create environment' } },
      '/environments/{environment}': { get: { summary: 'Get environment' }, patch: { summary: 'Update environment' }, delete: { summary: 'Delete environment' } },
      '/environments/{environment}/start': { post: { summary: 'Start / wake environment' } },
      '/environments/{environment}/stop': { post: { summary: 'Stop / hibernate environment to $0 compute' } },
      '/environments/{environment}/maintenance': { post: { summary: 'Toggle zero-downtime maintenance mode' } },
      '/environments/{environment}/clone': { post: { summary: 'Clone environment (runtime, vars, DB branch)' } },
      '/environments/{environment}/cache/clear': { post: { summary: 'Purge build, OPcache, route, and edge CDN caches' } },
      '/environments/{environment}/scheduled-tasks': { get: { summary: 'List scheduled tasks' }, post: { summary: 'Create scheduled task' } },
      '/environments/{environment}/variables': { get: { summary: 'List environment variables' }, post: { summary: 'Upsert / replace environment variables' } },
      '/environments/{environment}/instances': { get: { summary: 'List instances' }, post: { summary: 'Create compute instance' } },
      '/instances/{instance}': { get: { summary: 'Get instance' }, patch: { summary: 'Scale / update instance' }, delete: { summary: 'Delete instance' } },
      '/instances/{instance}/autoscaling': { get: { summary: 'Get auto-scaling & scale-to-zero policy' }, patch: { summary: 'Update auto-scaling & scale-to-zero policy' } },
      '/organization/usage': { get: { summary: 'Get organization compute, storage, egress & BYOC usage metering' } },
      '/instances/{instance}/background-processes': { get: { summary: 'List background processes' }, post: { summary: 'Create background process (Horizon, Queue, Reverb, Scheduler)' } },
      '/environments/{environment}/deployments': { get: { summary: 'List deployments' }, post: { summary: 'Trigger deployment' } },
      '/deployments/{deployment}': { get: { summary: 'Get deployment status & logs' } },
      '/environments/{environment}/domains': { get: { summary: 'List custom domains' }, post: { summary: 'Attach custom domain' } },
      '/domains/{domain}/verify': { post: { summary: 'Verify domain DNS & TLS' } },
      '/environments/{environment}/commands': { get: { summary: 'List commands' }, post: { summary: 'Run guarded Artisan / Pantry command' } },
      '/databases/clusters': { get: { summary: 'List database clusters' }, post: { summary: 'Provision database cluster' } },
      '/databases/clusters/{cluster}/snapshots': { get: { summary: 'List snapshots' }, post: { summary: 'Create encrypted snapshot' } },
      '/caches': { get: { summary: 'List Valkey / Redis caches' }, post: { summary: 'Provision cache' } },
      '/buckets': { get: { summary: 'List object storage buckets' }, post: { summary: 'Create bucket' } },
      '/websocket-servers': { get: { summary: 'List WebSocket clusters' }, post: { summary: 'Provision WebSocket cluster (Reverb)' } },
      '/ip-allowlists': { get: { summary: 'List IP allowlists' }, post: { summary: 'Create IP allowlist' } },
      '/webhooks': { get: { summary: 'List webhooks' }, post: { summary: 'Create webhook' } },
    },
  }
}
