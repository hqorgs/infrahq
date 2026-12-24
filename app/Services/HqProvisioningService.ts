/**
 * Deep 1-Click HQ Suite Provisioning Engine (`#526`-`#545`).
 *
 * Asks an HQ service for keys, stores them encrypted, sets them in the project's
 * environment and writes the DNS records the service needs.
 */
import type { FetchLike } from '../Support/crypto'
import type { HqServiceSlug } from '../Support/state-store'
import type { AuthContext } from '../Support/team-permissions'
import { encryptString, safeExternalFetch } from '../Support/crypto'
import {
  deleteEnvSecret,
  deleteHqConnection,
  listHqConnections,
  recordAuditLog,
  upsertHqConnection,
} from '../Support/state-store'
import { setProjectSecret } from './DeploymentEngineService'
import { addCloudflareRecord } from './DnsProviderService'
import { buildCommsHqDnsRecords } from './ServerlessAndAiService'

export interface HqProvisionStep {
  step: string
  status: 'done' | 'skipped' | 'warning'
  detail: string
}

export interface HqDnsRecord { type: string, name: string, value: string, created: boolean, error?: string }

export interface HqProvisionResult {
  ok: boolean
  service: HqServiceSlug
  projectSlug: string
  url: string
  error?: string
  injectedEnvKeys: string[]
  /** What the service needs, and whether InfraHQ wrote it. */
  dnsRecords: HqDnsRecord[]
  generatedConfigs: Record<string, string>
  steps: HqProvisionStep[]
}

const DEFAULT_HQ_URLS: Record<HqServiceSlug, string> = {
  bughq: 'https://bughq.org',
  loghq: 'https://loghq.org',
  analyticshq: 'https://analyticshq.org',
  statushq: 'https://statushq.org',
  commshq: 'https://commshq.org',
  searchhq: 'https://searchhq.org',
  storagehq: 'https://storagehq.org',
  supporthq: 'https://hq.support',
  projectshq: 'https://projectshq.org',
  mapshq: 'https://mapshq.org',
  reportshq: 'https://reportshq.org',
  hqorgs: 'https://hqorgs.com',
  guardian: 'https://guardian.hqorgs.com',
  vpn: 'https://vpn.hqorgs.com',
  reviewos: 'https://reviewos.org',
}

const PROVISION_PATHS: Partial<Record<HqServiceSlug, string>> = {
  bughq: '/api/v1/projects/provision',
  loghq: '/api/v1/projects/provision',
  analyticshq: '/api/v1/sites/provision',
  statushq: '/api/v1/monitors/provision-bundle',
  commshq: '/api/v1/domains/provision',
  searchhq: '/api/v1/indexes/provision',
  storagehq: '/api/v1/buckets/provision',
  supporthq: '/api/v1/portals/provision',
  projectshq: '/api/v1/projects/provision',
  mapshq: '/api/v1/keys/provision',
}

