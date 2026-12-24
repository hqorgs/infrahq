/**
 * Reliability, FinOps, Security & Engineering Intelligence Moats (`#666`-`#683`):
 *   - `#666` Zero-Downtime Lock-Safe Postgres Migration Rewriter
 *   - `#667` Automated PII Anonymization for Preview DB Branches
 *   - `#668` Real-Time Spend Anomaly Detection (Z-Score + EMA)
 *   - `#669` Reserved Instance / Hetzner Auction / Spot Arbitrage Recommender
 *   - `#670` Bandwidth & Egress Cost Attribution by Route
 *   - `#671` Certificate Transparency (CT) Log Watcher for Unauthorized Certs
 *   - `#672` Automated Dangling DNS / Subdomain Takeover Scanner
 *   - `#673` Zero-Trust Workload Identity Exchange (SPIFFE / AWS IAM / GCP WIF)
 *   - `#674` Zero-Downtime Dual-Active Database/Cache Credential Rotation
 *   - `#675` Edge HTTP/3, QUIC & Brotli/Zstd Protocol Posture Grader
 *   - `#676` Canary Shadow Traffic Diffing (Live vs Staging Parity)
 *   - `#677` Fair-Share Build Queue Scheduler with Priority Lanes
 *   - `#678` Immutable WORM Audit Archive Manifest (S3 Object Lock + SHA-256 Chain)
 *   - `#679` Multi-Region Warm-Standby Failover Verification
 *   - `#680` Unified War Room Incident Timeline (Deploys + Errors + Logs + Alerts)
 *   - `#681` Weekly Executive Infrastructure Digest Builder
 *   - `#682` Engineering Velocity & DORA Metrics Engine
 *   - `#683` Issue-to-Deploy-to-Trace Cross-Linking (GitHub/Linear -> InfraHQ -> BugHQ)
 */
import { nextRun } from '../Support/cron'
import crypto from 'node:crypto'

// ---------------------------------------------------------------------------
// #666 Lock-Safe Postgres Migration Rewriter
// ---------------------------------------------------------------------------
export interface LockSafeMigrationResult {
  safeSql: string
  rewrites: string[]
  warnings: string[]
  lockTimeoutMs: number
  statementTimeoutMs: number
}

export function buildLockSafeMigrationSql(rawSql: string, opts?: { lockTimeoutMs?: number, statementTimeoutMs?: number }): LockSafeMigrationResult {
  const lockTimeoutMs = Math.max(500, Math.min(30000, opts?.lockTimeoutMs ?? 3000))
  const statementTimeoutMs = Math.max(5000, Math.min(300000, opts?.statementTimeoutMs ?? 60000))
  const rewrites: string[] = []
  const warnings: string[] = []
  let sql = rawSql.trim()

  if (/\bCREATE\s+(UNIQUE\s+)?INDEX\s+(?!CONCURRENTLY)/i.test(sql)) {
    sql = sql.replace(/\bCREATE\s+(UNIQUE\s+)?INDEX\s+(?!CONCURRENTLY)/gi, (_m, uniq) => {
      rewrites.push('Rewrote CREATE INDEX to CREATE INDEX CONCURRENTLY to avoid table write locks')
      return `CREATE ${uniq || ''}INDEX CONCURRENTLY `
    })
  }
  if (/\bADD\s+CONSTRAINT\b[^;]+\bFOREIGN\s+KEY\b/i.test(sql) && !/\bNOT\s+VALID\b/i.test(sql)) {
    sql = sql.replace(/(\bADD\s+CONSTRAINT\b[^;]+);/gi, (_m, stmt) => {
      rewrites.push('Appended NOT VALID to foreign key constraint so existing rows do not block writes')
      return `${stmt} NOT VALID;`
    })
  }
  if (/\bALTER\s+TABLE\b[^;]+\bALTER\s+COLUMN\b[^;]+\bTYPE\b/i.test(sql)) {
    warnings.push('ALTER COLUMN TYPE requires an ACCESS EXCLUSIVE table rewrite; consider expand-and-contract dual columns')
  }

  const header = [
    `SET lock_timeout = '${lockTimeoutMs}ms';`,
    `SET statement_timeout = '${statementTimeoutMs}ms';`,
  ].join('\n')

  return {
    safeSql: `${header}\n${sql}`,
    rewrites,
    warnings,
    lockTimeoutMs,
    statementTimeoutMs,
  }
}

// ---------------------------------------------------------------------------
// #667 Automated PII Anonymization for Preview DB Branches
// ---------------------------------------------------------------------------
const PII_KEY_PATTERNS = [
  { kind: 'email', re: /email|e_mail/i },
  { kind: 'phone', re: /phone|mobile|tel/i },
  { kind: 'name', re: /^(full_?name|first_?name|last_?name|customer_?name)$/i },
  { kind: 'ip', re: /ip_?addr|client_?ip/i },
  { kind: 'ssn', re: /ssn|tax_?id|national_?id/i },
  { kind: 'address', re: /street|address|postal|zip/i },
] as const

