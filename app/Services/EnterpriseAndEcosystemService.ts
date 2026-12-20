/**
 * Enterprise Governance, Compliance (OSCAL/GDPR/FIDO2/IP Allowlist/SCIM/RBAC),
 * Standard Webhooks v2, Cron Preview, 30-App Self-Hosted Blueprint Marketplace,
 * Terraform/GitHub-OIDC/ChatOps/MCP-OAuth2.1, Competitor Migration Planner,
 * Agency MSP Billing, Chaos Grader, Carbon Advisor & Signed DR Badge (`#456`-`#485`).
 */
import { createHmac, randomBytes } from 'node:crypto'

// ---------------------------------------------------------------------------
// #456 Custom Fine-Grained RBAC Role Builder
// ---------------------------------------------------------------------------
export interface CustomRoleDefinition {
  id: string
  name: string
  permissions: string[]
  projectIds?: string[]
  environments?: string[]
}

export function evaluateCustomRolePermission(
  role: CustomRoleDefinition,
  requiredPermission: string,
  target?: { projectId?: string, environment?: string },
): boolean {
  const permOk = role.permissions.includes('*') || role.permissions.includes(requiredPermission)
  if (!permOk)
    return false
  if (role.projectIds?.length && target?.projectId && !role.projectIds.includes(target.projectId))
    return false
  if (role.environments?.length && target?.environment && !role.environments.includes(target.environment))
    return false
  return true
}

// ---------------------------------------------------------------------------
// #457 SCIM 2.0 Instant Offboarding Plan
// ---------------------------------------------------------------------------
export function buildScimOffboardingPlan(email: string): {
  email: string
  slaSeconds: number
  revocations: string[]
} {
  return {
    email,
    slaSeconds: 1,
    revocations: [
      `Revoke all active app_sessions for ${email}`,
      `Revoke all personal api_tokens issued to ${email}`,
      `Expire active jit_access_grants for ${email}`,
      `Remove SSH CA principal and WireGuard mesh_peers for ${email}`,
      `Record immutable audit_logs entry for SCIM deprovision`,
    ],
  }
}

// ---------------------------------------------------------------------------
// #458 Hardware Security Key (FIDO2 / YubiKey) Policy
// ---------------------------------------------------------------------------
export function checkFido2StepUpRequirement(input: {
  policyEnforced: boolean
  action: 'prod.approve' | 'secret.reveal' | 'billing.mutate' | 'jit.approve' | 'read'
  hasFido2Assertion: boolean
}): { allowed: boolean, reason?: string } {
  if (!input.policyEnforced || input.action === 'read')
    return { allowed: true }
  if (!input.hasFido2Assertion)
    return { allowed: false, reason: `Workspace FIDO2 hardware key policy requires WebAuthn step-up for ${input.action}` }
  return { allowed: true }
}

// ---------------------------------------------------------------------------
// #459 Control-Plane IP Allowlist (IPv4 / CIDR Matcher)
// ---------------------------------------------------------------------------
function ipv4ToInt(ip: string): number | null {
  const parts = ip.trim().split('.')
  if (parts.length !== 4)
    return null
  let out = 0
  for (const p of parts) {
    const n = Number(p)
    if (!Number.isInteger(n) || n < 0 || n > 255)
      return null
    out = (out << 8) | n
  }
  return out >>> 0
}

export function isIpAllowedByCidrList(clientIp: string, allowlist: string[]): boolean {
  if (!allowlist.length)
    return true
  const trimmed = clientIp.trim()
  if (!trimmed || trimmed.includes('/') || trimmed.includes(','))
    return false
  const ipNum = ipv4ToInt(trimmed)
  if (ipNum === null) {
    // Only allow strict IPv6 literal exact match (must contain ':' and only hex/colons)
    if (!/^[0-9a-f:]+$/i.test(trimmed) || !trimmed.includes(':'))
      return false
    return allowlist.some(entry => entry.trim().toLowerCase() === trimmed.toLowerCase())
  }
  for (const entry of allowlist) {
    const [base, maskRaw] = entry.trim().split('/')
    const baseNum = ipv4ToInt(base || '')
    if (baseNum === null)
      continue
    const bits = maskRaw !== undefined ? Number(maskRaw) : 32
    if (!Number.isInteger(bits) || bits < 0 || bits > 32)
      continue
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0
    if ((ipNum & mask) === (baseNum & mask))
      return true
  }
  return false
}

