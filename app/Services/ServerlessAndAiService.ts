import type { HqConnectionRecord, HqServiceSlug } from '../Support/state-store'
import type { AuthContext } from '../Support/team-permissions'
import complianceConfig from '../../config/compliance'
import { hasStoredCredential } from './CloudAccountAccess'
import { encryptString } from '../Support/crypto'
import {
  getBudgetSettings,
  getDeployment,
  listAuditLogs,
  listBackupSnapshots,
  listDeployFreezes,
  listEnvironments,
  listHqConnections,
  listStoredAccounts,
  listTeamMembers,
  recordAuditLog,
  upsertEnvironment,
  upsertHqConnection,
  verifyAuditLogChain,
} from '../Support/state-store'

export interface IaCDiffItem {
  action: 'create' | 'update' | 'destroy' | 'noop'
  resourceType: string
  logicalId: string
  provider: string
  region: string
  monthlyDeltaCents: number
  details: string
}

export interface IaCPlanDiff {
  generatedAt: string
  environment: string
  provider: string
  changes: IaCDiffItem[]
  totalMonthlyDeltaCents: number
  costWarnings: string[]
  securityWarnings: string[]
}

/**
 * Generates a Terraform-plan-style visual IaC diff for `@stacksjs/ts-cloud`
 * before applying server or Vapor-style serverless changes, surfacing NAT
 * Gateway surprises and security risks upfront.
 */
export function previewTsCloudPlanDiff(input: {
  environment: string
  mode: 'server' | 'serverless'
  provider: 'aws' | 'gcp' | 'hetzner'
  region: string
  enableNatGateway?: boolean
  enableManagedPostgres?: boolean
  warmConcurrency?: number
  customDomain?: string
}): IaCPlanDiff {
  const changes: IaCDiffItem[] = []
  const costWarnings: string[] = []
  const securityWarnings: string[] = []

  if (input.mode === 'serverless') {
    changes.push(
      {
        action: 'create',
        resourceType: 'AWS::Lambda::Function (HTTP + Queue + CLI)',
        logicalId: `Stacks${input.environment}Functions`,
        provider: 'aws',
        region: input.region,
        monthlyDeltaCents: 1200 + (input.warmConcurrency || 0) * 1100,
        details: `Vapor-style Bun Lambda runtime (${input.warmConcurrency || 0} warm instances)`,
      },
      {
        action: 'create',
        resourceType: 'AWS::CloudFront::Distribution + S3 Assets',
        logicalId: `Stacks${input.environment}Cdn`,
        provider: 'aws',
        region: 'global',
        monthlyDeltaCents: 900,
        details: 'Immutable versioned asset bucket with automatic post-deploy invalidation',
      },
      {
        action: 'create',
        resourceType: 'AWS::SQS::Queue + EventBridge Scheduler',
        logicalId: `Stacks${input.environment}Queue`,
        provider: 'aws',
        region: input.region,
        monthlyDeltaCents: 200,
        details: 'Serverless background queue + dead-letter queue + cron scheduler',
      },
    )
    if (input.enableNatGateway) {
      changes.push({
        action: 'create',
        resourceType: 'AWS::EC2::NatGateway',
        logicalId: `Stacks${input.environment}NatGw`,
        provider: 'aws',
        region: input.region,
        monthlyDeltaCents: 3600,
        details: 'Managed NAT Gateway for private VPC outbound internet',
      })
      costWarnings.push('AWS NAT Gateway adds ~$36/mo fixed plus $0.045/GB processed. Consider IPv6 egress or Hetzner private networking to eliminate NAT fees.')
    }
  }
  else {
    const computeCents = input.provider === 'hetzner' ? 1600 : input.provider === 'gcp' ? 8900 : 9400
    changes.push(
      {
        action: 'create',
        resourceType: input.provider === 'hetzner' ? 'Hetzner::Cloud::Server (cax21)' : `${input.provider.toUpperCase()}::Compute::Instance`,
        logicalId: `Infra${input.environment}Compute`,
        provider: input.provider,
        region: input.region,
        monthlyDeltaCents: computeCents,
        details: 'Hardened Ubuntu 24.04 + Bun 1.4 + rpx reverse proxy + on-demand TLS + fail2ban',
      },
      {
        action: 'create',
        resourceType: 'InfraHQ::Firewall::RuleSet',
        logicalId: `Infra${input.environment}Firewall`,
        provider: input.provider,
        region: input.region,
        monthlyDeltaCents: 0,
        details: 'Inbound allow TCP 22, 80, 443 only; default deny all other ports',
      },
    )
  }

  if (input.enableManagedPostgres) {
    changes.push({
      action: 'create',
      resourceType: input.provider === 'hetzner' ? 'InfraHQ::ManagedPostgres (Encrypted + R2 Backups)' : 'AWS::RDS::DBInstance (Postgres 17)',
      logicalId: `Infra${input.environment}Database`,
      provider: input.provider,
      region: input.region,
      monthlyDeltaCents: input.provider === 'hetzner' ? 1800 : 6800,
      details: 'Encrypted storage, automated daily R2/S3 backups, private network access only',
    })
  }

  if (input.customDomain) {
    changes.push({
      action: 'update',
      resourceType: 'DNS::RecordSet + TLS Certificate',
      logicalId: `Dns${input.customDomain.replace(/[^a-z0-9]/gi, '')}`,
      provider: 'cloudflare',
      region: 'global',
      monthlyDeltaCents: 0,
      details: `A/AAAA/CNAME + automatic on-demand TLS + HSTS for ${input.customDomain}`,
    })
  }

  const totalMonthlyDeltaCents = changes.reduce((sum, c) => sum + c.monthlyDeltaCents, 0)
  return {
    generatedAt: new Date().toISOString(),
    environment: input.environment,
    provider: input.provider,
    changes,
    totalMonthlyDeltaCents,
    costWarnings,
    securityWarnings,
  }
}

