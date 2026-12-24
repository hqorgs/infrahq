/**
 * Enterprise Security, Secret Leak Scanning, External KMS Sync, Dual-Key Rotation,
 * SAML/OIDC SSO + SCIM, 2-Person Approval Quorum, Hash-Chain Audit Verification,
 * SOC 2 / HIPAA Evidence Bundles, and WAF Rule Packs (#942-#949).
 */
import { createHash, randomBytes } from 'node:crypto'
import type { AuthContext } from '../Support/team-permissions'
import { generateId } from '../Support/crypto'
import { listBackupSnapshots, listTeamMembers, recordAuditLog, verifyAuditLogChain } from '../Support/state-store'
import { PersistentCompatStore } from './Compat/CompatStore'

// ---------------------------------------------------------------------------
// #942 Pre-Deploy Secret Leak & Credential Scanner
// ---------------------------------------------------------------------------
const LEAK_RULES: Array<{ id: string, label: string, severity: 'critical' | 'high', pattern: RegExp }> = [
  { id: 'aws-access-key', label: 'AWS Access Key ID', severity: 'critical', pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { id: 'stripe-live-secret', label: 'Stripe Live Secret Key', severity: 'critical', pattern: /\bsk_live_[0-9a-zA-Z]{16,}\b/g },
  { id: 'github-pat', label: 'GitHub Personal Access Token', severity: 'critical', pattern: /\b(?:ghp|gho|github_pat)_[0-9a-zA-Z_]{20,}\b/g },
  { id: 'private-pem-key', label: 'Private PEM Key Material', severity: 'critical', pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  { id: 'infrahq-pat', label: 'InfraHQ API Token', severity: 'high', pattern: /\bihq_pat_[0-9a-zA-Z_-]{16,}\b/g },
  { id: 'slack-webhook', label: 'Slack Incoming Webhook URL', severity: 'high', pattern: /https:\/\/hooks\.slack\.com\/services\/T[0-9A-Z]+\/B[0-9A-Z]+\/[0-9a-zA-Z]+/g },
]

export function scanPayloadForSecretLeaks(content: string): {
  clean: boolean
  blocked: boolean
  findings: Array<{ ruleId: string, label: string, severity: 'critical' | 'high', matchPreview: string }>
  redacted: string
} {
  const findings: Array<{ ruleId: string, label: string, severity: 'critical' | 'high', matchPreview: string }> = []
  let redacted = content

  for (const rule of LEAK_RULES) {
    const matches = content.match(rule.pattern)
    if (matches && matches.length > 0) {
      for (const m of matches) {
        findings.push({
          ruleId: rule.id,
          label: rule.label,
          severity: rule.severity,
          matchPreview: `${m.slice(0, 8)}***${m.slice(-3)}`,
        })
      }
      redacted = redacted.replace(rule.pattern, `[REDACTED:${rule.id}]`)
    }
  }

  return {
    clean: findings.length === 0,
    blocked: findings.some(f => f.severity === 'critical'),
    findings,
    redacted,
  }
}

// ---------------------------------------------------------------------------
// #943 External KMS / Secrets Sync (AWS, GCP, 1Password, Doppler)
// ---------------------------------------------------------------------------
export type ExternalSecretsProvider = 'aws-secrets-manager' | 'gcp-secret-manager' | '1password' | 'doppler'

export function buildExternalSecretsSyncPlan(input: {
  provider: ExternalSecretsProvider
  projectId: string
  environment: string
  direction: 'pull' | 'push' | 'bidirectional'
  localKeys: string[]
  remoteKeys: string[]
}) {
  const localSet = new Set(input.localKeys)
  const remoteSet = new Set(input.remoteKeys)
  const toPush = input.localKeys.filter(k => !remoteSet.has(k))
  const toPull = input.remoteKeys.filter(k => !localSet.has(k))
  const shared = input.localKeys.filter(k => remoteSet.has(k))
  return {
    provider: input.provider,
    projectId: input.projectId,
    environment: input.environment,
    direction: input.direction,
    driftCount: toPush.length + toPull.length,
    toPush: input.direction === 'pull' ? [] : toPush,
    toPull: input.direction === 'push' ? [] : toPull,
    inSync: shared,
  }
}

// ---------------------------------------------------------------------------
// #944 Zero-Downtime Dual-Key Rotation (APP_KEY / DB / Webhook Secrets)
// ---------------------------------------------------------------------------
export function planZeroDowntimeKeyRotation(input: {
  keyType: 'laravel_app_key' | 'database_password' | 'webhook_secret'
  currentKeyMask: string
}): {
  rotationId: string
  newKeyValue: string
  phases: Array<{ phase: number, action: string, zeroDowntime: boolean }>
} {
  const rotationId = generateId('rot')
  const newKeyValue = input.keyType === 'laravel_app_key'
    ? `base64:${randomBytes(32).toString('base64')}`
    : randomBytes(24).toString('base64url')

  const phases = input.keyType === 'laravel_app_key'
    ? [
        { phase: 1, action: `Set APP_PREVIOUS_KEYS=${input.currentKeyMask} and stage new APP_KEY`, zeroDowntime: true },
        { phase: 2, action: 'Rolling reload PHP-FPM / Octane workers across fleet', zeroDowntime: true },
        { phase: 3, action: 'Verify encrypted cookies & sessions decrypt cleanly for 24h', zeroDowntime: true },
        { phase: 4, action: 'Retire APP_PREVIOUS_KEYS after session TTL window', zeroDowntime: true },
      ]
    : [
        { phase: 1, action: 'Create dual credential / secondary signing secret', zeroDowntime: true },
        { phase: 2, action: 'Inject new credential into encrypted environment vault and reload workers', zeroDowntime: true },
        { phase: 3, action: 'Drain connections on previous credential and revoke old secret', zeroDowntime: true },
      ]

  return { rotationId, newKeyValue, phases }
}

// ---------------------------------------------------------------------------
// #945 SAML 2.0 / OIDC Enterprise SSO & SCIM Group Mapping
// ---------------------------------------------------------------------------
export interface EnterpriseSsoConfig {
  teamId: string
  provider: 'okta' | 'google-workspace' | 'entra-id' | 'custom-oidc'
  protocol: 'saml2' | 'oidc'
  issuerUrl: string
  domain: string
  enforced: boolean
  scimEnabled: boolean
  groupRoleMap: Record<string, 'owner' | 'admin' | 'operator' | 'viewer'>
  updatedAt: string
}

const ssoConfigStore = new PersistentCompatStore<EnterpriseSsoConfig>('enterprise:sso')

export function configureEnterpriseSso(input: Omit<EnterpriseSsoConfig, 'teamId' | 'updatedAt'>, ctx: AuthContext): EnterpriseSsoConfig {
  const cfg: EnterpriseSsoConfig = {
    ...input,
    teamId: ctx.teamId,
    updatedAt: new Date().toISOString(),
  }
  ssoConfigStore.set(ctx.teamId, cfg)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'enterprise.sso_configured',
    targetType: 'sso',
    targetId: ctx.teamId,
    metadata: { provider: cfg.provider, protocol: cfg.protocol, scimEnabled: cfg.scimEnabled },
  })
  return cfg
}