function envVarsForService(
  service: HqServiceSlug,
  url: string,
  projectSlug: string,
  domain: string,
  key: string,
  readKey: string,
): Record<string, string> {
  switch (service) {
    case 'bughq':
      return { BUGHQ_HOST: url, BUGHQ_PROJECT_ID: projectSlug, BUGHQ_KEY: key, BUGHQ_READ_KEY: readKey }
    case 'loghq':
      return { LOGHQ_BASE_URL: url, LOGHQ_PROJECT_ID: projectSlug, LOGHQ_KEY: key, LOGHQ_READ_KEY: readKey }
    case 'analyticshq':
      return { ANALYTICSHQ_URL: url, ANALYTICSHQ_SITE_ID: `${projectSlug}.${domain}`, ANALYTICSHQ_READ_KEY: readKey }
    case 'statushq':
      return { STATUSHQ_URL: url, STATUSHQ_KEY: key, STATUSHQ_READ_KEY: readKey }
    case 'commshq':
      return { COMMSHQ_URL: url, COMMSHQ_KEY: key, COMMSHQ_READ_KEY: readKey, MAIL_FROM_ADDRESS: `ops@${domain}` }
    case 'searchhq':
      return { SEARCH_ENGINE_DRIVER: 'searchhq', SEARCHHQ_URL: url, SEARCHHQ_KEY: key, SEARCHHQ_READ_KEY: readKey }
    case 'storagehq':
      return { STORAGEHQ_URL: url, STORAGEHQ_BUCKET: `${projectSlug}-assets`, STORAGEHQ_KEY: key, STORAGEHQ_READ_KEY: readKey }
    case 'supporthq':
      return { SUPPORTHQ_URL: url, SUPPORTHQ_PROJECT_ID: projectSlug, SUPPORTHQ_KEY: key, SUPPORTHQ_READ_KEY: readKey, SUPPORTHQ_ENABLED: 'true', SUPPORTHQ_MESSENGER: 'true' }
    case 'projectshq':
      return { PROJECTSHQ_URL: url, PROJECTSHQ_KEY: key }
    case 'mapshq':
      return { MAPSHQ_URL: url, MAPSHQ_PROJECT_ID: projectSlug, MAPSHQ_KEY: key, MAPSHQ_READ_KEY: readKey }
    case 'reportshq':
      return { REPORTSHQ_URL: url, REPORTSHQ_LICENSE: key }
    case 'hqorgs':
      return { HQORGS_URL: url, HQORGS_KEY: key }
    case 'guardian':
      return { GUARDIAN_URL: url, GUARDIAN_KEY: key }
    case 'vpn':
      return { VPN_URL: url, VPN_KEY: key }
    case 'reviewos':
      return { REVIEWOS_URL: url, REVIEWOS_KEY: key }
  }
}

export interface HqProvisionInput {
  service: HqServiceSlug
  projectId?: string
  projectSlug: string
  domain?: string
  url?: string
  /** Lets InfraHQ ask the service for keys. Without it there is nobody to ask. */
  orgToken?: string
  scopes?: Array<'production' | 'staging' | 'preview'>
  cloudflareZoneId?: string
  cloudflareToken?: string
}

/**
 * Sets a service up for a project: asks the service for keys, keeps them, puts
 * them in the project's environment and writes the DNS records it needs.
 *
 * Only the service can hand out keys that work. When it does not, nothing is
 * stored and an existing connection stays as it is.
 */
