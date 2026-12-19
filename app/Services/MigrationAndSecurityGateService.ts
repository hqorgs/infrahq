/**
 * Pre-Deploy Safety & Supply-Chain Security Gates:
 *   - Zero-Downtime SQL Migration Safety Linter (#317)
 *   - Build/Commit Secret-Leak Scanner (#344)
 *   - CycloneDX 1.5 SBOM + SLSA v1 Provenance Attestation (#336, #337)
 *   - Preview Bundle-Size Performance Budget Gate (#384)
 *   - Sovereign EU-Only Data Residency Enforcement & GDPR DPA Generator (#338)
 */
import * as crypto from 'node:crypto'
import type { AuthContext } from '../Support/team-permissions'
import { getOverrideMap, recordAuditLog, setOverride } from '../Support/state-store'

export interface MigrationLintIssue {
  severity: 'error' | 'warning'
  rule: string
  message: string
  remediation: string
}

/**
 * Inspects SQL or TypeScript Kysely migration files for table-locking DDL statements
 * that would cause downtime during zero-downtime blue/green deployments (`#317`).
 */
export function lintMigrationSafety(source: string): { safe: boolean, issues: MigrationLintIssue[] } {
  const issues: MigrationLintIssue[] = []

  if (/CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?!CONCURRENTLY\b)/i.test(source)) {
    issues.push({
      severity: 'error',
      rule: 'require-concurrent-index',
      message: 'CREATE INDEX without CONCURRENTLY acquires a write lock on the table.',
      remediation: 'Use CREATE INDEX CONCURRENTLY so live writes continue uninterrupted.',
    })
  }

  if (/ADD\s+COLUMN\s+[^;\n]*\bNOT\s+NULL\b(?![^;\n]*\bDEFAULT\b)/i.test(source)) {
    issues.push({
      severity: 'error',
      rule: 'not-null-without-default',
      message: 'Adding a NOT NULL column without a DEFAULT fails on non-empty tables or locks during rewrite.',
      remediation: 'Add the column as nullable (or with a constant DEFAULT), backfill in batches, then apply a NOT VALID check constraint.',
    })
  }

  if (/ALTER\s+TABLE\s+\S+\s+DROP\s+COLUMN\b/i.test(source)) {
    issues.push({
      severity: 'warning',
      rule: 'unsafe-drop-column',
      message: 'Dropping a column while old application instances still query it will cause runtime SQL errors.',
      remediation: 'Deploy code that stops reading the column first, then drop the column in a follow-up migration.',
    })
  }

  if (/ALTER\s+TABLE\s+\S+\s+ALTER\s+COLUMN\s+\S+\s+(?:SET\s+DATA\s+)?TYPE\b/i.test(source)) {
    issues.push({
      severity: 'error',
      rule: 'blocking-column-type-rewrite',
      message: 'ALTER COLUMN TYPE rewrites the full table under an ACCESS EXCLUSIVE lock.',
      remediation: 'Use expand-and-contract: add a new column, dual-write, backfill, swap, and drop the old column.',
    })
  }

  if (/\bTRUNCATE\s+TABLE\b/i.test(source)) {
    issues.push({
      severity: 'error',
      rule: 'destructive-truncate',
      message: 'TRUNCATE TABLE permanently deletes data and acquires an exclusive lock.',
      remediation: 'Remove TRUNCATE from production migrations.',
    })
  }

  return {
    safe: !issues.some(i => i.severity === 'error'),
    issues,
  }
}

export interface SecretLeakHit {
  file: string
  rule: string
  preview: string
}

