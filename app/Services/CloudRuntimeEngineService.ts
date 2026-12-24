/**
 * Real Cloud Provider Adapters, Built-in Turborepo/Bun Remote Build Cache,
 * Rootless BuildKit/rpx Orchestrator, PITR, ACME Wildcard, pgtune, Monorepo
 * Affected-Graph, Metric-Driven Canary, Mesh DNS, Edge Image, Cron Lease &
 * GeoDNS Runtime Engine (`#426`-`#445`).
 */
import type { AwsKeys } from './CloudAccountAccess'
import type { FetchLike } from '../Support/crypto'
import { createHash, createHmac } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { safeExternalFetch } from '../Support/crypto'

// ---------------------------------------------------------------------------
// #426 Real Hetzner Cloud REST v1 Adapter
// ---------------------------------------------------------------------------
export async function provisionHetznerServerLive(input: {
  token?: string
  name: string
  serverType: string
  location: string
  image?: string
  sshKeys?: string[]
  userData?: string
}, fetchImpl: FetchLike = fetch): Promise<{ ok: boolean, mode: 'live' | 'dry-run', serverId?: string, ipv4?: string, error?: string }> {
  if (!input.token?.trim()) {
    return { ok: true, mode: 'dry-run', serverId: `hetz-dry-${Date.now().toString(36)}`, ipv4: '198.51.100.42' }
  }
  const res = await safeExternalFetch('https://api.hetzner.cloud/v1/servers', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${input.token.trim()}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      name: input.name,
      server_type: input.serverType,
      location: input.location,
      image: input.image || 'ubuntu-24.04',
      ssh_keys: input.sshKeys || [],
      user_data: input.userData || '',
    }),
  }, { fetchImpl, skipDnsInCustomFetch: fetchImpl !== fetch, timeoutMs: 10_000 })

  const data = await res.json().catch(() => ({})) as any
  if (!res.ok)
    return { ok: false, mode: 'live', error: data?.error?.message || `Hetzner HTTP ${res.status}` }
  return {
    ok: true,
    mode: 'live',
    serverId: String(data?.server?.id || ''),
    ipv4: String(data?.server?.public_net?.ipv4?.ip || ''),
  }
}

// ---------------------------------------------------------------------------
// #427 Real AWS SigV4 Native Fetch Signer (Zero Bloated SDK)
// ---------------------------------------------------------------------------
export function signAwsSigV4Request(input: {
  method: string
  url: string
  region: string
  service: string
  accessKeyId: string
  secretAccessKey: string
  body?: string
  amzDate?: string
}): Record<string, string> {
  const parsed = new URL(input.url)
  const method = input.method.toUpperCase()
  const body = input.body || ''
  const amzDate = input.amzDate || new Date().toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const payloadHash = createHash('sha256').update(body).digest('hex')
  const canonicalHeaders = `host:${parsed.host}\nx-amz-date:${amzDate}\n`
  const signedHeaders = 'host;x-amz-date'
  const canonicalRequest = [
    method,
    parsed.pathname || '/',
    parsed.searchParams.toString(),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n')

  const credentialScope = `${dateStamp}/${input.region}/${input.service}/aws4_request`
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    createHash('sha256').update(canonicalRequest).digest('hex'),
  ].join('\n')

  const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest()
  const kDate = hmac(`AWS4${input.secretAccessKey}`, dateStamp)
  const kRegion = hmac(kDate, input.region)
  const kService = hmac(kRegion, input.service)
  const kSigning = hmac(kService, 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex')

  return {
    host: parsed.host,
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  }
}

// ---------------------------------------------------------------------------
// #428 Real Cloudflare WAF Under-Attack Mode Adapter
// ---------------------------------------------------------------------------
export async function toggleCloudflareUnderAttackLive(input: {
  zoneId?: string
  token?: string
  enabled: boolean
}, fetchImpl: FetchLike = fetch): Promise<{ ok: boolean, mode: 'live' | 'dry-run', securityLevel: string }> {
  const securityLevel = input.enabled ? 'under_attack' : 'medium'
  if (!input.zoneId || !input.token)
    return { ok: true, mode: 'dry-run', securityLevel }
  const res = await safeExternalFetch(`https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(input.zoneId)}/settings/security_level`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${input.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ value: securityLevel }),
  }, { fetchImpl, skipDnsInCustomFetch: fetchImpl !== fetch, timeoutMs: 6000 })
  return { ok: res.ok, mode: 'live', securityLevel }
}