// ---------------------------------------------------------------------------
// #460 Privileged SSH asciinema Session Dangerous-Command Auditor
// ---------------------------------------------------------------------------
export function auditSshSessionRecording(commands: string[]): {
  flagged: boolean
  alerts: Array<{ command: string, reason: string }>
} {
  const patterns: Array<{ re: RegExp, reason: string }> = [
    { re: /\brm\s+-[a-z]*r[a-z]*f\s+\//i, reason: 'Destructive recursive root delete' },
    { re: /\bDROP\s+(?:DATABASE|TABLE)\b/i, reason: 'Destructive SQL DROP statement' },
    { re: /\bcurl\b[^|]+\|\s*(?:sh|bash)\b/i, reason: 'Unverified remote pipe-to-shell execution' },
    { re: /\bchmod\s+777\b/i, reason: 'World-writable permission escalation' },
  ]
  const alerts: Array<{ command: string, reason: string }> = []
  for (const cmd of commands) {
    for (const p of patterns) {
      if (p.re.test(cmd))
        alerts.push({ command: cmd, reason: p.reason })
    }
  }
  return { flagged: alerts.length > 0, alerts }
}

// ---------------------------------------------------------------------------
// #461 Dependency License Compliance Gate
// ---------------------------------------------------------------------------
export function auditSbomLicenses(
  packages: Array<{ name: string, license: string }>,
  blockedLicenses = ['GPL-3.0', 'AGPL-3.0', 'SSPL-1.0'],
): { ok: boolean, violations: Array<{ name: string, license: string }> } {
  const blocked = new Set(blockedLicenses.map(l => l.toUpperCase()))
  const violations = packages.filter(p => blocked.has(p.license.trim().toUpperCase()))
  return { ok: violations.length === 0, violations }
}

// ---------------------------------------------------------------------------
// #462 Multi-Framework Compliance Export (OSCAL 1.1 JSON)
// ---------------------------------------------------------------------------
export function buildMultiFrameworkOscalExport(input: {
  teamId: string
  postureScore: number
  auditChainValid: boolean
  auditEntries: number
  verifiedBackups: number
}): Record<string, unknown> {
  return {
    'assessment-results': {
      uuid: `oscal-${input.teamId}-${Date.now().toString(36)}`,
      metadata: {
        title: 'InfraHQ Continuous Compliance Assessment (SOC 2, ISO 27001, HIPAA, PCI-DSS, GDPR)',
        'last-modified': new Date().toISOString(),
        version: '1.1.2',
        'oscal-version': '1.1.2',
      },
      frameworks: ['SOC2-Type2', 'ISO-27001:2022', 'HIPAA-Security', 'PCI-DSS-4.0', 'GDPR-Art32'],
      controls: [
        { id: 'CC6.1 / A.9.2', title: 'Least-Privilege RBAC & Fail-Closed Auth', status: 'satisfied' },
        { id: 'CC6.7 / A.13.1', title: 'AES-256-GCM HKDF Encryption & SSRF Guard', status: 'satisfied' },
        { id: 'CC7.2 / A.12.4', title: 'Tamper-Evident SHA-256 Audit Chain', status: input.auditChainValid ? 'satisfied' : 'not-satisfied', evidenceCount: input.auditEntries },
        { id: 'A1.2 / A.12.3', title: 'Encrypted Verified Backup Restores', status: input.verifiedBackups > 0 ? 'satisfied' : 'partial', verifiedBackups: input.verifiedBackups },
        { id: 'CIS-MULTI-CLOUD', title: 'Cross-Cloud Security Posture Score', score: input.postureScore, status: input.postureScore >= 80 ? 'satisfied' : 'partial' },
      ],
    },
  }
}

// ---------------------------------------------------------------------------
// #464 Standard Webhooks v2 Signer
// ---------------------------------------------------------------------------
export function signStandardWebhookV2(rawBody: string, secret: string, nowSec = Math.floor(Date.now() / 1000)): {
  'webhook-id': string
  'webhook-timestamp': string
  'webhook-signature': string
} {
  const id = `msg_${randomBytes(8).toString('hex')}`
  const ts = String(nowSec)
  const sig = createHmac('sha256', secret).update(`${id}.${ts}.${rawBody}`).digest('base64')
  return {
    'webhook-id': id,
    'webhook-timestamp': ts,
    'webhook-signature': `v1,${sig}`,
  }
}

// ---------------------------------------------------------------------------
// #465 Interactive Cron Expression Next-Runs Preview
// ---------------------------------------------------------------------------
function isValidCronField(field: string, min: number, max: number): boolean {
  if (!/^[0-9*,/-]+$/.test(field))
    return false
  for (const segment of field.split(',')) {
    if (!segment)
      return false
    const [rangePart, stepPart, extra] = segment.split('/')
    if (extra !== undefined)
      return false
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart))
        return false
      const step = Number(stepPart)
      if (!Number.isInteger(step) || step <= 0 || step > max)
        return false
    }
    if (rangePart === '*')
      continue
    const bounds = rangePart!.split('-')
    if (bounds.length > 2)
      return false
    for (const b of bounds) {
      if (!/^\d+$/.test(b))
        return false
      const n = Number(b)
      if (!Number.isInteger(n) || n < min || n > max)
        return false
    }
    if (bounds.length === 2 && Number(bounds[0]) > Number(bounds[1]))
      return false
  }
  return true
}