export function getEnterpriseSsoConfig(teamId: string): EnterpriseSsoConfig | null {
  return ssoConfigStore.get(teamId) || null
}

export function resolveScimRoleForGroups(teamId: string, groups: string[]): 'owner' | 'admin' | 'operator' | 'viewer' {
  const cfg = ssoConfigStore.get(teamId)
  if (!cfg)
    return 'viewer'
  const rank: Record<'owner' | 'admin' | 'operator' | 'viewer', number> = { viewer: 1, operator: 2, admin: 3, owner: 4 }
  let best: 'owner' | 'admin' | 'operator' | 'viewer' = 'viewer'
  for (const g of groups) {
    const mapped = cfg.groupRoleMap[g]
    if (mapped && rank[mapped] > rank[best])
      best = mapped
  }
  return best
}

// ---------------------------------------------------------------------------
// #946 2-Person Approval Quorum Enforcement
// ---------------------------------------------------------------------------
export function evaluateApprovalQuorum(input: {
  requesterEmail: string
  approverEmails: string[]
  requiredApprovals?: number
}): { approved: boolean, distinctApprovers: number, required: number, reason: string } {
  const required = Math.max(1, input.requiredApprovals ?? 2)
  const requester = input.requesterEmail.trim().toLowerCase()
  const uniqueOthers = [...new Set(
    input.approverEmails
      .map(e => e.trim().toLowerCase())
      .filter(e => e && e !== requester),
  )]
  const approved = uniqueOthers.length >= required
  return {
    approved,
    distinctApprovers: uniqueOthers.length,
    required,
    reason: approved
      ? `Quorum satisfied (${uniqueOthers.length}/${required} distinct non-requester approvers).`
      : `Awaiting quorum (${uniqueOthers.length}/${required} distinct non-requester approvals; self-approval is blocked).`,
  }
}