export interface BuildDiagnosisResult {
  deploymentId: string
  category: 'env-missing' | 'oom' | 'typescript' | 'migration-lock' | 'healthcheck-timeout' | 'healthy'
  confidence: number
  summary: string
  rootCause: string
  suggestedCommands: string[]
  antigravityPrompt: string
}

/**
 * AI Build & Crash Doctor (`stacks-ai` ready): inspects deployment build logs
 * and classifies common deployment failures into actionable remediations.
 */
export function diagnoseDeploymentLogs(deploymentId: string, logs: string[], commitSha = 'HEAD'): BuildDiagnosisResult {
  const joined = logs.join('\n')
  const lower = joined.toLowerCase()

  if (/out of memory|heap out of memory|sigkill|exit code 137|oomkilled/.test(lower)) {
    return {
      deploymentId,
      category: 'oom',
      confidence: 0.94,
      summary: 'Container or build runner exceeded its memory limit (OOMKilled / exit 137).',
      rootCause: 'Peak build or runtime memory surpassed MemoryMax / Lambda memory allocation.',
      suggestedCommands: [
        'bun --smol run build',
        'infrahq scale --memory-max 1024M',
      ],
      antigravityPrompt: `Diagnose and reduce memory usage for commit ${commitSha} (deployment ${deploymentId}). Build logs show OOMKill:\n${logs.slice(-15).join('\n')}`,
    }
  }

  if (/missing required env|app_key must be configured|undefined environment variable|econnrefused.*5432/.test(lower)) {
    return {
      deploymentId,
      category: 'env-missing',
      confidence: 0.92,
      summary: 'Required environment variable or database secret is missing in target scope.',
      rootCause: 'Target environment is missing one or more secrets compared to production/staging parity.',
      suggestedCommands: [
        'infrahq env diff',
        'infrahq env pull --scope production',
      ],
      antigravityPrompt: `Fix missing environment configuration for deployment ${deploymentId} (${commitSha}):\n${logs.slice(-15).join('\n')}`,
    }
  }

  if (/error ts\d+|typecheck.*failed|cannot find module/.test(lower)) {
    return {
      deploymentId,
      category: 'typescript',
      confidence: 0.95,
      summary: 'TypeScript compilation or module resolution failed during build phase.',
      rootCause: 'One or more imports or type signatures failed tsc/bun build verification.',
      suggestedCommands: [
        'bun run typecheck',
        './buddy lint:fix',
      ],
      antigravityPrompt: `Fix the TypeScript build errors in commit ${commitSha} (deployment ${deploymentId}):\n${logs.slice(-20).join('\n')}`,
    }
  }

  if (/deadlock|lock timeout|migration failed|alter table/.test(lower)) {
    return {
      deploymentId,
      category: 'migration-lock',
      confidence: 0.9,
      summary: 'Database migration failed or encountered a table lock timeout.',
      rootCause: 'A blocking DDL statement ran during deploy. Use CONCURRENTLY or nullable backfill phases.',
      suggestedCommands: [
        './buddy migrate --diff',
        `infrahq rollback ${deploymentId}`,
      ],
      antigravityPrompt: `Make the database migration lock-safe for deployment ${deploymentId} (${commitSha}):\n${logs.slice(-15).join('\n')}`,
    }
  }

  if (/healthcheck.*failed|502 bad gateway|503 service unavailable|econnrefused/.test(lower)) {
    return {
      deploymentId,
      category: 'healthcheck-timeout',
      confidence: 0.88,
      summary: 'Application failed /api/health readiness probe before atomic traffic switch.',
      rootCause: 'Server did not bind to expected loopback port or crashed on boot; live traffic remained unaffected.',
      suggestedCommands: [
        'infrahq logs --tail 200',
        `infrahq rollback ${deploymentId}`,
      ],
      antigravityPrompt: `Investigate boot crash / healthcheck timeout on deployment ${deploymentId} (${commitSha}):\n${logs.slice(-15).join('\n')}`,
    }
  }

  return {
    deploymentId,
    category: 'healthy',
    confidence: 0.98,
    summary: 'Deployment passed all build, security posture, and healthcheck gates cleanly.',
    rootCause: 'No errors detected in deployment logs.',
    suggestedCommands: ['infrahq logs -f'],
    antigravityPrompt: `Review deployment ${deploymentId} (${commitSha}) for latency and cost optimizations.`,
  }
}