export function anonymizePreviewDatabaseRows<T extends Record<string, unknown>>(
  rows: T[],
  seed = 'infrahq-preview-seed',
): { rows: T[], maskedColumns: string[] } {
  const maskedSet = new Set<string>()
  const out = rows.map((row, idx) => {
    const clone: Record<string, unknown> = { ...row }
    for (const [key, val] of Object.entries(clone)) {
      if (val === null || val === undefined || typeof val !== 'string')
        continue
      const match = PII_KEY_PATTERNS.find(p => p.re.test(key))
      if (!match)
        continue
      maskedSet.add(key)
      const h = crypto.createHash('sha256').update(`${seed}:${key}:${val}`).digest('hex').slice(0, 8)
      if (match.kind === 'email')
        clone[key] = `user-${h}@preview.infrahq.local`
      else if (match.kind === 'phone')
        clone[key] = `+1-555-01${String((idx % 90) + 10)}`
      else if (match.kind === 'name')
        clone[key] = `Preview User ${h.slice(0, 4)}`
      else if (match.kind === 'ip')
        clone[key] = `198.51.100.${(parseInt(h.slice(0, 2), 16) % 250) + 1}`
      else if (match.kind === 'ssn')
        clone[key] = `000-00-${h.slice(0, 4)}`
      else
        clone[key] = `Redacted Address ${h.slice(0, 4)}`
    }
    return clone as T
  })
  return { rows: out, maskedColumns: [...maskedSet] }
}

// ---------------------------------------------------------------------------
// #668 Real-Time Spend Anomaly Detection (Z-Score + EMA)
// ---------------------------------------------------------------------------
export interface SpendAnomalyReport {
  isAnomaly: boolean
  severity: 'normal' | 'warning' | 'critical'
  currentUsd: number
  baselineMeanUsd: number
  baselineStdDevUsd: number
  emaUsd: number
  zScore: number
  percentAboveBaseline: number
  recommendation: string
}

export function detectSpendAnomalyZScore(historicalDailyUsd: number[], currentDayUsd: number): SpendAnomalyReport {
  const series = historicalDailyUsd.filter(n => Number.isFinite(n) && n >= 0)
  const n = series.length || 1
  const mean = series.reduce((a, b) => a + b, 0) / n
  const variance = series.reduce((acc, v) => acc + (v - mean) ** 2, 0) / n
  const stdDev = Math.max(0.01, Math.sqrt(variance))

  // Exponential Moving Average (alpha = 0.3)
  let ema = series[0] ?? currentDayUsd
  for (let i = 1; i < series.length; i++)
    ema = 0.3 * (series[i] ?? ema) + 0.7 * ema

  const zScore = Number(((currentDayUsd - mean) / stdDev).toFixed(2))
  const percentAboveBaseline = mean > 0 ? Number((((currentDayUsd - mean) / mean) * 100).toFixed(1)) : 0

  let severity: SpendAnomalyReport['severity'] = 'normal'
  if (zScore >= 3 || percentAboveBaseline >= 75)
    severity = 'critical'
  else if (zScore >= 2 || percentAboveBaseline >= 35)
    severity = 'warning'

  return {
    isAnomaly: severity !== 'normal',
    severity,
    currentUsd: Number(currentDayUsd.toFixed(2)),
    baselineMeanUsd: Number(mean.toFixed(2)),
    baselineStdDevUsd: Number(stdDev.toFixed(2)),
    emaUsd: Number(ema.toFixed(2)),
    zScore,
    percentAboveBaseline,
    recommendation: severity === 'critical'
      ? 'Trigger immediate FinOps spend breaker and inspect top egress routes + AI Gateway token spikes.'
      : severity === 'warning'
        ? 'Review autoscaling events and newly provisioned preview environments.'
        : 'Daily spend is within normal statistical bounds.',
  }
}

// ---------------------------------------------------------------------------
// #669 Reserved Instance / Hetzner Auction / Spot Arbitrage Recommender
// ---------------------------------------------------------------------------
export interface ArbitrageNodeInput {
  id: string
  provider: string
  vcpus: number
  ramGb: number
  monthlyUsd: number
  avgCpuPercent: number
  stateless: boolean
}

export interface ArbitrageRecommendation {
  nodeId: string
  strategy: 'hetzner-auction' | 'spot-preemptible' | 'reserved-1yr' | 'rightsize-down' | 'keep'
  estimatedMonthlyUsd: number
  monthlySavingsUsd: number
  annualSavingsUsd: number
  rationale: string
}