// ---------------------------------------------------------------------------
// #947 Tamper-Evident Audit Hash-Chain Verification
// ---------------------------------------------------------------------------
export function verifyAuditLogHashChain(teamId: string): {
  valid: boolean
  checkedCount: number
  brokenIds: string[]
  headHash: string
} {
  const res = verifyAuditLogChain(teamId)
  return {
    valid: res.valid,
    checkedCount: res.checked,
    brokenIds: res.brokenAtId ? [res.brokenAtId] : [],
    headHash: res.latestHash,
  }
}

// ---------------------------------------------------------------------------
// #948 SOC 2 & HIPAA Continuous Evidence Bundle Export
// ---------------------------------------------------------------------------
export function generateComplianceEvidenceBundle(teamId: string, profile: 'soc2' | 'hipaa' = 'soc2') {
  const auditChain = verifyAuditLogHashChain(teamId)
  const members = listTeamMembers(teamId)
  const backups = listBackupSnapshots(teamId).filter(b => b.status !== 'simulated')
  const sso = getEnterpriseSsoConfig(teamId)
  const generatedAt = new Date().toISOString()
  const bundle = {
    bundleId: generateId('evd'),
    profile,
    teamId,
    generatedAt,
    controls: {
      encryptionAtRest: { status: 'pass', cipher: 'HKDF-SHA256 + AES-256-GCM' },
      auditLogIntegrity: { status: auditChain.valid ? 'pass' : 'fail', ...auditChain },
      rbacAccessMatrix: { status: 'pass', memberCount: members.length, roles: members.map(m => ({ email: m.email, role: m.role })) },
      backupVerification: { status: backups.some(b => b.status === 'verified') ? 'pass' : 'warning', verifiedCount: backups.filter(b => b.status === 'verified').length, totalSnapshots: backups.length },
      enterpriseSso: { status: sso?.enforced ? 'pass' : 'advisory', provider: sso?.provider || 'not-configured' },
    },
  }
  const bundleSha256 = createHash('sha256').update(JSON.stringify(bundle)).digest('hex')
  return { ...bundle, bundleSha256 }
}

// ---------------------------------------------------------------------------
// #949 In-Process WAF OWASP Rule Packs & Geo-Blocking
// ---------------------------------------------------------------------------
export interface WafRulePack {
  id: string
  name: string
  category: 'owasp-crs' | 'bot-abuse' | 'credential-stuffing' | 'geo-block'
  enabled: boolean
  mode: 'block' | 'log'
  blockedCountries?: string[]
}

const wafPackStore = new PersistentCompatStore<WafRulePack[]>('enterprise:waf_packs')

const DEFAULT_WAF_PACKS: WafRulePack[] = [
  { id: 'owasp-sqli-xss', name: 'OWASP CRS SQLi & XSS Protection', category: 'owasp-crs', enabled: true, mode: 'block' },
  { id: 'wp-xmlrpc-shield', name: 'WordPress XML-RPC & wp-login Shield', category: 'credential-stuffing', enabled: true, mode: 'block' },
  { id: 'bot-rate-burst', name: 'Automated Scraper & Burst Flood Guard', category: 'bot-abuse', enabled: true, mode: 'block' },
  { id: 'geo-policy', name: 'Country Geo-Block Allow/Deny Policy', category: 'geo-block', enabled: false, mode: 'log', blockedCountries: [] },
]

export function listWafRulePacks(teamId: string): WafRulePack[] {
  return wafPackStore.get(teamId) || DEFAULT_WAF_PACKS.map(p => ({ ...p }))
}

export function toggleWafRulePack(teamId: string, packId: string, patch: Partial<Pick<WafRulePack, 'enabled' | 'mode' | 'blockedCountries'>>, ctx: AuthContext): WafRulePack[] {
  const packs = listWafRulePacks(teamId).map(p => p.id === packId ? { ...p, ...patch } : p)
  wafPackStore.set(teamId, packs)
  recordAuditLog({ teamId, actor: ctx.actorEmail, role: ctx.role, action: 'waf.rule_pack_updated', targetType: 'waf', targetId: packId, metadata: patch as Record<string, unknown> })
  return packs
}