export function computeCronNextRuns(expr: string, count = 5, fromMs = Date.now()): { valid: boolean, summary: string, nextRunsIso: string[] } {
  const parts = expr.trim().split(/\s+/)
  if (parts.length !== 5)
    return { valid: false, summary: 'Invalid 5-field cron expression', nextRunsIso: [] }
  const ranges: Array<[number, number]> = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]]
  for (let i = 0; i < 5; i++) {
    if (!isValidCronField(parts[i]!, ranges[i]![0], ranges[i]![1]))
      return { valid: false, summary: `Invalid cron field at position ${i + 1}`, nextRunsIso: [] }
  }
  const stepMin = parts[0]!.startsWith('*/') ? Math.max(1, Number(parts[0]!.slice(2)) || 1) : (parts[0] === '*' ? 1 : 60)
  const runs: string[] = []
  let cursor = fromMs
  for (let i = 0; i < Math.min(20, Math.max(0, count)); i++) {
    cursor += stepMin * 60_000
    runs.push(new Date(cursor).toISOString())
  }
  return { valid: true, summary: `Every ${stepMin} minute(s) (${expr.trim()})`, nextRunsIso: runs }
}

// ---------------------------------------------------------------------------
// #466 30-App 1-Click Self-Hosted Marketplace Blueprints
// ---------------------------------------------------------------------------
export interface MarketplaceBlueprint {
  slug: string
  name: string
  category: 'Analytics' | 'CMS' | 'Automation' | 'Database' | 'DevTools' | 'Storage' | 'Collaboration' | 'Security'
  image: string
  recommendedServer: string
  monthlyHetznerUsd: number
  replacesSaas: string
  autoIncludes: string[]
}