// ---------------------------------------------------------------------------
// #430 Built-in Turborepo & Bun Remote Build Cache Server (/v8/artifacts/:hash)
// ---------------------------------------------------------------------------
const REMOTE_CACHE_DIR = resolve(process.cwd(), 'storage/framework/runtime/remote-cache')

function safeArtifactPath(teamId: string, hash: string): string {
  const cleanTeam = teamId.replace(/[^a-zA-Z0-9_-]/g, '_')
  const cleanHash = hash.replace(/[^a-fA-F0-9_-]/g, '')
  if (!cleanHash || cleanHash.length < 8)
    throw new Error('Invalid artifact hash')
  const dir = join(REMOTE_CACHE_DIR, cleanTeam)
  mkdirSync(dir, { recursive: true })
  return join(dir, `${cleanHash}.bin`)
}

export function putRemoteCacheArtifact(teamId: string, hash: string, payload: Uint8Array): { ok: boolean, hash: string, bytes: number, sha256: string } {
  const filePath = safeArtifactPath(teamId, hash)
  writeFileSync(filePath, payload)
  const sha256 = createHash('sha256').update(payload).digest('hex')
  return { ok: true, hash, bytes: payload.byteLength, sha256 }
}

export function getRemoteCacheArtifact(teamId: string, hash: string): { hit: boolean, bytes?: number, data?: Uint8Array } {
  const filePath = safeArtifactPath(teamId, hash)
  if (!existsSync(filePath))
    return { hit: false }
  const data = readFileSync(filePath)
  return { hit: true, bytes: statSync(filePath).size, data: new Uint8Array(data) }
}

// ---------------------------------------------------------------------------
// #431, #432 Rootless Build Worker & Zero-Downtime rpx Switch Plan
// ---------------------------------------------------------------------------
export function buildRpxZeroDowntimeSwitchPlan(input: {
  domain: string
  releaseSha: string
  oldPort: number
  newPort: number
  healthPath?: string
}): { steps: string[], rpxSnippet: string } {
  const health = input.healthPath || '/healthz'
  return {
    steps: [
      `Start release ${input.releaseSha} on loopback :${input.newPort} inside rootless cgroup`,
      `Probe http://127.0.0.1:${input.newPort}${health} (3 consecutive 200 OK required)`,
      `Atomic swap rpx upstream for ${input.domain} from :${input.oldPort} -> :${input.newPort}`,
      `Reload rpx with zero dropped TCP connections (graceful drain 15s on :${input.oldPort})`,
      `Keep previous release symlink for instant 1-click rollback`,
    ],
    rpxSnippet: `site "${input.domain}" {\n  upstream = "http://127.0.0.1:${input.newPort}"\n  health_check = "${health}"\n  drain_timeout = "15s"\n  tls = "auto"\n}`,
  }
}

// ---------------------------------------------------------------------------
// #434 Second-Level PITR (Litestream / pgBackRest) Planner
// ---------------------------------------------------------------------------
export function buildPitrRestorePlan(input: {
  engine: 'sqlite' | 'postgres'
  bucketUrl: string
  targetTimestampIso: string
  targetBranchName: string
}): { engine: string, command: string, estimatedRtoSeconds: number } {
  if (input.engine === 'sqlite') {
    return {
      engine: 'sqlite-litestream',
      command: `litestream restore -timestamp "${input.targetTimestampIso}" -o "./database/${input.targetBranchName}.sqlite" "${input.bucketUrl}"`,
      estimatedRtoSeconds: 12,
    }
  }
  return {
    engine: 'postgres-pgbackrest',
    command: `pgbackrest --stanza=main --type=time --target="${input.targetTimestampIso}" --target-action=promote restore`,
    estimatedRtoSeconds: 38,
  }
}