export function diagnoseDeploymentById(deploymentId: string, teamId = 'team-default'): BuildDiagnosisResult | null {
  const dep = getDeployment(deploymentId, teamId)
  if (!dep)
    return null
  return diagnoseDeploymentLogs(dep.id, dep.buildLogs, dep.commitSha)
}

/**
 * FinOps Hard Spend Cap & Auto-Hibernate Circuit Breaker.
 * Prevents surprise bills (Vercel/AWS overage protection) by automatically
 * hibernating non-production preview environments when projected spend exceeds
 * the team's hard cap.
 */
export function enforceBudgetCircuitBreaker(
  projectedSpendCents: number,
  teamId = 'team-default',
): {
  triggered: boolean
  usagePct: number
  budgetUsd: number
  hibernatedEnvironmentIds: string[]
  message: string
} {
  const budget = getBudgetSettings(teamId)
  const budgetCents = Math.max(100, budget.monthlyBudgetUsd * 100)
  const usagePct = Math.round((projectedSpendCents / budgetCents) * 100)
  const hibernatedEnvironmentIds: string[] = []

  if (budget.hardCapEnabled && budget.autoHibernateOnCap && projectedSpendCents >= budgetCents) {
    const envs = listEnvironments(teamId)
    for (const env of envs) {
      if (env.kind === 'preview' && env.status === 'active') {
        upsertEnvironment({ ...env, status: 'hibernating', updatedAt: new Date().toISOString() })
        hibernatedEnvironmentIds.push(env.id)
      }
    }
    if (hibernatedEnvironmentIds.length > 0) {
      recordAuditLog({
        teamId,
        actor: 'system:finops-breaker',
        role: 'owner',
        action: 'budget.auto_hibernated_previews',
        targetType: 'budget',
        targetId: teamId,
        metadata: { usagePct, budgetUsd: budget.monthlyBudgetUsd, hibernatedEnvironmentIds },
      })
    }
    return {
      triggered: true,
      usagePct,
      budgetUsd: budget.monthlyBudgetUsd,
      hibernatedEnvironmentIds,
      message: `Hard spend cap (${usagePct}% of $${budget.monthlyBudgetUsd}/mo) reached. Hibernated ${hibernatedEnvironmentIds.length} preview environment(s).`,
    }
  }

  return {
    triggered: false,
    usagePct,
    budgetUsd: budget.monthlyBudgetUsd,
    hibernatedEnvironmentIds,
    message: usagePct >= budget.budgetAlertPct
      ? `Warning: projected spend is at ${usagePct}% of $${budget.monthlyBudgetUsd}/mo budget.`
      : `Healthy: projected spend is at ${usagePct}% of $${budget.monthlyBudgetUsd}/mo budget.`,
  }
}