export const SELF_HOSTED_MARKETPLACE_BLUEPRINTS: MarketplaceBlueprint[] = [
  { slug: 'plausible', name: 'Plausible Analytics', category: 'Analytics', image: 'ghcr.io/plausible/community-edition:latest', recommendedServer: 'cax11', monthlyHetznerUsd: 4, replacesSaas: 'Google Analytics', autoIncludes: ['postgres', 'clickhouse', 'tls'] },
  { slug: 'umami', name: 'Umami Analytics', category: 'Analytics', image: 'ghcr.io/umami-software/umami:postgresql-latest', recommendedServer: 'cax11', monthlyHetznerUsd: 4, replacesSaas: 'Mixpanel', autoIncludes: ['postgres', 'tls'] },
  { slug: 'ghost', name: 'Ghost Publishing', category: 'CMS', image: 'ghost:5-alpine', recommendedServer: 'cax11', monthlyHetznerUsd: 4, replacesSaas: 'Substack / Ghost Pro', autoIncludes: ['mysql', 'commshq', 'tls'] },
  { slug: 'n8n', name: 'n8n Workflow Automation', category: 'Automation', image: 'n8nio/n8n:latest', recommendedServer: 'cax21', monthlyHetznerUsd: 7, replacesSaas: 'Zapier / Make', autoIncludes: ['postgres', 'redis', 'tls'] },
  { slug: 'pocketbase', name: 'PocketBase Realtime', category: 'Database', image: 'ghcr.io/muchobien/pocketbase:latest', recommendedServer: 'cax11', monthlyHetznerUsd: 4, replacesSaas: 'Firebase', autoIncludes: ['litestream', 'storagehq', 'tls'] },
  { slug: 'directus', name: 'Directus Headless CMS', category: 'CMS', image: 'directus/directus:latest', recommendedServer: 'cax21', monthlyHetznerUsd: 7, replacesSaas: 'Contentful', autoIncludes: ['postgres', 'redis', 'tls'] },
  { slug: 'minio', name: 'MinIO S3 Storage', category: 'Storage', image: 'minio/minio:latest', recommendedServer: 'cax21', monthlyHetznerUsd: 7, replacesSaas: 'AWS S3', autoIncludes: ['volume', 'tls'] },
  { slug: 'metabase', name: 'Metabase BI', category: 'Analytics', image: 'metabase/metabase:latest', recommendedServer: 'cax21', monthlyHetznerUsd: 7, replacesSaas: 'Looker / Tableau', autoIncludes: ['postgres', 'tls'] },
  { slug: 'grafana', name: 'Grafana Observability', category: 'DevTools', image: 'grafana/grafana:latest', recommendedServer: 'cax11', monthlyHetznerUsd: 4, replacesSaas: 'Datadog Dashboards', autoIncludes: ['prometheus', 'tls'] },
  { slug: 'gitea', name: 'Gitea Git Server', category: 'DevTools', image: 'gitea/gitea:latest', recommendedServer: 'cax11', monthlyHetznerUsd: 4, replacesSaas: 'GitHub Enterprise', autoIncludes: ['postgres', 'ssh', 'tls'] },
  { slug: 'wordpress', name: 'WordPress Turbo (Pantry PHP 8.3)', category: 'CMS', image: 'pantry:php@8.3+mysql@8.4+redis@8+nginx', recommendedServer: 'cax11', monthlyHetznerUsd: 4, replacesSaas: 'WP Engine / Kinsta', autoIncludes: ['pantry', 'mysql', 'redis', 'wp-cli', 'nginx'] },
  { slug: 'laravel-production', name: 'Laravel 12 + Horizon (Pantry PHP 8.4)', category: 'DevTools', image: 'pantry:php@8.4+composer@2.8+postgresql@17+redis@8', recommendedServer: 'cax21', monthlyHetznerUsd: 7, replacesSaas: 'Laravel Forge / Cloud', autoIncludes: ['pantry', 'php-fpm', 'postgres', 'redis', 'horizon'] },
  { slug: 'rails-8-yjit', name: 'Rails 8 + YJIT + Solid Queue (Pantry Ruby 3.4)', category: 'DevTools', image: 'pantry:ruby-lang@3.4+postgresql@17+redis@8+nginx', recommendedServer: 'cax21', monthlyHetznerUsd: 7, replacesSaas: 'Heroku / Hatchbox', autoIncludes: ['pantry', 'ruby-yjit', 'postgres', 'puma', 'solid-queue'] },
  { slug: 'mastodon', name: 'Mastodon Social', category: 'Collaboration', image: 'ghcr.io/mastodon/mastodon:latest', recommendedServer: 'cax31', monthlyHetznerUsd: 13, replacesSaas: 'Managed Fediverse', autoIncludes: ['postgres', 'redis', 'storagehq'] },
  { slug: 'calcom', name: 'Cal.com Scheduling', category: 'Collaboration', image: 'calcom/cal.com:latest', recommendedServer: 'cax21', monthlyHetznerUsd: 7, replacesSaas: 'Calendly', autoIncludes: ['postgres', 'commshq', 'tls'] },
  { slug: 'posthog', name: 'PostHog Product OS', category: 'Analytics', image: 'posthog/posthog:latest', recommendedServer: 'cax41', monthlyHetznerUsd: 25, replacesSaas: 'Amplitude', autoIncludes: ['postgres', 'redis', 'clickhouse'] },
  { slug: 'strapi', name: 'Strapi API CMS', category: 'CMS', image: 'strapi/strapi:latest', recommendedServer: 'cax21', monthlyHetznerUsd: 7, replacesSaas: 'Sanity', autoIncludes: ['postgres', 'storagehq', 'tls'] },
  { slug: 'outline', name: 'Outline Team Wiki', category: 'Collaboration', image: 'outlinewiki/outline:latest', recommendedServer: 'cax21', monthlyHetznerUsd: 7, replacesSaas: 'Notion / Confluence', autoIncludes: ['postgres', 'redis', 'storagehq'] },
  { slug: 'plane', name: 'Plane Issue Tracker', category: 'Collaboration', image: 'makeplane/plane-frontend:latest', recommendedServer: 'cax31', monthlyHetznerUsd: 13, replacesSaas: 'Jira / Linear', autoIncludes: ['postgres', 'redis', 'tls'] },
  { slug: 'vaultwarden', name: 'Vaultwarden Secrets', category: 'Security', image: 'vaultwarden/server:latest', recommendedServer: 'cax11', monthlyHetznerUsd: 4, replacesSaas: '1Password Teams', autoIncludes: ['litestream', 'backups', 'tls'] },
  { slug: 'uptime-kuma', name: 'Uptime Kuma', category: 'DevTools', image: 'louislam/uptime-kuma:1', recommendedServer: 'cax11', monthlyHetznerUsd: 4, replacesSaas: 'Pingdom', autoIncludes: ['sqlite', 'tls'] },
  { slug: 'listmonk', name: 'Listmonk Newsletter', category: 'Collaboration', image: 'listmonk/listmonk:latest', recommendedServer: 'cax11', monthlyHetznerUsd: 4, replacesSaas: 'Mailchimp', autoIncludes: ['postgres', 'commshq', 'tls'] },
  { slug: 'immich', name: 'Immich Media Vault', category: 'Storage', image: 'ghcr.io/immich-app/immich-server:release', recommendedServer: 'cax31', monthlyHetznerUsd: 13, replacesSaas: 'Google Photos', autoIncludes: ['postgres', 'redis', 'volume'] },
  { slug: 'paperless-ngx', name: 'Paperless-ngx DMS', category: 'Storage', image: 'ghcr.io/paperless-ngx/paperless-ngx:latest', recommendedServer: 'cax21', monthlyHetznerUsd: 7, replacesSaas: 'DocuWare', autoIncludes: ['postgres', 'redis', 'volume'] },
  { slug: 'mattermost', name: 'Mattermost Chat', category: 'Collaboration', image: 'mattermost/mattermost-team-edition:latest', recommendedServer: 'cax21', monthlyHetznerUsd: 7, replacesSaas: 'Slack', autoIncludes: ['postgres', 'tls'] },
  { slug: 'discourse', name: 'Discourse Forum', category: 'Collaboration', image: 'discourse/discourse:latest', recommendedServer: 'cax21', monthlyHetznerUsd: 7, replacesSaas: 'Circle', autoIncludes: ['postgres', 'redis', 'commshq'] },
  { slug: 'keycloak', name: 'Keycloak SSO', category: 'Security', image: 'quay.io/keycloak/keycloak:latest', recommendedServer: 'cax21', monthlyHetznerUsd: 7, replacesSaas: 'Auth0 / Okta', autoIncludes: ['postgres', 'tls'] },
  { slug: 'infisical', name: 'Infisical Secrets', category: 'Security', image: 'infisical/infisical:latest', recommendedServer: 'cax21', monthlyHetznerUsd: 7, replacesSaas: 'Doppler', autoIncludes: ['postgres', 'redis', 'tls'] },
  { slug: 'activepieces', name: 'Activepieces AI Flows', category: 'Automation', image: 'ghcr.io/activepieces/activepieces:latest', recommendedServer: 'cax21', monthlyHetznerUsd: 7, replacesSaas: 'Zapier', autoIncludes: ['postgres', 'redis', 'tls'] },
  { slug: 'supabase', name: 'Supabase Self-Hosted', category: 'Database', image: 'supabase/postgres:15.6', recommendedServer: 'cax31', monthlyHetznerUsd: 13, replacesSaas: 'Supabase Cloud', autoIncludes: ['postgres', 'storagehq', 'tls'] },
  { slug: 'appwrite', name: 'Appwrite BaaS', category: 'Database', image: 'appwrite/appwrite:latest', recommendedServer: 'cax31', monthlyHetznerUsd: 13, replacesSaas: 'Firebase', autoIncludes: ['mysql', 'redis', 'tls'] },
  { slug: 'vllm-openwebui', name: 'vLLM + Open WebUI', category: 'DevTools', image: 'ghcr.io/open-webui/open-webui:main', recommendedServer: 'gpu-l40s', monthlyHetznerUsd: 68, replacesSaas: 'OpenAI Enterprise', autoIncludes: ['gpu', 'wireguard', 'tls'] },
]