export async function provisionSingleHqService(
  input: HqProvisionInput,
  ctx: AuthContext,
  fetchImpl: FetchLike = fetch,
): Promise<HqProvisionResult> {
  const service = input.service
  const url = (input.url || DEFAULT_HQ_URLS[service] || `https://${service}.org`).replace(/\/+$/, '')
  const projectSlug = input.projectSlug.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-')
  const domain = (input.domain || '').trim().toLowerCase()
  const scopes = input.scopes?.length ? input.scopes : ['production' as const, 'staging' as const]
  const steps: HqProvisionStep[] = []
  const result = (over: Partial<HqProvisionResult>): HqProvisionResult => ({
    ok: false,
    service,
    projectSlug,
    url,
    injectedEnvKeys: [],
    dnsRecords: [],
    generatedConfigs: configsFor(service, url, projectSlug),
    steps,
    ...over,
  })
  const fail = (error: string) => {
    steps.push({ step: 'keys', status: 'warning', detail: error })
    return result({ error })
  }

  if (!projectSlug || !domain)
    return fail('Name the project and the domain it runs on.')
  if (!input.orgToken)
    return fail(`InfraHQ needs an HQ organization token to ask ${url} for keys. Without one, create a key there and connect ${service} with it.`)
  const provisionPath = PROVISION_PATHS[service]
  if (!provisionPath)
    return fail(`${url} cannot be set up from here. Create a key there and connect ${service} with it.`)

  let remote: { key?: string, readKey?: string, ingestKey?: string }
  try {
    const res = await safeExternalFetch(`${url}${provisionPath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'authorization': `Bearer ${input.orgToken}` },
      body: JSON.stringify({
        source: 'infrahq',
        projectSlug,
        domain,
        teamId: ctx.teamId,
        webhookRollbackUrl: `${(process.env.APP_URL || 'https://infrahq.org').replace(/\/+$/, '')}/api/hq/webhooks/inbound`,
      }),
    }, { fetchImpl, skipDnsInCustomFetch: fetchImpl !== fetch, timeoutMs: 5000 })
    if (!res.ok)
      return fail(`${url} refused to set ${service} up (HTTP ${res.status}).`)
    remote = await res.json() as typeof remote
  }
  catch (err) {
    return fail(`Could not reach ${url}: ${err instanceof Error ? err.message : 'no answer'}`)
  }
  const key = remote.key || remote.ingestKey
  if (!key)
    return fail(`${url} answered without a key.`)
  steps.push({ step: 'keys', status: 'done', detail: `${url} issued keys for ${projectSlug}` })

  const previous = listHqConnections(ctx.teamId).find(c => c.service === service)
  upsertHqConnection({
    id: previous?.id ?? `hqc-${ctx.teamId}-${service}`,
    teamId: ctx.teamId,
    service,
    url,
    projectSlug,
    keyEncrypted: encryptString(key),
    readKeyEncrypted: remote.readKey ? encryptString(remote.readKey) : undefined,
    status: 'connected',
    connectedAt: new Date().toISOString(),
  })
  steps.push({ step: 'store', status: 'done', detail: 'Keys stored encrypted' })

  const injectedEnvKeys: string[] = []
  if (input.projectId) {
    const values = Object.entries(envVarsForService(service, url, projectSlug, domain, key, remote.readKey ?? '')).filter(([, value]) => value)
    const refused = new Set<string>()
    for (const scope of scopes) {
      for (const [name, value] of values) {
        if (!setProjectSecret(input.projectId, scope, name, value, ctx).ok)
          refused.add(name)
        else if (!injectedEnvKeys.includes(name))
          injectedEnvKeys.push(name)
      }
    }
    steps.push(refused.size
      ? { step: 'environment', status: 'warning', detail: `Could not set ${[...refused].join(', ')}` }
      : { step: 'environment', status: 'done', detail: `Set ${injectedEnvKeys.length} variables in ${scopes.join(', ')}` })
  }
  else {
    steps.push({ step: 'environment', status: 'skipped', detail: 'No project was named, so no variables were set' })
  }

  const dnsRecords: HqDnsRecord[] = []
  for (const record of recordsFor(service, domain)) {
    const written = input.cloudflareZoneId && input.cloudflareToken
      ? await addCloudflareRecord({ zoneId: input.cloudflareZoneId, apiToken: input.cloudflareToken, type: record.type, name: record.name, content: record.value, ttl: record.ttl }, fetchImpl)
      : null
    dnsRecords.push({ type: record.type, name: record.name, value: record.value, created: written?.ok ?? false, ...(written && !written.ok ? { error: written.error } : {}) })
  }
  if (dnsRecords.length) {
    const missing = dnsRecords.filter(record => !record.created)
    steps.push(missing.length
      ? { step: 'dns', status: 'warning', detail: `Add ${missing.length} DNS record${missing.length === 1 ? '' : 's'} for ${domain} yourself: ${missing.map(r => `${r.type} ${r.name}`).join(', ')}` }
      : { step: 'dns', status: 'done', detail: `Wrote ${dnsRecords.length} DNS records for ${domain}` })
  }

  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'hq.service.provisioned',
    targetType: 'hq_connection',
    targetId: service,
    metadata: { projectSlug, domain, injectedCount: injectedEnvKeys.length, dnsCount: dnsRecords.filter(r => r.created).length },
  })
  return result({ ok: true, injectedEnvKeys, dnsRecords })
}

function recordsFor(service: HqServiceSlug, domain: string): ReturnType<typeof buildCommsHqDnsRecords> {
  if (service === 'commshq')
    return buildCommsHqDnsRecords(domain)
  return service === 'statushq' ? [{ type: 'CNAME', name: `status.${domain}`, value: 'edge.statushq.org', ttl: 300 }] : []
}

/** Files to put on a server by hand; nothing here is installed. */
function configsFor(service: HqServiceSlug, url: string, projectSlug: string): Record<string, string> {
  if (service === 'analyticshq') {
    return {
      'rpx-analytics-proxy.conf': [
        `# First-party AnalyticsHQ reverse proxy (zero ad-blocker drop-off)`,
        `route /_hq/a.js -> ${url}/a.js`,
        `route /_hq/e -> ${url}/api/events`,
      ].join('\n'),
    }
  }
  if (service === 'loghq') {
    return {
      'loghq-drain.toml': [
        `[sinks.loghq]`,
        `type = "http"`,
        `uri = "${url}/api/v1/ingest/${projectSlug}"`,
        `encoding.codec = "ndjson"`,
        `auth.strategy = "bearer"`,
      ].join('\n'),
    }
  }
  if (service === 'bughq') {
    return {
      'bughq-rollback-webhook.json': JSON.stringify({
        event: 'deploy.regression',
        target: `${(process.env.APP_URL || 'https://infrahq.org').replace(/\/+$/, '')}/api/hq/webhooks/inbound`,
        autoRollbackThresholdPct: 5,
      }, null, 2),
    }
  }
  return {}
}