export function recommendReservedOrAuctionSavings(nodes: ArbitrageNodeInput[]): {
  recommendations: ArbitrageRecommendation[]
  totalMonthlySavingsUsd: number
  totalAnnualSavingsUsd: number
} {
  const recommendations: ArbitrageRecommendation[] = nodes.map((node) => {
    if (node.avgCpuPercent < 20 && node.vcpus >= 4) {
      const nextCost = Number((node.monthlyUsd * 0.55).toFixed(2))
      const savings = Number((node.monthlyUsd - nextCost).toFixed(2))
      return {
        nodeId: node.id,
        strategy: 'rightsize-down',
        estimatedMonthlyUsd: nextCost,
        monthlySavingsUsd: savings,
        annualSavingsUsd: Number((savings * 12).toFixed(2)),
        rationale: `Average CPU is ${node.avgCpuPercent}% on ${node.vcpus} vCPUs; downsizing halves compute cost with zero SLA risk.`,
      }
    }
    if (node.stateless && node.monthlyUsd >= 40) {
      const nextCost = Number((node.monthlyUsd * 0.38).toFixed(2))
      const savings = Number((node.monthlyUsd - nextCost).toFixed(2))
      return {
        nodeId: node.id,
        strategy: node.provider === 'hetzner' ? 'hetzner-auction' : 'spot-preemptible',
        estimatedMonthlyUsd: nextCost,
        monthlySavingsUsd: savings,
        annualSavingsUsd: Number((savings * 12).toFixed(2)),
        rationale: 'Stateless workload qualifies for Spot / Hetzner Server Auction arbitrage with automated 2-minute drain.',
      }
    }
    if (node.monthlyUsd >= 80) {
      const nextCost = Number((node.monthlyUsd * 0.68).toFixed(2))
      const savings = Number((node.monthlyUsd - nextCost).toFixed(2))
      return {
        nodeId: node.id,
        strategy: 'reserved-1yr',
        estimatedMonthlyUsd: nextCost,
        monthlySavingsUsd: savings,
        annualSavingsUsd: Number((savings * 12).toFixed(2)),
        rationale: 'Steady-state stateful node qualifies for 1-year reserved commitment (~32% discount).',
      }
    }
    return {
      nodeId: node.id,
      strategy: 'keep',
      estimatedMonthlyUsd: node.monthlyUsd,
      monthlySavingsUsd: 0,
      annualSavingsUsd: 0,
      rationale: 'Already optimally priced for utilization.',
    }
  })

  const totalMonthlySavingsUsd = Number(recommendations.reduce((s, r) => s + r.monthlySavingsUsd, 0).toFixed(2))
  return {
    recommendations,
    totalMonthlySavingsUsd,
    totalAnnualSavingsUsd: Number((totalMonthlySavingsUsd * 12).toFixed(2)),
  }
}

// ---------------------------------------------------------------------------
// #670 Bandwidth & Egress Cost Attribution by Route
// ---------------------------------------------------------------------------
export interface RouteEgressSample {
  route: string
  bytesTransferred: number
  requests: number
  cacheHitRatio: number
}

export function attributeEgressByRoute(samples: RouteEgressSample[], pricePerGbUsd = 0.085): {
  totalGb: number
  totalEstimatedUsd: number
  routes: Array<RouteEgressSample & { gb: number, estimatedUsd: number, savingsWithEdgeCacheUsd: number }>
} {
  const routes = samples
    .map((s) => {
      const gb = Number((s.bytesTransferred / (1024 ** 3)).toFixed(4))
      const estimatedUsd = Number((gb * pricePerGbUsd).toFixed(4))
      const potentialCacheGain = Math.max(0, 0.9 - s.cacheHitRatio)
      const savingsWithEdgeCacheUsd = Number((estimatedUsd * potentialCacheGain).toFixed(4))
      return { ...s, gb, estimatedUsd, savingsWithEdgeCacheUsd }
    })
    .sort((a, b) => b.estimatedUsd - a.estimatedUsd)

  const totalGb = Number(routes.reduce((a, r) => a + r.gb, 0).toFixed(4))
  const totalEstimatedUsd = Number(routes.reduce((a, r) => a + r.estimatedUsd, 0).toFixed(4))
  return { totalGb, totalEstimatedUsd, routes }
}

// ---------------------------------------------------------------------------
// #671 Certificate Transparency (CT) Log Watcher
// ---------------------------------------------------------------------------
export interface CtCertRecord {
  domain: string
  issuer: string
  serialNumber: string
  notBeforeIso: string
}

export function detectUnauthorizedCtCerts(input: {
  allowedIssuers: string[]
  observedCerts: CtCertRecord[]
}): { unauthorized: CtCertRecord[], compliantCount: number, riskLevel: 'clean' | 'alert' } {
  const allowed = input.allowedIssuers.map(i => i.toLowerCase())
  const unauthorized = input.observedCerts.filter((c) => {
    const iss = c.issuer.toLowerCase()
    return !allowed.some(a => iss.includes(a))
  })
  return {
    unauthorized,
    compliantCount: input.observedCerts.length - unauthorized.length,
    riskLevel: unauthorized.length > 0 ? 'alert' : 'clean',
  }
}

// ---------------------------------------------------------------------------
// #672 Automated Dangling DNS / Subdomain Takeover Scanner
// ---------------------------------------------------------------------------
export interface DnsRecordInput {
  host: string
  type: 'CNAME' | 'A' | 'AAAA' | 'ALIAS'
  target: string
  resolvesActive: boolean
}

const TAKEOVER_FINGERPRINTS = [
  { provider: 'AWS S3', match: /\.s3[\w.-]*\.amazonaws\.com$/i },
  { provider: 'GitHub Pages', match: /\.github\.io$/i },
  { provider: 'Heroku', match: /\.herokudns\.com$|\.herokuapp\.com$/i },
  { provider: 'Azure App Service', match: /\.azurewebsites\.net$|\.cloudapp\.net$/i },
  { provider: 'Vercel', match: /cname\.vercel-dns\.com$/i },
  { provider: 'Netlify', match: /\.netlify\.app$/i },
  { provider: 'Fly.io', match: /\.fly\.dev$/i },
]