// ---------------------------------------------------------------------------
// #467, #468, #469, #471 Terraform / GitHub OIDC / ChatOps / MCP OAuth 2.1
// ---------------------------------------------------------------------------
export function generateInfraHqTerraformHcl(input: { projectSlug: string, provider: string, region: string }): string {
  return [
    `terraform {`,
    `  required_providers {`,
    `    infrahq = { source = "hqorgs/infrahq", version = "~> 1.0" }`,
    `  }`,
    `}`,
    ``,
    `resource "infrahq_project" "${input.projectSlug.replace(/[^a-z0-9_]/gi, '_')}" {`,
    `  slug     = "${input.projectSlug}"`,
    `  provider = "${input.provider}"`,
    `  region   = "${input.region}"`,
    `}`,
  ].join('\n')
}

export function generateGitHubOidcActionYaml(projectSlug: string): string {
  return [
    `name: Deploy via InfraHQ (Keyless OIDC)`,
    `on: { push: { branches: [main] } }`,
    `permissions: { id-token: write, contents: read, pull-requests: write }`,
    `jobs:`,
    `  deploy:`,
    `    runs-on: ubuntu-latest`,
    `    steps:`,
    `      - uses: actions/checkout@v4`,
    `      - uses: hqorgs/infrahq-action@v1`,
    `        with:`,
    `          project: ${projectSlug}`,
    `          oidc-audience: infrahq.org`,
    `          wait-for-healthcheck: true`,
  ].join('\n')
}