export async function provisionFullHqStack(
  input: Omit<HqProvisionInput, 'service'> & { services?: HqServiceSlug[] },
  ctx: AuthContext,
  fetchImpl: FetchLike = fetch,
): Promise<{
  ok: boolean
  error?: string
  summary: { requested: number, provisioned: number, totalEnvKeys: number, totalDnsRecords: number }
  results: HqProvisionResult[]
}> {
  const { services, ...shared } = input
  const targets: HqServiceSlug[] = services?.length
    ? services
    : ['bughq', 'loghq', 'analyticshq', 'statushq', 'commshq', 'searchhq', 'storagehq', 'supporthq']
  const results = await Promise.all(targets.map(service => provisionSingleHqService({ ...shared, service }, ctx, fetchImpl)))
  const failed = results.filter(r => !r.ok)
  return {
    ok: failed.length === 0,
    ...(failed.length ? { error: `${failed.length} of ${targets.length} services were not set up. ${failed[0]!.error}` } : {}),
    summary: {
      requested: targets.length,
      provisioned: results.length - failed.length,
      totalEnvKeys: results.reduce((s, r) => s + r.injectedEnvKeys.length, 0),
      totalDnsRecords: results.reduce((s, r) => s + r.dnsRecords.filter(d => d.created).length, 0),
    },
    results,
  }
}

export async function verifyAllHqConnections(
  teamId: string,
  fetchImpl: FetchLike = fetch,
): Promise<{
  ok: boolean
  checked: number
  healthy: number
  probes: Array<{ service: HqServiceSlug, url: string, healthy: boolean, latencyMs: number, statusCode?: number, error?: string }>
}> {
  const conns = listHqConnections(teamId)
  const probes = await Promise.all(conns.map(async (c) => {
    const t0 = Date.now()
    try {
      const res = await safeExternalFetch(`${c.url.replace(/\/+$/, '')}/llms.txt`, { method: 'GET' }, {
        fetchImpl,
        skipDnsInCustomFetch: fetchImpl !== fetch,
        timeoutMs: 3500,
      })
      return {
        service: c.service,
        url: c.url,
        healthy: res.ok,
        latencyMs: Date.now() - t0,
        statusCode: res.status,
      }
    }
    catch (err) {
      return {
        service: c.service,
        url: c.url,
        healthy: false,
        latencyMs: Date.now() - t0,
        error: err instanceof Error ? err.message : 'probe failed',
      }
    }
  }))

  return {
    ok: true,
    checked: probes.length,
    healthy: probes.filter(p => p.healthy).length,
    probes,
  }
}

/** Asks the service for new keys. The old ones stay in place unless it hands some out. */
export async function rotateHqServiceKeys(
  input: HqProvisionInput,
  ctx: AuthContext,
  fetchImpl: FetchLike = fetch,
): Promise<HqProvisionResult> {
  const res = await provisionSingleHqService(input, ctx, fetchImpl)
  if (res.ok) {
    recordAuditLog({
      teamId: ctx.teamId,
      actor: ctx.actorEmail,
      role: ctx.role,
      action: 'hq.service.keys_rotated',
      targetType: 'hq_connection',
      targetId: input.service,
      metadata: { projectSlug: input.projectSlug, injectedCount: res.injectedEnvKeys.length },
    })
  }
  return res
}