export function scanDanglingDnsRecords(records: DnsRecordInput[]): {
  vulnerable: Array<DnsRecordInput & { provider: string, severity: 'high' | 'critical', remediation: string }>
  checkedCount: number
  healthyCount: number
} {
  const vulnerable: Array<DnsRecordInput & { provider: string, severity: 'high' | 'critical', remediation: string }> = []
  for (const r of records) {
    if (r.resolvesActive)
      continue
    const fp = TAKEOVER_FINGERPRINTS.find(f => f.match.test(r.target))
    if (fp) {
      vulnerable.push({
        ...r,
        provider: fp.provider,
        severity: 'critical',
        remediation: `Remove dangling ${r.type} record ${r.host} -> ${r.target} or re-claim resource in ${fp.provider} immediately.`,
      })
    }
    else if (r.type === 'CNAME') {
      vulnerable.push({
        ...r,
        provider: 'Unknown External Target',
        severity: 'high',
        remediation: `Verify ownership of unresolved CNAME target ${r.target} for ${r.host}.`,
      })
    }
  }
  return {
    vulnerable,
    checkedCount: records.length,
    healthyCount: records.length - vulnerable.length,
  }
}

// ---------------------------------------------------------------------------
// #673 Zero-Trust Workload Identity Exchange (SPIFFE / AWS STS / GCP WIF)
// ---------------------------------------------------------------------------
export function buildWorkloadIdentityExchangePlan(input: {
  teamSlug: string
  projectSlug: string
  environment: string
  targetCloud: 'aws' | 'gcp' | 'azure'
  ttlSeconds?: number
}) {
  const ttlSeconds = Math.max(300, Math.min(3600, input.ttlSeconds ?? 900))
  const spiffeId = `spiffe://infrahq.org/team/${input.teamSlug}/project/${input.projectSlug}/env/${input.environment}`
  const audience = input.targetCloud === 'aws'
    ? 'sts.amazonaws.com'
    : input.targetCloud === 'gcp'
      ? 'https://iam.googleapis.com/projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/infrahq'
      : 'api://AzureADTokenExchange'

  return {
    spiffeId,
    audience,
    ttlSeconds,
    staticSecretsRequired: false,
    oidcIssuer: 'https://infrahq.org/.well-known/openid-configuration',
    trustPolicyCondition: {
      sub: spiffeId,
      aud: audience,
    },
  }
}

// ---------------------------------------------------------------------------
// #674 Zero-Downtime Dual-Active Credential Rotation
// ---------------------------------------------------------------------------
export function planDualCredentialRotation(input: {
  resourceId: string
  engine: 'postgres' | 'mysql' | 'redis'
  graceWindowMinutes?: number
}) {
  const graceWindowMinutes = Math.max(5, Math.min(1440, input.graceWindowMinutes ?? 60))
  const versionSuffix = crypto.randomBytes(4).toString('hex')
  const nextUsername = `ihq_${input.resourceId.replace(/[^a-z0-9]/gi, '').slice(0, 12)}_${versionSuffix}`
  const now = Date.now()
  return {
    resourceId: input.resourceId,
    engine: input.engine,
    nextUsername,
    graceWindowMinutes,
    retireOldAfterIso: new Date(now + graceWindowMinutes * 60_000).toISOString(),
    phases: [
      { step: 1, action: 'create_secondary_credential', description: `Create dual-active ${input.engine} credential ${nextUsername} with identical grants.` },
      { step: 2, action: 'rolling_deploy_secret_injection', description: 'Inject new credential into running replicas via zero-downtime rolling restart.' },
      { step: 3, action: 'drain_old_connections', description: `Monitor active sessions on previous user during ${graceWindowMinutes}m grace window.` },
      { step: 4, action: 'revoke_previous_credential', description: 'Revoke previous credential once active session count reaches zero.' },
    ],
  }
}

// ---------------------------------------------------------------------------
// #675 Edge HTTP/3, QUIC & Compression Posture Grader
// ---------------------------------------------------------------------------
export function gradeEdgeProtocolPosture(input: {
  http3Enabled: boolean
  tlsVersion: '1.3' | '1.2' | '1.1'
  brotliEnabled: boolean
  zstdEnabled: boolean
  hstsPreload: boolean
  ocspStapling: boolean
}): { score: number, grade: 'A+' | 'A' | 'B' | 'C' | 'F', findings: string[] } {
  let score = 0
  const findings: string[] = []
  if (input.http3Enabled)
    score += 25
  else
    findings.push('Enable HTTP/3 (QUIC) on edge listener for faster mobile handshakes.')

  if (input.tlsVersion === '1.3')
    score += 25
  else if (input.tlsVersion === '1.2') {
    score += 15
    findings.push('Upgrade minimum TLS negotiation to TLS 1.3.')
  }
  else {
    findings.push('Deprecated TLS 1.1 detected; disable immediately.')
  }

  if (input.brotliEnabled)
    score += 15
  else
    findings.push('Enable Brotli compression for text/JS/CSS assets.')

  if (input.zstdEnabled)
    score += 15
  else
    findings.push('Enable Zstandard (zstd) compression for API JSON payloads.')

  if (input.hstsPreload)
    score += 10
  else
    findings.push('Set Strict-Transport-Security with includeSubDomains; preload.')

  if (input.ocspStapling)
    score += 10
  else
    findings.push('Enable OCSP stapling to reduce TLS handshake latency.')

  const grade = score >= 95 ? 'A+' : score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 50 ? 'C' : 'F'
  return { score, grade, findings }
}