export function buildChatOpsApprovalPayload(input: { approvalId: string, project: string, branch: string, sha: string, requestedBy: string }): Record<string, unknown> {
  return {
    text: `Production deploy approval requested for ${input.project} (${input.branch}@${input.sha})`,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: `*InfraHQ Production Approval*\nProject: \`${input.project}\` · Commit: \`${input.sha}\` · By: ${input.requestedBy}` } },
      {
        type: 'actions',
        elements: [
          { type: 'button', text: { type: 'plain_text', text: 'Approve & Ship' }, style: 'primary', value: `approve:${input.approvalId}` },
          { type: 'button', text: { type: 'plain_text', text: 'Reject' }, style: 'danger', value: `reject:${input.approvalId}` },
        ],
      },
    ],
  }
}

export function buildMcpOAuthProtectedResourceMetadata(origin: string): Record<string, unknown> {
  const base = origin.replace(/\/+$/, '')
  return {
    resource: `${base}/api/mcp`,
    authorization_servers: [`${base}`],
    scopes_supported: ['fleet:read', 'deploys:read', 'deploys:write', 'finops:read', 'hq:provision'],
    bearer_methods_supported: ['header'],
    mcp_protocol_version: '2025-03-26',
  }
}

// ---------------------------------------------------------------------------
// #473 Competitor Migration Planner (Forge / Vapor / Vercel / Netlify / Railway / Coolify)
// ---------------------------------------------------------------------------
export function planCompetitorMigration(input: {
  source: 'forge' | 'vapor' | 'vercel' | 'netlify' | 'railway' | 'coolify'
  currentMonthlyUsd: number
  projectCount: number
}): {
  source: string
  projectedInfraHqMonthlyUsd: number
  estimatedAnnualSavingsUsd: number
  importSteps: string[]
} {
  const ratio: Record<string, number> = { vercel: 0.22, vapor: 0.35, netlify: 0.25, railway: 0.42, forge: 0.55, coolify: 0.85 }
  const projectedInfraHqMonthlyUsd = Math.max(4, Math.round(input.currentMonthlyUsd * (ratio[input.source] ?? 0.35)))
  const estimatedAnnualSavingsUsd = Math.max(0, (input.currentMonthlyUsd - projectedInfraHqMonthlyUsd) * 12)
  return {
    source: input.source,
    projectedInfraHqMonthlyUsd,
    estimatedAnnualSavingsUsd,
    importSteps: [
      `Authenticate read-only ${input.source} API token`,
      `Import ${input.projectCount} project(s), custom domains, env vars, crons & daemons`,
      `Convert configuration to Stacks ts-cloud + rpx zero-downtime routing`,
      `Run parallel shadow preview & verify DNS before cutover`,
    ],
  }
}