// ---------------------------------------------------------------------------
// #436 Managed Postgres pgtune Calculator
// ---------------------------------------------------------------------------
export function computePgTuneConfig(input: { ramGb: number, vcpus: number, storage?: 'nvme' | 'ssd' | 'hdd' }): Record<string, string | number> {
  const ramMb = Math.max(512, Math.round(input.ramGb * 1024))
  const sharedBuffersMb = Math.round(ramMb * 0.25)
  const effectiveCacheMb = Math.round(ramMb * 0.75)
  const maintenanceWorkMemMb = Math.min(2048, Math.round(ramMb * 0.0625))
  const workMemMb = Math.max(4, Math.floor((ramMb - sharedBuffersMb) / Math.max(16, input.vcpus * 8)))
  return {
    max_connections: Math.min(500, Math.max(50, input.vcpus * 25)),
    shared_buffers: `${sharedBuffersMb}MB`,
    effective_cache_size: `${effectiveCacheMb}MB`,
    maintenance_work_mem: `${maintenanceWorkMemMb}MB`,
    work_mem: `${workMemMb}MB`,
    random_page_cost: input.storage === 'hdd' ? 4.0 : 1.1,
    effective_io_concurrency: input.storage === 'hdd' ? 2 : 200,
    max_worker_processes: input.vcpus,
    max_parallel_workers: input.vcpus,
    wal_buffers: '16MB',
  }
}

// ---------------------------------------------------------------------------
// #437 Monorepo Path-Filter & Affected Projects Detector
// ---------------------------------------------------------------------------
export function detectAffectedMonorepoProjects(input: {
  changedFiles: string[]
  projects: Array<{ id: string, rootDir: string, watchPaths?: string[] }>
}): { affectedIds: string[], skippedIds: string[] } {
  const affectedIds: string[] = []
  const skippedIds: string[] = []
  for (const p of input.projects) {
    const root = p.rootDir.replace(/^\.\/|\/+$/g, '')
    const prefixes = [root, ...(p.watchPaths || [])].filter(Boolean)
    const hit = root === '.' || root === '' || input.changedFiles.some(f =>
      prefixes.some(pref => f === pref || f.startsWith(`${pref}/`)),
    )
    if (hit)
      affectedIds.push(p.id)
    else
      skippedIds.push(p.id)
  }
  return { affectedIds, skippedIds }
}

// ---------------------------------------------------------------------------
// #438 Metric-Driven Canary Auto-Promotion / Auto-Rollback Evaluator
// ---------------------------------------------------------------------------
export function evaluateCanaryHealthStep(input: {
  currentPct: number
  errorRatePct: number
  p95LatencyMs: number
  maxErrorRatePct?: number
  maxP95LatencyMs?: number
}): { action: 'promote' | 'hold' | 'rollback', nextPct: number, reason: string } {
  const errMax = input.maxErrorRatePct ?? 1.5
  const latMax = input.maxP95LatencyMs ?? 450
  if (input.errorRatePct > errMax) {
    return { action: 'rollback', nextPct: 0, reason: `Error rate ${input.errorRatePct}% exceeded SLA ceiling ${errMax}%` }
  }
  if (input.p95LatencyMs > latMax) {
    return { action: 'rollback', nextPct: 0, reason: `p95 latency ${input.p95LatencyMs}ms exceeded SLA ceiling ${latMax}ms` }
  }
  const ladder = [5, 25, 50, 100]
  const next = ladder.find(step => step > input.currentPct) ?? 100
  return {
    action: next === input.currentPct ? 'hold' : 'promote',
    nextPct: next,
    reason: `Healthy canary (${input.errorRatePct}% errors, ${input.p95LatencyMs}ms p95)`,
  }
}