// ---------------------------------------------------------------------------
// #676 Canary Shadow Traffic Diffing
// ---------------------------------------------------------------------------
export interface ShadowComparisonSample {
  path: string
  liveStatus: number
  canaryStatus: number
  liveLatencyMs: number
  canaryLatencyMs: number
  bodyMatch: boolean
}

export function diffCanaryShadowResponses(samples: ShadowComparisonSample[]): {
  totalSamples: number
  parityPercent: number
  statusRegressions: number
  latencyDeltaMs: number
  safeToPromote: boolean
} {
  const total = samples.length || 1
  const statusRegressions = samples.filter(s => s.canaryStatus >= 500 && s.liveStatus < 500).length
  const matched = samples.filter(s => s.liveStatus === s.canaryStatus && s.bodyMatch).length
  const parityPercent = Number(((matched / total) * 100).toFixed(1))
  const avgLive = samples.reduce((a, s) => a + s.liveLatencyMs, 0) / total
  const avgCanary = samples.reduce((a, s) => a + s.canaryLatencyMs, 0) / total
  const latencyDeltaMs = Number((avgCanary - avgLive).toFixed(1))
  return {
    totalSamples: samples.length,
    parityPercent,
    statusRegressions,
    latencyDeltaMs,
    safeToPromote: statusRegressions === 0 && parityPercent >= 98 && latencyDeltaMs <= 50,
  }
}

// ---------------------------------------------------------------------------
// #677 Fair-Share Build Queue Scheduler
// ---------------------------------------------------------------------------
export interface QueuedBuildJob {
  id: string
  teamId: string
  priority: 'hotfix' | 'production' | 'preview'
  enqueuedAtMs: number
}

const PRIORITY_WEIGHT: Record<QueuedBuildJob['priority'], number> = {
  hotfix: 0,
  production: 1,
  preview: 2,
}

export function scheduleFairShareBuilds(jobs: QueuedBuildJob[]): QueuedBuildJob[] {
  const byTeam = new Map<string, QueuedBuildJob[]>()
  const sorted = [...jobs].sort((a, b) => {
    const pw = PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority]
    return pw !== 0 ? pw : a.enqueuedAtMs - b.enqueuedAtMs
  })

  // Hotfixes always bypass round-robin fairness immediately
  const hotfixes = sorted.filter(j => j.priority === 'hotfix')
  const rest = sorted.filter(j => j.priority !== 'hotfix')
  for (const job of rest) {
    const list = byTeam.get(job.teamId) || []
    list.push(job)
    byTeam.set(job.teamId, list)
  }

  const interleaved: QueuedBuildJob[] = [...hotfixes]
  let remaining = rest.length
  while (remaining > 0) {
    for (const [, queue] of byTeam.entries()) {
      const next = queue.shift()
      if (next) {
        interleaved.push(next)
        remaining--
      }
    }
  }
  return interleaved
}

// ---------------------------------------------------------------------------
// #678 Immutable WORM Audit Archive Manifest
// ---------------------------------------------------------------------------
export function buildWormAuditArchiveManifest(input: {
  teamId: string
  entries: Array<{ id: string, action: string, createdAt: string, hash: string }>
  retentionDays?: number
  bucket?: string
}) {
  const retentionDays = Math.max(30, input.retentionDays ?? 2555) // 7 years default
  const payload = JSON.stringify(input.entries)
  const sha256 = crypto.createHash('sha256').update(payload).digest('hex')
  const retainUntilIso = new Date(Date.now() + retentionDays * 86_400_000).toISOString()
  return {
    schema: 'infrahq.worm.audit.v1',
    teamId: input.teamId,
    bucket: input.bucket || 's3://infrahq-worm-audit-vault',
    objectLockMode: 'COMPLIANCE',
    retentionDays,
    retainUntilIso,
    entryCount: input.entries.length,
    headHash: input.entries[input.entries.length - 1]?.hash || null,
    manifestSha256: sha256,
  }
}

// ---------------------------------------------------------------------------
// #679 Multi-Region Warm-Standby Failover Verification
// ---------------------------------------------------------------------------
export function verifyWarmStandbyFailover(input: {
  primaryRegion: string
  standbyRegion: string
  replicationLagMs: number
  standbyHealthy: boolean
  dnsTtlSeconds: number
}): { ready: boolean, estimatedRtoSeconds: number, estimatedRpoSeconds: number, blockers: string[] } {
  const blockers: string[] = []
  if (!input.standbyHealthy)
    blockers.push(`Standby region ${input.standbyRegion} failed health probe.`)
  if (input.replicationLagMs > 5000)
    blockers.push(`Replication lag ${input.replicationLagMs}ms exceeds 5000ms RPO threshold.`)
  if (input.dnsTtlSeconds > 60)
    blockers.push(`DNS TTL ${input.dnsTtlSeconds}s exceeds 60s fast-failover limit.`)

  return {
    ready: blockers.length === 0,
    estimatedRtoSeconds: Math.max(10, input.dnsTtlSeconds + 15),
    estimatedRpoSeconds: Number((input.replicationLagMs / 1000).toFixed(2)),
    blockers,
  }
}