export function teardownHqService(
  input: { service: HqServiceSlug, projectId?: string },
  ctx: AuthContext,
): { ok: boolean, removedEnvKeys: string[] } {
  const envMap = envVarsForService(input.service, DEFAULT_HQ_URLS[input.service], 'tmp', 'example.com', 'x', 'x')
  const removedEnvKeys: string[] = []
  if (input.projectId) {
    for (const scope of ['production', 'staging', 'preview'] as const) {
      for (const key of Object.keys(envMap)) {
        deleteEnvSecret(input.projectId, scope, key, ctx.teamId)
        if (!removedEnvKeys.includes(key))
          removedEnvKeys.push(key)
      }
    }
  }
  deleteHqConnection(ctx.teamId, input.service)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'hq.service.disconnected',
    targetType: 'hq_connection',
    targetId: input.service,
    metadata: { projectId: input.projectId, removedEnvKeys },
  })
  return { ok: true, removedEnvKeys }
}

// ---------------------------------------------------------------------------
// #960 Automatic Deploy Release Markers Across BugHQ, LogHQ, AnalyticsHQ & StatusHQ
// ---------------------------------------------------------------------------
export function emitDeployReleaseMarkersAcrossHq(input: {
  teamId: string
  projectSlug: string
  deploymentId: string
  commitSha: string
  environment: string
  actorEmail: string
}) {
  const conns = listHqConnections(input.teamId)
  const targets = ['bughq', 'loghq', 'analyticshq', 'statushq'] as const
  const now = new Date().toISOString()
  const markers = targets.map((svc) => {
    const conn = conns.find(c => c.service === svc)
    return {
      service: svc,
      url: conn?.url || DEFAULT_HQ_URLS[svc],
      connected: Boolean(conn),
      markerId: `${svc}-${input.deploymentId.slice(-6)}`,
      payload: {
        project: input.projectSlug,
        release: input.commitSha,
        environment: input.environment,
        deploymentId: input.deploymentId,
        actor: input.actorEmail,
        timestamp: now,
      },
    }
  })
  return { deploymentId: input.deploymentId, emittedCount: markers.length, markers }
}

// ---------------------------------------------------------------------------
// #961 BugHQ Regression Guard for Post-Deploy Auto-Rollback
// ---------------------------------------------------------------------------
export function evaluateBugHqRegressionGuard(input: {
  deploymentId: string
  releaseSha: string
  baselineErrorRatePerMin: number
  currentErrorRatePerMin: number
  minutesSinceDeploy: number
}): { triggerRollback: boolean, multiplier: number, reason: string } {
  if (input.minutesSinceDeploy > 15) {
    return { triggerRollback: false, multiplier: 1, reason: 'Outside 15-minute post-deploy BugHQ watch window.' }
  }
  const base = Math.max(0.1, input.baselineErrorRatePerMin)
  const multiplier = Number((input.currentErrorRatePerMin / base).toFixed(2))
  const triggerRollback = multiplier >= 3.0 && input.currentErrorRatePerMin >= 3
  return {
    triggerRollback,
    multiplier,
    reason: triggerRollback
      ? `BugHQ fatal error rate jumped ${multiplier}x (${input.currentErrorRatePerMin}/min vs ${input.baselineErrorRatePerMin}/min) on release ${input.releaseSha}; automatic rollback triggered.`
      : `Post-deploy error rate within safe envelope (${multiplier}x baseline).`,
  }
}

// ---------------------------------------------------------------------------
// #966 HQ.support Contextual Ticket Escalation with Sanitized Diagnostics
// ---------------------------------------------------------------------------
export function buildSupportHqEscalationTicket(input: {
  teamId: string
  subject: string
  resourceType: 'deployment' | 'server' | 'database'
  resourceId: string
  sanitizedLogs: string
  region?: string
}) {
  return {
    ticketDraftId: `sup-${Date.now().toString(36)}`,
    supportHqUrl: `${DEFAULT_HQ_URLS.supporthq}/tickets/new`,
    teamId: input.teamId,
    subject: input.subject,
    severity: 'high',
    diagnostics: {
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      region: input.region || 'multi-cloud',
      logExcerpt: input.sanitizedLogs.slice(0, 2000),
      attachedAt: new Date().toISOString(),
    },
  }
}