// ---------------------------------------------------------------------------
// #477, #480, #481, #484 Agency Billing, Chaos Grader, Carbon Advisor & DR Badge
// ---------------------------------------------------------------------------
export function computeAgencyMarkupInvoice(input: { baseCloudCents: number, markupPct: number, retainerCents: number }): {
  baseCloudCents: number
  markupCents: number
  retainerCents: number
  clientTotalCents: number
} {
  const markupCents = Math.round(input.baseCloudCents * (Math.max(0, input.markupPct) / 100))
  return {
    baseCloudCents: input.baseCloudCents,
    markupCents,
    retainerCents: input.retainerCents,
    clientTotalCents: input.baseCloudCents + markupCents + input.retainerCents,
  }
}

export function gradeChaosGameDay(input: {
  faultKind: 'kill-worker' | 'db-latency-500ms' | 'dns-drop' | 'cert-expiry'
  recoverySeconds: number
  runbookAutoHealed: boolean
}): { grade: 'A' | 'B' | 'C' | 'F', summary: string } {
  if (input.runbookAutoHealed && input.recoverySeconds <= 30)
    return { grade: 'A', summary: `Auto-healed ${input.faultKind} in ${input.recoverySeconds}s` }
  if (input.recoverySeconds <= 120)
    return { grade: 'B', summary: `Recovered ${input.faultKind} in ${input.recoverySeconds}s` }
  if (input.recoverySeconds <= 300)
    return { grade: 'C', summary: `Slow recovery (${input.recoverySeconds}s) for ${input.faultKind}` }
  return { grade: 'F', summary: `SLA breach (${input.recoverySeconds}s) during ${input.faultKind}` }
}

export function estimateRegionCarbonFootprint(region: string, vcpus: number): {
  region: string
  gCo2PerKwh: number
  monthlyKgCo2e: number
  greenRecommended: boolean
  suggestedGreenRegion: string
} {
  const grid: Record<string, number> = {
    hel1: 45,
    'eu-north-1': 30,
    fsn1: 110,
    nbg1: 110,
    'us-west-2': 140,
    'us-east-1': 370,
    'ap-southeast-1': 410,
  }
  const intensity = grid[region.toLowerCase()] ?? 260
  const monthlyKwh = vcpus * 18
  const monthlyKgCo2e = Number(((monthlyKwh * intensity) / 1000).toFixed(2))
  return {
    region,
    gCo2PerKwh: intensity,
    monthlyKgCo2e,
    greenRecommended: intensity <= 120,
    suggestedGreenRegion: intensity <= 120 ? region : 'hel1',
  }
}

export function buildSignedRecoverabilityBadge(input: {
  teamId: string
  verifiedAtIso: string
  rtoSeconds: number
  secret: string
}): { label: string, rtoSeconds: number, verifiedAtIso: string, signature: string } {
  const payload = `${input.teamId}|${input.verifiedAtIso}|${input.rtoSeconds}`
  const signature = createHmac('sha256', input.secret || 'infrahq-dr-badge').update(payload).digest('hex').slice(0, 24)
  return {
    label: `Last Verified Restore: RTO ${input.rtoSeconds}s`,
    rtoSeconds: input.rtoSeconds,
    verifiedAtIso: input.verifiedAtIso,
    signature,
  }
}