// ---------------------------------------------------------------------------
// #680 Unified War Room Incident Timeline
// ---------------------------------------------------------------------------
export interface WarRoomEvent {
  timestampIso: string
  source: 'infrahq-deploy' | 'bughq' | 'loghq' | 'statushq' | 'alert'
  severity: 'info' | 'warning' | 'critical'
  title: string
  detail: string
  correlationId?: string
}

export function buildUnifiedWarRoomTimeline(events: WarRoomEvent[]): {
  events: WarRoomEvent[]
  likelyRootCauseDeploy: WarRoomEvent | null
  criticalCount: number
} {
  const sorted = [...events].sort((a, b) => a.timestampIso.localeCompare(b.timestampIso))
  const firstCritical = sorted.find(e => e.severity === 'critical')
  let likelyRootCauseDeploy: WarRoomEvent | null = null
  if (firstCritical) {
    const priorDeploys = sorted.filter(e => e.source === 'infrahq-deploy' && e.timestampIso <= firstCritical.timestampIso)
    likelyRootCauseDeploy = priorDeploys[priorDeploys.length - 1] || null
  }
  return {
    events: sorted,
    likelyRootCauseDeploy,
    criticalCount: sorted.filter(e => e.severity === 'critical').length,
  }
}

// ---------------------------------------------------------------------------
// #681 Weekly Executive Infrastructure Digest
// ---------------------------------------------------------------------------
export function buildWeeklyExecutiveDigest(input: {
  teamName: string
  deploymentsCount: number
  /** Left out when nothing measured it. */
  uptimePercent?: number
  weeklySpendUsd: number
  previousWeekSpendUsd: number
  openCriticalIncidents: number
  verifiedBackups: number
  postureScore: number
}) {
  const spendDeltaPct = input.previousWeekSpendUsd > 0
    ? Number((((input.weeklySpendUsd - input.previousWeekSpendUsd) / input.previousWeekSpendUsd) * 100).toFixed(1))
    : 0
  const subject = `[InfraHQ Weekly] ${input.teamName}: ${input.uptimePercent === undefined ? '' : `${input.uptimePercent}% uptime, `}${input.deploymentsCount} deploys, $${input.weeklySpendUsd.toFixed(0)} spend`
  const markdown = [
    `# Weekly Infrastructure Digest: ${input.teamName}`,
    '',
    ...(input.uptimePercent === undefined ? [] : [`- **Availability:** ${input.uptimePercent}%`]),
    `- **Deployments Shipped:** ${input.deploymentsCount}`,
    `- **Weekly Cloud Spend:** $${input.weeklySpendUsd.toFixed(2)} (${spendDeltaPct >= 0 ? '+' : ''}${spendDeltaPct}% vs prior week)`,
    `- **Security Posture Score:** ${input.postureScore}/100`,
    `- **Verified DR Backups:** ${input.verifiedBackups}`,
    `- **Open Critical Incidents:** ${input.openCriticalIncidents}`,
  ].join('\n')
  return { subject, spendDeltaPct, markdown }
}

// ---------------------------------------------------------------------------
// #682 Engineering Velocity & DORA Metrics Engine
// ---------------------------------------------------------------------------
export interface DoraDeploymentRecord {
  id: string
  commitTimestampIso: string
  deployedTimestampIso: string
  failed: boolean
  recoveredTimestampIso?: string
}

export interface DoraMetricsSummary {
  deploymentFrequencyPerDay: number
  leadTimeMinutesMedian: number
  changeFailureRatePercent: number
  mttrMinutesMedian: number
  tier: 'Elite' | 'High' | 'Medium' | 'Low'
}

function median(values: number[]): number {
  if (!values.length)
    return 0
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 === 0 ? ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2 : (s[mid] ?? 0)
}

/** Reads what the measures need out of our own deployments, newest first as they are listed. */
export function doraRecords(deployments: Array<{ id: string, projectId: string, environmentId: string, status: string, createdAt: string, durationMs?: number }>): DoraDeploymentRecord[] {
  return deployments.map((d, i) => {
    const deployedAt = (dep: typeof d) => new Date(Date.parse(dep.createdAt) + (dep.durationMs || 0)).toISOString()
    const failed = d.status === 'failed' || d.status === 'rolled_back'
    // Listed newest first, so what came next sits earlier and the nearest one last.
    const recovery = failed
      ? deployments.slice(0, i).reverse().find(n => n.projectId === d.projectId && n.environmentId === d.environmentId && n.status === 'live')
      : undefined
    return {
      id: d.id,
      commitTimestampIso: d.createdAt,
      deployedTimestampIso: deployedAt(d),
      failed,
      recoveredTimestampIso: recovery ? deployedAt(recovery) : undefined,
    }
  })
}