// ---------------------------------------------------------------------------
// #441 Private WireGuard Mesh Internal DNS (*.internal.infrahq)
// ---------------------------------------------------------------------------
export function renderInternalMeshDnsZone(peers: Array<{ serverName: string, meshIp: string }>): string {
  const lines = [
    '; Auto-generated InfraHQ Private Mesh DNS Zone (*.internal.infrahq)',
    ...peers.map(p => `${p.serverName.toLowerCase().replace(/[^a-z0-9-]+/g, '-')}.internal.infrahq. 60 IN A ${p.meshIp}`),
  ]
  return `${lines.join('\n')}\n`
}

// ---------------------------------------------------------------------------
// #443 Distributed Lease-Locked Cron Guard
// ---------------------------------------------------------------------------
const cronLeases = new Map<string, { holder: string, expiresAt: number }>()

export function acquireCronLease(cronId: string, holder: string, ttlMs = 30_000, nowMs = Date.now()): boolean {
  const cur = cronLeases.get(cronId)
  if (cur && cur.expiresAt > nowMs && cur.holder !== holder)
    return false
  cronLeases.set(cronId, { holder, expiresAt: nowMs + ttlMs })
  return true
}

export function releaseCronLease(cronId: string, holder: string): void {
  const cur = cronLeases.get(cronId)
  if (cur?.holder === holder)
    cronLeases.delete(cronId)
}

// ---------------------------------------------------------------------------
// #445 Multi-Region GeoDNS Traffic Router
// ---------------------------------------------------------------------------
export function selectOptimalRegion(input: {
  clientContinent: 'NA' | 'EU' | 'AP'
  regions: Array<{ region: string, continent: 'NA' | 'EU' | 'AP', healthy: boolean, latencyMs: number }>
}): { region: string, failover: boolean } | null {
  const healthy = input.regions.filter(r => r.healthy)
  if (!healthy.length)
    return null
  const local = healthy.filter(r => r.continent === input.clientContinent).sort((a, b) => a.latencyMs - b.latencyMs)
  if (local.length > 0)
    return { region: local[0]!.region, failover: false }
  const fallback = [...healthy].sort((a, b) => a.latencyMs - b.latencyMs)[0]!
  return { region: fallback.region, failover: true }
}

// ---------------------------------------------------------------------------
// #894-#895 Real AWS EC2/S3 Presign, GCP Cloud Run, & Full Hetzner Actions
// ---------------------------------------------------------------------------
/** What SigV4 calls URI encoding: stricter than `encodeURIComponent`. */
function awsEncode(text: string): string {
  return encodeURIComponent(text).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
}

/** An S3 address that works without credentials until it expires. Signed with the keys given, and only those. */
export function buildAwsS3PresignedUrl(input: {
  bucket: string
  key: string
  region: string
  /** Of storage that is not Amazon's. The bucket then comes first in the path. */
  endpoint?: string
  method?: 'GET' | 'PUT' | 'DELETE'
  expiresSec?: number
  keys: AwsKeys
  query?: Record<string, string>
}): { url: string, expiresSec: number } {
  const expiresSec = Math.max(60, Math.min(86_400, Math.round(input.expiresSec || 900)))
  const { accessKeyId, secretAccessKey, sessionToken } = input.keys
  const base = new URL(input.endpoint || `https://${input.bucket}.s3.${input.region}.amazonaws.com`)
  const host = base.host
  const encodedKey = [...(input.endpoint ? [input.bucket] : []), ...input.key.replace(/^\/+/, '').split('/')].map(awsEncode).join('/')
  const path = `${base.pathname.replace(/\/+$/, '')}/${encodedKey}`
  const now = new Date()
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const credentialScope = `${dateStamp}/${input.region}/s3/aws4_request`
  const signedQuery = Object.entries({
    ...input.query,
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${accessKeyId}/${credentialScope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expiresSec),
    'X-Amz-SignedHeaders': 'host',
    ...(sessionToken ? { 'X-Amz-Security-Token': sessionToken } : {}),
  }).map(([name, value]) => `${awsEncode(name)}=${awsEncode(value)}`).sort().join('&')
  const canonicalRequest = [
    (input.method || 'PUT').toUpperCase(),
    path,
    signedQuery,
    `host:${host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n')
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    createHash('sha256').update(canonicalRequest).digest('hex'),
  ].join('\n')
  const kDate = createHmac('sha256', `AWS4${secretAccessKey}`).update(dateStamp).digest()
  const kRegion = createHmac('sha256', kDate).update(input.region).digest()
  const kService = createHmac('sha256', kRegion).update('s3').digest()
  const kSigning = createHmac('sha256', kService).update('aws4_request').digest()
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex')
  return {
    url: `${base.protocol}//${host}${path}?${signedQuery}&X-Amz-Signature=${signature}`,
    expiresSec,
  }
}