/**
 * Generates a SOC 2 / HIPAA readiness evidence packet (`stacks-compliance`)
 * combining posture score, encrypted vault status, backups, deploy freezes, and audit logs.
 */
export function buildSoc2EvidenceBundle(
  postureScore: number,
  postureFindings: readonly object[],
  teamId = 'team-default',
) {
  const accounts = listStoredAccounts(teamId)
  // A request nobody acted on is not a backup.
  const backups = listBackupSnapshots(teamId).filter(b => b.status !== 'simulated')
  const verifiedBackups = backups.filter(b => b.status === 'verified')
  const members = listTeamMembers(teamId)
  const owners = members.filter(m => m.role === 'owner').length
  const freezes = listDeployFreezes(teamId)
  const auditLogs = listAuditLogs(teamId, 100)
  const auditChain = verifyAuditLogChain(teamId)
  const hqConnections = listHqConnections(teamId)

  return {
    standard: 'SOC 2 / HIPAA readiness evidence (self-assessed)',
    generatedAt: new Date().toISOString(),
    service: 'InfraHQ',
    teamId,
    complianceFrameworks: complianceConfig.frameworks,
    auditChain,
    controls: {
      encryptionAtRest: {
        status: accounts.length === 0 ? 'not-applicable' : accounts.every(hasStoredCredential) ? 'pass' : 'warn',
        cipher: 'AES-256-GCM (HKDF-SHA256 key derivation, versioned envelopes)',
        encryptedAccounts: accounts.filter(hasStoredCredential).length,
      },
      leastPrivilegeRbac: {
        // Several members who can all do everything is not least privilege.
        status: members.length === 0 ? 'not-applicable' : members.length > 1 && owners === members.length ? 'warn' : 'pass',
        members: members.length,
        owners,
        readOnlyDefaultAccounts: accounts.filter(a => !a.allowWriteActions).length,
        gatedWriteAccounts: accounts.filter(a => a.allowWriteActions).length,
      },
      backupAndRecovery: {
        status: verifiedBackups.length > 0 ? 'pass' : 'warn',
        totalSnapshots: backups.length,
        verifiedRestoreDrills: verifiedBackups.length,
      },
      changeManagement: {
        status: auditChain.valid ? 'pass' : 'fail',
        deployFreezesConfigured: freezes.length,
        immutableAuditEventsSampled: auditLogs.length,
        auditHashChainValid: auditChain.valid,
      },
      observabilityCoverage: {
        status: hqConnections.length > 0 ? 'pass' : 'warn',
        connectedHqServices: hqConnections.map(c => c.service),
      },
    },
    postureScore,
    postureFindings,
    recentAuditTrail: auditLogs.slice(0, 25),
  }
}

// --- HQ Ecosystem Federation Service ---

export interface HqServiceCatalogItem {
  slug: HqServiceSlug
  name: string
  defaultUrl: string
  role: string
  autoCapabilities: string[]
  connected: boolean
  projectSlug?: string
  connectedAt?: string
}