export function computeDoraMetrics(deployments: DoraDeploymentRecord[], windowDays = 30): DoraMetricsSummary {
  const days = Math.max(1, windowDays)
  const deploymentFrequencyPerDay = Number((deployments.length / days).toFixed(2))
  const leadTimes = deployments
    .map(d => Math.max(0, (Date.parse(d.deployedTimestampIso) - Date.parse(d.commitTimestampIso)) / 60_000))
    .filter(Number.isFinite)
  const failed = deployments.filter(d => d.failed)
  const changeFailureRatePercent = deployments.length > 0
    ? Number(((failed.length / deployments.length) * 100).toFixed(1))
    : 0
  const mttrs = failed
    .filter(d => d.recoveredTimestampIso)
    .map(d => Math.max(0, (Date.parse(d.recoveredTimestampIso!) - Date.parse(d.deployedTimestampIso)) / 60_000))
    .filter(Number.isFinite)

  const leadTimeMinutesMedian = Number(median(leadTimes).toFixed(1))
  const mttrMinutesMedian = Number(median(mttrs).toFixed(1))

  let tier: DoraMetricsSummary['tier'] = 'Low'
  if (deploymentFrequencyPerDay >= 1 && leadTimeMinutesMedian <= 60 && changeFailureRatePercent <= 15 && mttrMinutesMedian <= 60)
    tier = 'Elite'
  else if (deploymentFrequencyPerDay >= 0.14 && leadTimeMinutesMedian <= 1440 && changeFailureRatePercent <= 20)
    tier = 'High'
  else if (deploymentFrequencyPerDay >= 0.03)
    tier = 'Medium'

  return {
    deploymentFrequencyPerDay,
    leadTimeMinutesMedian,
    changeFailureRatePercent,
    mttrMinutesMedian,
    tier,
  }
}

