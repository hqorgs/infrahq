import * as crypto from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  authenticateUser,
  computeTotpCode,
  decideJitElevation,
  issuePasskeyChallenge,
  logoutSessionCookie,
  registerUserAccount,
  requestJitElevation,
  resolveSessionCookieAuth,
  verifyTotpCode,
} from '../app/Services/AuthSessionService'
import { createOrUpdatePrPreview, createProject, handleGitLabOrBitbucketWebhook } from '../app/Services/DeploymentEngineService'
import {
  captureTunnelWebhookRequest,
  createLocalDevTunnel,
  evaluateProjectFeatureFlag,
  generateShadowTrafficRpxConfig,
  getEdgeKvValues,
  getUnderAttackStatus,
  replayCapturedTunnelRequest,
  setEdgeKvValue,
  setProjectFeatureFlag,
  setUnderAttackMode,
} from '../app/Services/EdgePlatformService'
import { scanPayloadWithGuardian } from '../app/Services/GuardianMalwareService'
import {
  enforceSovereignRegion,
  evaluatePreviewBundleBudget,
  generateCycloneDxSbom,
  generateGdprDpaSummary,
  generateSlsaProvenance,
  lintMigrationSafety,
  scanArtifactsForLeakedSecrets,
  setSovereignEuMode,
} from '../app/Services/MigrationAndSecurityGateService'
import {
  evaluatePreviewForwardAuth,
  resolveSkewPinnedDeployment,
  signPreviewUnlockToken,
} from '../app/Services/PreviewAuthService'
import { generateOpaqueToken, hashApiToken } from '../app/Support/crypto'
import { createTeamInvite, resetStateStoreForTests } from '../app/Support/state-store'
import type { AuthContext } from '../app/Support/team-permissions'

let tmpDir = ''
const ownerCtx: AuthContext = {
  authenticated: true,
  userId: 'u-r3-owner',
  actorEmail: 'owner@r3.infrahq.org',
  teamId: 'team-r3',
  role: 'owner',
  authMethod: 'session',
  scopes: ['*'],
}

beforeAll(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'infrahq-r3-auth-'))
  process.env.INFRAHQ_STATE_DB = join(tmpDir, 'r3-auth.sqlite')
  process.env.APP_KEY = 'round3-auth-platform-test-key-0123456789'
  resetStateStoreForTests()
})

afterAll(() => {
  resetStateStoreForTests()
  rmSync(tmpDir, { recursive: true, force: true })
})