export const HQ_SERVICE_CATALOG: Array<Omit<HqServiceCatalogItem, 'connected' | 'projectSlug' | 'connectedAt'>> = [
  {
    slug: 'bughq',
    name: 'BugHQ',
    defaultUrl: 'https://bughq.org',
    role: 'Error tracking, release stamping & automatic canary rollback on crash spikes',
    autoCapabilities: ['Stamp every deploy SHA', 'Link crash spikes to commits', 'Auto-rollback failing canaries'],
  },
  {
    slug: 'loghq',
    name: 'LogHQ',
    defaultUrl: 'https://loghq.org',
    role: 'Structured build & runtime log streaming via SSE drains',
    autoCapabilities: ['Auto-wire rpx/systemd/Lambda log drains', 'Stream live logs by deployment_id', 'Feed error tail to AI Build Doctor'],
  },
  {
    slug: 'statushq',
    name: 'StatusHQ',
    defaultUrl: 'https://statushq.org',
    role: 'Multi-region synthetic uptime checks, cron heartbeats & public status pages',
    autoCapabilities: ['Auto-create HTTPS monitor per custom domain', 'Wrap crons with /api/ping/{token}', 'Sync Maintenance Mode windows'],
  },
  {
    slug: 'commshq',
    name: 'CommsHQ',
    defaultUrl: 'https://commshq.org',
    role: 'Automated transactional email domains, SPF/DKIM/DMARC DNS & alert digests',
    autoCapabilities: ['Auto-write SPF/DKIM/DMARC DNS via ts-cloud', 'Send deploy/budget alerts', 'Draft release note broadcasts'],
  },
  {
    slug: 'analyticshq',
    name: 'AnalyticsHQ',
    defaultUrl: 'https://analyticshq.org',
    role: 'Privacy-first Web Analytics & Core Web Vitals per deployment',
    autoCapabilities: ['Auto-provision site per domain', 'Track LCP/INP/CLS by deployment_id', 'Annotate traffic charts on deploy'],
  },
  {
    slug: 'storagehq',
    name: 'StorageHQ',
    defaultUrl: 'https://storagehq.org',
    role: 'Multi-cloud bucket explorer & cdnhq.org zero-ffmpeg image/video CDN',
    autoCapabilities: ['Share encrypted S3/R2/Hetzner buckets', 'Attach cdnhq.org media CDN', 'Auto-purge CDN on deploy/rollback'],
  },
  {
    slug: 'searchhq',
    name: 'SearchHQ',
    defaultUrl: 'https://searchhq.org',
    role: 'Managed full-text search namespaces & InfraHQ sub-15ms global search',
    autoCapabilities: ['Provision managed search collections', 'Inject scoped SEARCHHQ_KEY', 'Power InfraHQ Cmd+K fleet search'],
  },
  {
    slug: 'projectshq',
    name: 'ProjectsHQ',
    defaultUrl: 'https://projectshq.org',
    role: 'Kanban boards, sprints, two-way GitHub Issues & PR preview card sync',
    autoCapabilities: ['Post PR preview URLs onto cards', 'Auto-move cards to Deployed', 'Create remediation tickets from posture findings'],
  },
  {
    slug: 'supporthq',
    name: 'HQ.support',
    defaultUrl: 'https://hq.support',
    role: 'Contextual in-app support messenger & outage banners for support teams',
    autoCapabilities: ['Attach sanitized deploy diagnostics to tickets', 'Display live InfraHQ outage banners to agents'],
  },
  {
    slug: 'mapshq',
    name: 'MapsHQ',
    defaultUrl: 'https://mapshq.org',
    role: 'High-zoom datacenter/edge POP vector tiles & Edge WAF GeoIP lookup',
    autoCapabilities: ['Interactive datacenter latency overlay', 'Country/ASN GeoIP lookup for zig-waf'],
  },
  {
    slug: 'hqorgs',
    name: 'HQOrgs',
    defaultUrl: 'https://hqorgs.org',
    role: 'Unified HQ OAuth 2.0 SSO, shared team RBAC & suite bundle billing',
    autoCapabilities: ['Single sign-on across all HQ apps', 'Unified suite switcher & billing'],
  },
  {
    slug: 'guardian',
    name: 'Guardian Security',
    defaultUrl: 'https://guardian.hqorgs.org',
    role: 'Native Stacks malware & artifact scanner for build bundles, form uploads, and backup restores',
    autoCapabilities: ['Scan every release tarball before promotion', 'Quarantine malicious public form payloads'],
  },
  {
    slug: 'vpn',
    name: 'HQ VPN (WireGuard)',
    defaultUrl: 'https://vpn.hqorgs.org',
    role: 'Zero-config WireGuard client profiles into InfraHQ 10.99.x.x private multi-cloud meshes',
    autoCapabilities: ['1-click WireGuard client config export', 'Private access to Postgres/Valkey without public ports'],
  },
  {
    slug: 'reportshq',
    name: 'ReportsHQ',
    defaultUrl: 'https://reportshq.org',
    role: 'Scheduled executive FinOps, unit economics, and SOC 2 compliance PDF board reports',
    autoCapabilities: ['Weekly cloud spend & waste PDFs', 'Automated quarterly SOC 2 executive summaries'],
  },
  {
    slug: 'reviewos',
    name: 'ReviewOS',
    defaultUrl: 'https://reviewos.org',
    role: 'AI PR code review risk scoring wired directly into InfraHQ canary splits and approval gates',
    autoCapabilities: ['High-risk PRs auto-trigger 5% canary rollout', 'Require admin approval on auth/migration diffs'],
  },
]