// ---------------------------------------------------------------------------
// #683 Issue-to-Deploy-to-Trace Cross-Linking
// ---------------------------------------------------------------------------
export function linkIssuesToDeploymentTrace(input: {
  commitMessages: string[]
  deploymentId: string
  releaseVersion: string
  bugHqBaseUrl?: string
  logHqBaseUrl?: string
}) {
  const issuePattern = /(?:\b([A-Z]{2,8}-\d+)\b|(?:^|[\s(])(#\d+)\b)/g
  const issueIds = new Set<string>()
  for (const msg of input.commitMessages) {
    let m: RegExpExecArray | null = issuePattern.exec(msg)
    while (m) {
      const id = m[1] || m[2]
      if (id)
        issueIds.add(id)
      m = issuePattern.exec(msg)
    }
    issuePattern.lastIndex = 0
  }
  const bugBase = (input.bugHqBaseUrl || 'https://bughq.org').replace(/\/+$/, '')
  const logBase = (input.logHqBaseUrl || 'https://loghq.org').replace(/\/+$/, '')
  return {
    deploymentId: input.deploymentId,
    releaseVersion: input.releaseVersion,
    linkedIssues: [...issueIds],
    traceLinks: {
      bughqReleaseUrl: `${bugBase}/releases/${encodeURIComponent(input.releaseVersion)}`,
      loghqTraceUrl: `${logBase}/traces?deployment=${encodeURIComponent(input.deploymentId)}`,
    },
  }
}

// ---------------------------------------------------------------------------
// #951-#958 FinOps Arbitrage, Waste Reclamation, Spend Anomaly, Cost Tags,
// Staging Sleep Schedules, Postmortem Generator & Failover Drills
// ---------------------------------------------------------------------------
export function analyzeCrossCloudArbitrage(resources: Array<{ id: string, name: string, provider: string, instanceType?: string, monthlyCents: number, cpuPct: number }>) {
  const recommendations: Array<{
    resourceId: string
    resourceName: string
    currentProvider: string
    currentMonthlyUsd: number
    suggestedTarget: string
    estimatedMonthlySavingsUsd: number
    rationale: string
  }> = []

  for (const r of resources) {
    if (r.monthlyCents < 1500)
      continue
    if (r.provider === 'aws' || r.provider === 'gcp') {
      const targetMonthlyUsd = Math.max(7, Math.round((r.monthlyCents / 100) * 0.28))
      const savingsUsd = Number(((r.monthlyCents / 100) - targetMonthlyUsd).toFixed(2))
      if (savingsUsd >= 10) {
        recommendations.push({
          resourceId: r.id,
          resourceName: r.name,
          currentProvider: r.provider,
          currentMonthlyUsd: Number((r.monthlyCents / 100).toFixed(2)),
          suggestedTarget: r.cpuPct < 25 ? 'Hetzner cax21 (ARM64)' : 'Hetzner cax41 / AWS Graviton Savings Plan',
          estimatedMonthlySavingsUsd: savingsUsd,
          rationale: `Observed CPU ${r.cpuPct}% on ${r.instanceType || r.provider}; equivalent ARM64 BYOC compute saves ~$${savingsUsd}/mo.`,
        })
      }
    }
  }

  return {
    recommendations,
    totalPotentialSavingsUsd: Number(recommendations.reduce((s, r) => s + r.estimatedMonthlySavingsUsd, 0).toFixed(2)),
  }
}

export function detectSpendAnomaly(dailySpendCents: number[]): {
  anomalyDetected: boolean
  latestCents: number
  baselineAvgCents: number
  deviationPct: number
  projectedMonthlyUsd: number
} {
  if (dailySpendCents.length < 2) {
    const latest = dailySpendCents[0] || 0
    return { anomalyDetected: false, latestCents: latest, baselineAvgCents: latest, deviationPct: 0, projectedMonthlyUsd: Number(((latest * 30) / 100).toFixed(2)) }
  }
  const latest = dailySpendCents[dailySpendCents.length - 1] || 0
  const history = dailySpendCents.slice(0, -1)
  const avg = Math.round(history.reduce((s, v) => s + v, 0) / history.length)
  const deviationPct = avg > 0 ? Number((((latest - avg) / avg) * 100).toFixed(1)) : 0
  return {
    anomalyDetected: deviationPct >= 25,
    latestCents: latest,
    baselineAvgCents: avg,
    deviationPct,
    projectedMonthlyUsd: Number(((latest * 30) / 100).toFixed(2)),
  }
}

export function buildStandardCostAttributionTags(input: { teamId: string, projectId: string, environment: string, customer?: string }): Record<string, string> {
  return {
    'infrahq:managed': 'true',
    'infrahq:team': input.teamId,
    'infrahq:project': input.projectId,
    'infrahq:env': input.environment,
    ...(input.customer ? { 'infrahq:customer': input.customer } : {}),
  }
}

/** The part of a week between a sleep time and the wake time after it, from 0 to 1. */
function shareAsleep(sleepCron: string, wakeCron: string): number {
  // A Monday, and the same for everyone, so that the answer never changes.
  const start = Date.UTC(2024, 0, 1)
  const end = start + 7 * 86_400_000
  let asleep = 0
  // From the minute before, since the next run is always a later one.
  let at = start - 60_000
  while (true) {
    const sleep = nextRun(sleepCron, new Date(at))
    if (!sleep || Date.parse(sleep) >= end)
      break
    const wake = nextRun(wakeCron, new Date(sleep))
    if (!wake)
      break
    // The week repeats, so a sleep that runs past its end counts in full.
    asleep += Date.parse(wake) - Date.parse(sleep)
    at = Date.parse(wake)
  }
  return Math.min(1, asleep / (end - start))
}

export function buildStagingSleepSchedule(input: {
  environmentId: string
  sleepCron?: string
  wakeCron?: string
  wakeOnHttpRequest?: boolean
  estimatedMonthlyCents: number
}) {
  const sleepCron = input.sleepCron || '0 20 * * 1-5'
  const wakeCron = input.wakeCron || '0 7 * * 1-5'
  const asleep = shareAsleep(sleepCron, wakeCron)
  return {
    environmentId: input.environmentId,
    sleepCron,
    wakeCron,
    wakeOnHttpRequest: input.wakeOnHttpRequest !== false,
    estimatedSavingsPct: Math.round(asleep * 100),
    estimatedMonthlySavingsUsd: Number(((input.estimatedMonthlyCents * asleep) / 100).toFixed(2)),
  }
}

export function generatePostmortemDraft(input: {
  incidentTitle: string
  deploymentId?: string
  commitSha?: string
  rollbackToSha?: string
  topErrorMessage?: string
  durationMinutes: number
}) {
  const now = new Date().toISOString()
  return {
    title: `Postmortem: ${input.incidentTitle}`,
    generatedAt: now,
    durationMinutes: input.durationMinutes,
    summary: `Production incident lasted ${input.durationMinutes}m${input.deploymentId ? ` following deployment ${input.deploymentId}` : ''}${input.rollbackToSha ? ` and was mitigated by rolling back to ${input.rollbackToSha}` : ''}.`,
    timeline: [
      { step: 'Trigger', detail: input.commitSha ? `Commit ${input.commitSha} deployed to production` : 'Elevated error/latency alert detected' },
      { step: 'Impact', detail: input.topErrorMessage || 'Error budget burn exceeded SLO threshold' },
      { step: 'Mitigation', detail: input.rollbackToSha ? `Rolled back to ${input.rollbackToSha}` : 'Service restarted and verified healthy' },
    ],
    actionItems: [
      'Add regression test covering root-cause path before re-deploying',
      'Enable 3x pre-switch HTTP healthcheck gate and BugHQ auto-rollback webhook',
    ],
  }
}

export function simulateMultiRegionFailoverDrill(regions: Array<{ region: string, provider: string, latencyMs: number, healthy: boolean }>) {
  const primary = regions[0]
  const standby = regions.slice(1).find(r => r.healthy)
  return {
    simulated: true,
    primaryRegion: primary?.region ?? null,
    failoverRegion: standby?.region || null,
    failoverProvider: standby?.provider || null,
    estimatedRtoSeconds: null,
    passed: Boolean(standby),
    summary: standby
      ? `${standby.region} (${standby.provider}) could take over from ${primary?.region}. Nothing was switched.`
      : 'No other healthy region could take over.',
  }
}