describe('Round 3 Auth, JIT Elevation, Preview Skew, Supply Chain & Edge Platform', () => {
  it('registers users, redeems workspace invites, verifies scrypt passwords, sessions, Passkey challenges, TOTP 2FA & JIT elevation (#286, #342)', () => {
    const reg = registerUserAccount({
      name: 'Alice Founder',
      email: 'alice@r3.dev',
      password: 'VeryStrongPassword123!',
      workspaceName: 'Alice Cloud',
    })
    expect(reg.ok).toBe(true)
    if (!reg.ok) return

    const sess = resolveSessionCookieAuth(`ihq_session=${encodeURIComponent(reg.sessionToken)}`)
    expect(sess?.email).toBe('alice@r3.dev')
    expect(sess?.role).toBe('owner')

    // Invite a second user into Alice's workspace as operator
    const rawInv = generateOpaqueToken('ihq_inv')
    createTeamInvite({
      teamId: reg.teamId,
      email: 'bob@r3.dev',
      role: 'operator',
      tokenHash: hashApiToken(rawInv),
      invitedBy: 'alice@r3.dev',
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    })

    const bobReg = registerUserAccount({
      name: 'Bob Operator',
      email: 'bob@r3.dev',
      password: 'BobStrongPassword123!',
      inviteToken: rawInv,
    })
    expect(bobReg.ok).toBe(true)
    if (!bobReg.ok) return
    expect(bobReg.teamId).toBe(reg.teamId)
    expect(bobReg.role).toBe('operator')

    // JIT temporary elevation: Bob requests admin -> Alice approves -> Bob's session resolves as admin!
    const jit = requestJitElevation({ requestedRole: 'admin', reason: 'Emergency Postgres index rebuild', durationMinutes: 30 }, {
      authenticated: true,
      userId: bobReg.user.id,
      actorEmail: 'bob@r3.dev',
      teamId: reg.teamId,
      role: 'operator',
      authMethod: 'session',
      scopes: ['*'],
    })
    const decided = decideJitElevation(jit.id, 'approved', { ...ownerCtx, teamId: reg.teamId, actorEmail: 'alice@r3.dev' })
    expect(decided.ok).toBe(true)

    const bobElevatedSess = resolveSessionCookieAuth(`ihq_session=${encodeURIComponent(bobReg.sessionToken)}`)
    expect(bobElevatedSess?.role).toBe('admin')

    // Login + Logout + Passkey + RFC 6238 TOTP verification
    expect(authenticateUser({ email: 'alice@r3.dev', password: 'wrong' }).ok).toBe(false)
    expect(authenticateUser({ email: 'alice@r3.dev', password: 'VeryStrongPassword123!', teamId: reg.teamId }).ok).toBe(true)
    logoutSessionCookie(`ihq_session=${encodeURIComponent(reg.sessionToken)}`)
    expect(resolveSessionCookieAuth(`ihq_session=${encodeURIComponent(reg.sessionToken)}`)).toBeNull()

    expect(issuePasskeyChallenge('alice@r3.dev').challenge.length).toBeGreaterThan(20)
    const totpHex = crypto.randomBytes(20).toString('hex')
    const now = Date.now()
    const validCode = computeTotpCode(Buffer.from(totpHex, 'hex'), 0, now)
    expect(verifyTotpCode(totpHex, validCode, now)).toBe(true)
    expect(verifyTotpCode(totpHex, '000000', now)).toBe(false)
  })

  it('enforces preview forward-auth, deployment skew protection, and GitLab webhooks (#311, #315, #316)', () => {
    const { project } = createProject({ name: 'Skew App', repoUrl: 'https://gitlab.com/hqorgs/skew-app', gitProvider: 'gitlab' }, ownerCtx)
    const prev = createOrUpdatePrPreview({ projectId: project.id, prNumber: 7, branch: 'feat/skew', commitSha: 'aa11bb2' }, ownerCtx)
    expect(prev.ok).toBe(true)
    if (!prev.ok) return

    // Team-SSO protected preview denies unauthenticated, allows signed unlock token
    const denied = evaluatePreviewForwardAuth({ environmentId: prev.environment.id, teamId: ownerCtx.teamId })
    expect(denied.allowed).toBe(false)
    const tok = signPreviewUnlockToken(prev.environment.id, 'reviewer@r3.dev')
    const allowed = evaluatePreviewForwardAuth({ environmentId: prev.environment.id, teamId: ownerCtx.teamId, unlockToken: tok })
    expect(allowed.allowed).toBe(true)

    // Skew protection pins mid-session browser request to its deployment ID
    const skew = resolveSkewPinnedDeployment({ projectId: project.id, teamId: ownerCtx.teamId, requestedDeploymentId: prev.deployment.id })
    expect(skew.pinned).toBe(true)
    expect(skew.headers['x-infrahq-skew-protection']).toBe('pinned')

    // GitLab webhook auth & MR preview trigger
    const glBody = JSON.stringify({
      project: { path_with_namespace: 'hqorgs/skew-app' },
      object_attributes: { iid: 12, state: 'opened', source_branch: 'feat/gl', last_commit: { id: '99887766' } },
    })
    expect(handleGitLabOrBitbucketWebhook({ provider: 'gitlab', rawBody: glBody, tokenOrSig: 'bad', expectedSecret: 'gl_sec', eventHeader: 'Merge Request Hook', ctx: ownerCtx }).status).toBe(401)
    expect(handleGitLabOrBitbucketWebhook({ provider: 'gitlab', rawBody: glBody, tokenOrSig: 'gl_sec', expectedSecret: 'gl_sec', eventHeader: 'Merge Request Hook', ctx: ownerCtx }).ok).toBe(true)
  })

  it('runs SQL migration safety linter, secret-leak scanner, Guardian malware scanner, SBOM/SLSA, bundle budget & Sovereign EU mode (#317, #336-#338, #344, #351, #384)', () => {
    const unsafeSql = lintMigrationSafety('CREATE INDEX idx_a ON users(email);\nALTER TABLE orders ADD COLUMN total INT NOT NULL;')
    expect(unsafeSql.safe).toBe(false)
    expect(unsafeSql.issues.length).toBe(2)
    expect(lintMigrationSafety('CREATE INDEX CONCURRENTLY idx_a ON users(email);').safe).toBe(true)

    const leak = scanArtifactsForLeakedSecrets([{ path: 'dist/app.js', content: `const k = "${['sk', 'live', '0123456789abcdef123456'].join('_')}"` }])
    expect(leak.clean).toBe(false)
    expect(leak.hits[0]?.rule).toBe('stripe-live-secret')

    const eicar = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'
    expect(scanPayloadWithGuardian(eicar, 'upload.bin').clean).toBe(false)
    expect(scanPayloadWithGuardian('console.log("hello stacks")', 'app.js').clean).toBe(true)

    const sbom = generateCycloneDxSbom({ projectName: 'infrahq', version: '1.1.0', dependencies: { stacks: '^0.75.852' } })
    expect(sbom.bomFormat).toBe('CycloneDX')
    const prov = generateSlsaProvenance({ deploymentId: 'dep-1', repoUrl: 'https://github.com/hqorgs/infrahq', commitSha: 'abc1234', artifactDigestSha256: 'deadbeef' })
    expect(prov.signature.length).toBeGreaterThan(20)

    expect(evaluatePreviewBundleBudget({ currentGzipKb: 160, baselineGzipKb: 120, maxDeltaKb: 25 }).withinBudget).toBe(false)

    setSovereignEuMode(true, ownerCtx)
    expect(enforceSovereignRegion(ownerCtx.teamId, 'us-east-1').allowed).toBe(false)
    expect(enforceSovereignRegion(ownerCtx.teamId, 'fsn1').allowed).toBe(true)
    expect(generateGdprDpaSummary(ownerCtx.teamId).euSovereignEnforced).toBe(true)
  })

  it('powers Edge KV, deterministic feature flags, shadow traffic config, local dev tunnels with replay, and Under-Attack shield (#319, #321, #322, #349)', () => {
    setEdgeKvValue({ projectId: 'proj-1', key: 'maintenance_banner', value: { text: 'Live' } }, ownerCtx)
    expect(getEdgeKvValues('proj-1', ownerCtx.teamId).length).toBe(1)

    setProjectFeatureFlag({
      projectId: 'proj-1',
      key: 'new_checkout',
      enabled: true,
      rolloutPct: 50,
      rules: [{ attribute: 'plan', equals: 'enterprise', serve: true }],
    }, ownerCtx)
    const entEval = evaluateProjectFeatureFlag({ projectId: 'proj-1', teamId: ownerCtx.teamId, key: 'new_checkout', subjectKey: 'u-1', attributes: { plan: 'enterprise' } })
    expect(entEval.active).toBe(true)
    expect(entEval.reason).toBe('rule:plan=enterprise')

    const shadow = generateShadowTrafficRpxConfig({ domain: 'infrahq.org', primaryPort: 3570, shadowPort: 3571, shadowPct: 10 })
    expect(shadow).toContain('sample_pct 10')

    const tun = createLocalDevTunnel({ localPort: 3570, slug: 'chris-dev' }, ownerCtx)
    expect(tun.publicUrl).toBe('https://chris-dev.tunnel.infrahq.app')
    const cap = captureTunnelWebhookRequest(tun.id, { method: 'POST', path: '/api/webhooks/stripe', bodyText: '{"ok":true}' }, ownerCtx.teamId)
    const rep = replayCapturedTunnelRequest(tun.id, cap.id, ownerCtx)
    expect(rep.ok).toBe(true)

    setUnderAttackMode('proj-1', true, ownerCtx)
    expect(getUnderAttackStatus('proj-1', ownerCtx.teamId)).toBe(true)
  })
})