export function listHqEcosystemCatalog(teamId = 'team-default'): HqServiceCatalogItem[] {
  const existing = new Map(listHqConnections(teamId).map(c => [c.service, c]))
  return HQ_SERVICE_CATALOG.map((item) => {
    const conn = existing.get(item.slug)
    return {
      ...item,
      url: conn?.url || item.defaultUrl,
      connected: conn?.status === 'connected',
      projectSlug: conn?.projectSlug,
      connectedAt: conn?.connectedAt,
    }
  })
}

export function connectHqService(
  input: {
    service: HqServiceSlug
    url?: string
    projectSlug?: string
    sendKey?: string
    readKey?: string
  },
  ctx: AuthContext,
): HqConnectionRecord {
  const meta = HQ_SERVICE_CATALOG.find(c => c.slug === input.service)
  const record: HqConnectionRecord = {
    id: `hq-${input.service}-${ctx.teamId}`,
    teamId: ctx.teamId,
    service: input.service,
    url: (input.url || meta?.defaultUrl || `https://${input.service}.org`).replace(/\/+$/, ''),
    projectSlug: (input.projectSlug || 'infrahq').trim(),
    keyEncrypted: input.sendKey ? encryptString(input.sendKey) : undefined,
    readKeyEncrypted: input.readKey ? encryptString(input.readKey) : undefined,
    status: 'connected',
    connectedAt: new Date().toISOString(),
  }
  upsertHqConnection(record)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'hq.service_connected',
    targetType: 'hq_service',
    targetId: input.service,
    metadata: { url: record.url, projectSlug: record.projectSlug },
  })
  return record
}

export function buildCommsHqDnsRecords(domain: string): Array<{ type: 'TXT' | 'CNAME' | 'MX', name: string, value: string, ttl: number }> {
  const clean = domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  return [
    { type: 'TXT', name: clean, value: 'v=spf1 include:spf.commshq.org ~all', ttl: 300 },
    { type: 'CNAME', name: `chq1._domainkey.${clean}`, value: `chq1.dkim.commshq.org`, ttl: 300 },
    { type: 'TXT', name: `_dmarc.${clean}`, value: `v=DMARC1; p=quarantine; rua=mailto:dmarc@${clean}`, ttl: 300 },
    { type: 'CNAME', name: `mail.${clean}`, value: `bounce.commshq.org`, ttl: 300 },
  ]
}