const SECRET_LEAK_RULES: Array<{ rule: string, pattern: RegExp }> = [
  { rule: 'aws-access-key', pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { rule: 'stripe-live-secret', pattern: /\bsk_live_[0-9a-zA-Z]{16,}\b/g },
  { rule: 'github-pat', pattern: /\b(?:ghp|ghs|github_pat)_[0-9a-zA-Z_]{20,}\b/g },
  { rule: 'infrahq-pat', pattern: /\bihq_(?:pat|live)_[0-9a-zA-Z_-]{16,}\b/g },
  { rule: 'private-key-pem', pattern: /-----BEGIN (?:RSA |EC |OPENSSH |)PRIVATE KEY-----/g },
]

/**
 * Scans built frontend assets or commit diffs for accidentally leaked production secrets (`#344`).
 */
export function scanArtifactsForLeakedSecrets(files: Array<{ path: string, content: string }>): {
  clean: boolean
  hits: SecretLeakHit[]
} {
  const hits: SecretLeakHit[] = []
  for (const f of files) {
    for (const r of SECRET_LEAK_RULES) {
      r.pattern.lastIndex = 0
      const match = r.pattern.exec(f.content)
      if (match) {
        const raw = match[0]
        hits.push({
          file: f.path,
          rule: r.rule,
          preview: `${raw.slice(0, 8)}***${raw.slice(-3)}`,
        })
      }
    }
  }
  return { clean: hits.length === 0, hits }
}

/**
 * Generates a CycloneDX 1.5 SBOM JSON payload for a deployment release (`#336`).
 */
export function generateCycloneDxSbom(input: {
  projectName: string
  version: string
  dependencies: Record<string, string>
}) {
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: `urn:uuid:${crypto.randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      component: {
        type: 'application',
        name: input.projectName,
        version: input.version,
      },
      tools: [{ vendor: 'InfraHQ', name: 'infrahq-sbom', version: '1.1.0' }],
    },
    components: Object.entries(input.dependencies).map(([name, version]) => ({
      type: 'library',
      name,
      version: version.replace(/^[^0-9]*/, ''),
      purl: `pkg:npm/${encodeURIComponent(name)}@${encodeURIComponent(version.replace(/^[^0-9]*/, ''))}`,
    })),
  }
}

/**
 * Generates a signed SLSA v1.0 provenance attestation for an immutable build artifact (`#337`).
 */
export function generateSlsaProvenance(input: {
  deploymentId: string
  repoUrl: string
  commitSha: string
  artifactDigestSha256: string
}) {
  const secret = process.env.APP_KEY || 'infrahq-slsa-dev-signer-012345'
  const statement = {
    _type: 'https://in-toto.io/Statement/v1',
    subject: [{ name: `infrahq-release-${input.deploymentId}.tar.zst`, digest: { sha256: input.artifactDigestSha256 } }],
    predicateType: 'https://slsa.dev/provenance/v1',
    predicate: {
      buildDefinition: {
        buildType: 'https://infrahq.org/build/sandbox/v1',
        externalParameters: { repository: input.repoUrl, commitSha: input.commitSha },
      },
      runDetails: {
        builder: { id: 'https://infrahq.org/builders/bun-sandbox/v1' },
        metadata: { invocationId: input.deploymentId, finishedOn: new Date().toISOString() },
      },
    },
  }
  const canonical = JSON.stringify(statement)
  const signature = crypto.createHmac('sha256', secret).update(canonical).digest('base64url')
  return { statement, signature, algorithm: 'HMAC-SHA256-SLSA-v1' }
}

/**
 * Evaluates JS/CSS bundle delta on PR previews (`#384`).
 */
export function evaluatePreviewBundleBudget(input: {
  currentGzipKb: number
  baselineGzipKb: number
  maxDeltaKb?: number
}) {
  const maxDeltaKb = input.maxDeltaKb ?? 25
  const deltaKb = Number((input.currentGzipKb - input.baselineGzipKb).toFixed(2))
  return {
    withinBudget: deltaKb <= maxDeltaKb,
    currentGzipKb: input.currentGzipKb,
    baselineGzipKb: input.baselineGzipKb,
    deltaKb,
    maxDeltaKb,
    summary: deltaKb > maxDeltaKb
      ? `Bundle grew by +${deltaKb} KB gzip (exceeds +${maxDeltaKb} KB budget)`
      : `Bundle delta ${deltaKb >= 0 ? `+${deltaKb}` : deltaKb} KB gzip (within +${maxDeltaKb} KB budget)`,
  }
}

const EU_SOVEREIGN_REGIONS = new Set([
  'fsn1',
  'nbg1',
  'hel1',
  'eu-central-1',
  'eu-west-1',
  'eu-west-3',
  'eu-north-1',
  'europe-west1',
  'europe-west3',
  'europe-west4',
  'europe-north1',
])

export function getSovereignSettings(teamId = 'team-default'): {
  euOnly: boolean
  allowedRegions: string[]
  pinAiToEuOrLocal: boolean
} {
  const map = getOverrideMap('sovereign', teamId)
  return {
    euOnly: map.get('euOnly') === 'true',
    allowedRegions: [...EU_SOVEREIGN_REGIONS],
    pinAiToEuOrLocal: map.get('pinAiToEuOrLocal') !== 'false',
  }
}

export function setSovereignEuMode(enabled: boolean, ctx: AuthContext) {
  setOverride('sovereign', 'euOnly', String(enabled), ctx.teamId)
  setOverride('sovereign', 'pinAiToEuOrLocal', String(enabled), ctx.teamId)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'sovereign.eu_mode.updated',
    targetType: 'workspace',
    targetId: ctx.teamId,
    metadata: { euOnly: enabled },
  })
  return getSovereignSettings(ctx.teamId)
}

export function enforceSovereignRegion(teamId: string, region: string): { allowed: true } | { allowed: false, error: string } {
  const settings = getSovereignSettings(teamId)
  if (!settings.euOnly)
    return { allowed: true }
  const clean = region.trim().toLowerCase()
  if (EU_SOVEREIGN_REGIONS.has(clean))
    return { allowed: true }
  return {
    allowed: false,
    error: `Sovereign EU Residency Mode blocks region "${region}". Allowed EU regions: ${settings.allowedRegions.join(', ')}.`,
  }
}

export function generateGdprDpaSummary(teamId = 'team-default') {
  const settings = getSovereignSettings(teamId)
  return {
    teamId,
    euSovereignEnforced: settings.euOnly,
    dataResidencyRegions: settings.euOnly ? settings.allowedRegions : ['global'],
    encryptionStandard: 'AES-256-GCM (HKDF-SHA256) at rest + TLS 1.3 in transit',
    subprocessors: settings.euOnly
      ? ['Hetzner Online GmbH (Germany/Finland)', 'Google Cloud Europe (Frankfurt)', 'Cloudflare EU Regional Services']
      : ['Amazon Web Services', 'Google Cloud Platform', 'Hetzner Online GmbH', 'Cloudflare'],
    generatedAt: new Date().toISOString(),
  }
}