export interface BucketObject { key: string, sizeBytes: number, updatedAt: string }

/** The first thousand objects of an S3 bucket under a prefix. */
export async function listS3Objects(
  input: { bucket: string, region: string, prefix?: string, keys: AwsKeys },
  fetchImpl: FetchLike = fetch,
): Promise<{ ok: true, objects: BucketObject[], truncated: boolean } | { ok: false, error: string }> {
  const { url } = buildAwsS3PresignedUrl({
    ...input,
    key: '',
    method: 'GET',
    expiresSec: 60,
    query: { 'encoding-type': 'url', 'list-type': '2', 'prefix': input.prefix ?? '' },
  })
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) }).catch(() => null)
  if (!res)
    return { ok: false, error: 'S3 did not answer.' }
  const xml = await res.text()
  const field = (block: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(block)?.[1] ?? ''
  if (!res.ok)
    return { ok: false, error: `S3 refused to list ${input.bucket}: ${field(xml, 'Code') || `HTTP ${res.status}`}` }
  return {
    ok: true,
    objects: [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map(([, block]) => ({
      key: decodeURIComponent(field(block!, 'Key').replace(/\+/g, ' ')),
      sizeBytes: Number(field(block!, 'Size')),
      updatedAt: field(block!, 'LastModified'),
    })),
    truncated: field(xml, 'IsTruncated') === 'true',
  }
}

export async function provisionHetznerInfraResource(
  kind: 'firewall' | 'volume' | 'floating_ip' | 'load_balancer',
  input: { name: string, location?: string, sizeGb?: number, rules?: unknown[] },
  token: string,
  fetchImpl: FetchLike = fetch,
): Promise<{ ok: true, kind: string, resourceId: string } | { ok: false, kind: string, error: string }> {
  const pathMap: Record<typeof kind, string> = {
    firewall: 'firewalls',
    volume: 'volumes',
    floating_ip: 'floating_ips',
    load_balancer: 'load_balancers',
  }
  const payloadMap: Record<typeof kind, Record<string, unknown>> = {
    firewall: { name: input.name, rules: input.rules || [{ direction: 'in', protocol: 'tcp', port: '443', source_ips: ['0.0.0.0/0', '::/0'] }] },
    volume: { name: input.name, size: Math.max(10, input.sizeGb ?? 20), location: input.location || 'fsn1', format: 'ext4' },
    floating_ip: { name: input.name, type: 'ipv4', home_location: input.location || 'fsn1' },
    load_balancer: { name: input.name, load_balancer_type: 'lb11', location: input.location || 'fsn1', algorithm: { type: 'round_robin' } },
  }
  const res = await safeExternalFetch(`https://api.hetzner.cloud/v1/${pathMap[kind]}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(payloadMap[kind]),
  }, { fetchImpl, skipDnsInCustomFetch: fetchImpl !== fetch, timeoutMs: 10_000 })
  const data = await res.json().catch(() => ({})) as any
  if (!res.ok)
    return { ok: false, kind, error: data?.error?.message || `Hetzner ${kind} HTTP ${res.status}` }
  const id = data[kind]?.id
  return id ? { ok: true, kind, resourceId: String(id) } : { ok: false, kind, error: 'Hetzner answered without naming what it created. Check the console before trying again.' }
}

// ---------------------------------------------------------------------------
// #896 Release health gate
// ---------------------------------------------------------------------------
/** Probes an address several times in a row and says whether a release may stay. It changes nothing. */
export async function checkReleaseHealth(input: {
  healthUrl: string
  requiredConsecutivePasses?: number
  fetchImpl?: FetchLike
}): Promise<{ ok: boolean, probes: Array<{ attempt: number, ok: boolean, status: number, latencyMs: number }>, reason: string }> {
  const required = Math.max(1, Math.min(5, input.requiredConsecutivePasses || 3))
  const probes: Array<{ attempt: number, ok: boolean, status: number, latencyMs: number }> = []
  for (let attempt = 1; attempt <= required; attempt++) {
    const started = performance.now()
    let status = 0
    let problem = ''
    try {
      const res = await safeExternalFetch(input.healthUrl, {}, { fetchImpl: input.fetchImpl, skipDnsInCustomFetch: Boolean(input.fetchImpl), timeoutMs: 4000 })
      status = res.status
      await res.body?.cancel()
    }
    catch (err) {
      problem = err instanceof Error ? err.message : 'no answer'
    }
    const ok = status >= 200 && status < 300
    probes.push({ attempt, ok, status, latencyMs: Math.round(performance.now() - started) })
    if (!ok)
      return { ok: false, probes, reason: `${input.healthUrl} failed check ${attempt} of ${required} (${problem || `HTTP ${status}`}). Roll this release back.` }
  }
  return { ok: true, probes, reason: `${input.healthUrl} passed ${required} checks in a row.` }
}

// ---------------------------------------------------------------------------
// #900 Canary Weighted Traffic Split Evaluator
// ---------------------------------------------------------------------------
export function evaluateCanaryTrafficGate(input: {
  currentWeightPct: number
  errorRatePct: number
  p95LatencyMs: number
  maxErrorRatePct?: number
  maxP95LatencyMs?: number
}): { decision: 'promote' | 'hold' | 'rollback', nextWeightPct: number, reason: string } {
  const maxErr = input.maxErrorRatePct ?? 1.0
  const maxP95 = input.maxP95LatencyMs ?? 500
  if (input.errorRatePct > maxErr || input.p95LatencyMs > maxP95) {
    return {
      decision: 'rollback',
      nextWeightPct: 0,
      reason: `Canary breached SLO (errors ${input.errorRatePct}% > ${maxErr}% or p95 ${input.p95LatencyMs}ms > ${maxP95}ms); reverting traffic to 0%.`,
    }
  }
  const ladder = [10, 25, 50, 100]
  const next = ladder.find(w => w > input.currentWeightPct) ?? 100
  return {
    decision: 'promote',
    nextWeightPct: next,
    reason: `Canary healthy (errors ${input.errorRatePct}%, p95 ${input.p95LatencyMs}ms); promoting weight from ${input.currentWeightPct}% to ${next}%.`,
  }
}

// ---------------------------------------------------------------------------
// #901 Content-Addressed Build Artifact Cache Key
// ---------------------------------------------------------------------------
export function computeLockfileCacheKey(framework: string, lockfileContent: string, runtimeVersion = 'default'): string {
  const digest = createHash('sha256').update(`${framework}:${runtimeVersion}:${lockfileContent}`).digest('hex').slice(0, 20)
  return `cache-${framework.toLowerCase()}-${digest}`
}

// ---------------------------------------------------------------------------
// #902 PR Preview Environment Garbage Collector
// ---------------------------------------------------------------------------
export function identifyStalePreviewEnvironments(
  environments: Array<{ id: string, name: string, kind: string, createdAt: string, prNumber?: number }>,
  maxAgeHours = 72,
  nowMs = Date.now(),
): Array<{ id: string, name: string, ageHours: number }> {
  const cutoffMs = maxAgeHours * 3_600_000
  return environments
    .filter(e => e.kind === 'preview' && (nowMs - Date.parse(e.createdAt)) > cutoffMs)
    .map(e => ({
      id: e.id,
      name: e.name,
      ageHours: Math.round((nowMs - Date.parse(e.createdAt)) / 3_600_000),
    }))
}
