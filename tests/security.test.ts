import { Database } from 'bun:sqlite'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildSafeRemoteConnectCommand,
  buildTerminalLaunchPlan,
  getDesktopAgentToken,
  guardDesktopRequest,
} from '../app/Desktop/Agent'
import { captureFormSubmission, createProject, setProjectSecret } from '../app/Services/DeploymentEngineService'
import { validateCloudAccountCredentials } from '../app/Services/ForgeServerService'
import {
  decryptString,
  encryptSecretJson,
  generateConfirmCode,
  isPrivateOrReservedIp,
  isValidIpv4Address,
  resolveAndValidateSafeUrl,
  safeExternalFetch,
  validateSafeExternalHttpsUrl,
} from '../app/Support/crypto'
import {
  insertStoredAccount,
  listFormSubmissions,
  recordAuditLog,
  resetStateStoreForTests,
  rotateAllEncryptedEnvelopes,
  verifyAuditLogChain,
} from '../app/Support/state-store'
import { type AuthContext, canIssueTokenWith, isStrictAuthMode } from '../app/Support/team-permissions'

let tmpDir = ''
let dbPath = ''

const ownerCtx: AuthContext = {
  authenticated: true,
  userId: 'u-owner',
  actorEmail: 'owner@infrahq.org',
  teamId: 'team-sec',
  role: 'owner',
  authMethod: 'session',
  scopes: ['*'],
}

const adminCtx: AuthContext = {
  authenticated: true,
  userId: 'u-admin',
  actorEmail: 'admin@infrahq.org',
  teamId: 'team-sec',
  role: 'admin',
  authMethod: 'session',
  scopes: ['*'],
}

beforeAll(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'infrahq-sec-'))
  dbPath = join(tmpDir, 'sec.sqlite')
  process.env.INFRAHQ_STATE_DB = dbPath
  process.env.APP_KEY = 'super-secret-round2-key-0123456789'
  resetStateStoreForTests()
})

afterAll(() => {
  resetStateStoreForTests()
  rmSync(tmpDir, { recursive: true, force: true })
})

describe('Round 2 P0 Security & Auth Hardening', () => {
  it('fails closed when APP_ENV and NODE_ENV are both unset (#186)', () => {
    const prevApp = process.env.APP_ENV
    const prevNode = process.env.NODE_ENV
    const prevReq = process.env.INFRAHQ_REQUIRE_AUTH
    try {
      delete process.env.APP_ENV
      delete process.env.NODE_ENV
      delete process.env.INFRAHQ_REQUIRE_AUTH
      expect(isStrictAuthMode()).toBe(true)

      process.env.APP_ENV = 'test'
      expect(isStrictAuthMode()).toBe(false)

      process.env.INFRAHQ_REQUIRE_AUTH = '1'
      expect(isStrictAuthMode()).toBe(true)
    }
    finally {
      if (prevApp !== undefined) process.env.APP_ENV = prevApp
      else delete process.env.APP_ENV
      if (prevNode !== undefined) process.env.NODE_ENV = prevNode
      else delete process.env.NODE_ENV
      if (prevReq !== undefined) process.env.INFRAHQ_REQUIRE_AUTH = prevReq
      else delete process.env.INFRAHQ_REQUIRE_AUTH
    }
  })

  it('blocks privilege escalation when minting API tokens (#187)', () => {
    const escalated = canIssueTokenWith(adminCtx, 'owner', ['*'])
    expect(escalated.ok).toBe(false)

    const validDownscope = canIssueTokenWith(adminCtx, 'operator', ['deployments.create'])
    expect(validDownscope.ok).toBe(true)

    const scopedCaller: AuthContext = { ...adminCtx, scopes: ['inventory.view'] }
    const wildcardAttempt = canIssueTokenWith(scopedCaller, 'viewer', ['*'])
    expect(wildcardAttempt.ok).toBe(false)

    const widerScopeAttempt = canIssueTokenWith(scopedCaller, 'viewer', ['deployments.view'])
    expect(widerScopeAttempt.ok).toBe(false)
  })

  it('blocks DNS-rebinding, IPv6-mapped IPv4, integer IPs, and redirect-based SSRF (#191)', async () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true)
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true)
    expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true)
    expect(isPrivateOrReservedIp('::ffff:7f00:1')).toBe(true)
    expect(isPrivateOrReservedIp('fc00::1')).toBe(true)
    expect(isPrivateOrReservedIp('100.64.10.2')).toBe(true)
    expect(isPrivateOrReservedIp('1.1.1.1')).toBe(false)

    expect(validateSafeExternalHttpsUrl('https://0x7f000001/hook').ok).toBe(false)
    expect(validateSafeExternalHttpsUrl('https://2130706433/hook').ok).toBe(false)
    expect(validateSafeExternalHttpsUrl('https://[::ffff:169.254.169.254]/latest').ok).toBe(false)

    // Simulate a public hostname resolving to AWS IMDS 169.254.169.254
    const rebind = await resolveAndValidateSafeUrl('https://rebind.attacker.example/hook', async () => [
      { address: '169.254.169.254', family: 4 },
    ])
    expect(rebind.ok).toBe(false)

    // Simulate an HTTPS endpoint returning a 302 redirect to loopback metadata
    const redirectFetch = async () => new Response(null, {
      status: 302,
      headers: { location: 'https://169.254.169.254/latest/meta-data/' },
    })
    let threw = false
    try {
      await safeExternalFetch('https://hooks.example.com/start', { method: 'POST' }, {
        fetchImpl: redirectFetch,
        lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
      })
    }
    catch (err: any) {
      threw = true
      expect(String(err.message)).toContain('blocked')
    }
    expect(threw).toBe(true)
  })

  it('guards desktop agent routes against cross-origin CSRF and supports all 5 terminals (#190, #199, #254)', () => {
    const token = getDesktopAgentToken()
    expect(guardDesktopRequest({ headers: { host: '127.0.0.1:47907', origin: 'https://evil.example', 'x-infrahq-desktop-token': token } }).ok).toBe(false)
    expect(guardDesktopRequest({ headers: { host: '127.0.0.1:47907', origin: 'http://localhost.evil.example', 'x-infrahq-desktop-token': token } }).ok).toBe(false)
    expect(guardDesktopRequest({ headers: { host: '127.0.0.1.evil.example:47907', origin: 'http://127.0.0.1:47907', 'x-infrahq-desktop-token': token } }).ok).toBe(false)
    expect(guardDesktopRequest({ headers: { host: '127.0.0.1:47907', origin: 'http://127.0.0.1:47907' } }).ok).toBe(false)
    expect(guardDesktopRequest({ headers: { host: '127.0.0.1:47907', origin: 'craft://infrahq', 'x-infrahq-desktop-token': token } }).ok).toBe(true)

    expect(isValidIpv4Address('999.999.999.999')).toBe(false)
    expect(isValidIpv4Address('49.13.84.210')).toBe(true)
    expect(buildSafeRemoteConnectCommand({ provider: 'ssh', target: '999.1.1.1' }).ok).toBe(false)

    const awsCmd = buildSafeRemoteConnectCommand({ provider: 'aws', target: 'i-08a4f91e99aabbcc', region: 'us-east-1', awsProfile: 'prod-ro' })
    expect(awsCmd.ok).toBe(true)
    if (awsCmd.ok) {
      expect(awsCmd.env.AWS_PROFILE).toBe('prod-ro')
      expect(buildTerminalLaunchPlan('ghostty', awsCmd, '/tmp/a.command').args).toContain('Ghostty')
      expect(buildTerminalLaunchPlan('rex', awsCmd, '/tmp/a.command').executable).toBe('rex')
      expect(buildTerminalLaunchPlan('warp', awsCmd, '/tmp/a.command').args).toContain('Warp')
      expect(buildTerminalLaunchPlan('iterm', awsCmd, '/tmp/a.command').args).toContain('iTerm')
      expect(buildTerminalLaunchPlan('terminal', awsCmd, '/tmp/a.command').args).toContain('Terminal')
    }
  })

  it('generates CSPRNG confirm codes and rejects placeholder cloud credentials (#192, #195)', () => {
    const c1 = generateConfirmCode()
    const c2 = generateConfirmCode()
    expect(c1).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/)
    expect(c1).not.toBe(c2)

    expect(validateCloudAccountCredentials('aws', '').ok).toBe(false)
    expect(validateCloudAccountCredentials('aws', 'read-only-placeholder').ok).toBe(false)
    // InfraHQ cannot assume a role, so an ARN on its own would never work.
    expect(validateCloudAccountCredentials('aws', 'arn:aws:iam::123456789012:role/InfraHQReadOnly').ok).toBe(false)
    expect(validateCloudAccountCredentials('gcp', '{"client_email":"a@b.iam.gserviceaccount.com","private_key":"-----BEGIN"}').ok).toBe(true)
    expect(validateCloudAccountCredentials('hetzner', 'short').ok).toBe(false)
    expect(validateCloudAccountCredentials('hetzner', 'hcloud_live_token_0123456789abcdef').ok).toBe(true)
  })

  it('scopes public form submissions to owning project team and enforces 64KB cap (#189)', () => {
    const tenantCtx: AuthContext = { ...ownerCtx, teamId: 'team-isolated-beta' }
    const { project } = createProject({ name: 'Beta Site', repoUrl: 'https://github.com/org/beta' }, tenantCtx)

    const missing = captureFormSubmission('proj-does-not-exist', 'contact', { email: 'a@b.com' })
    expect(missing.accepted).toBe(false)
    expect(missing.status).toBe(404)

    const oversized = captureFormSubmission(project.id, 'contact', { blob: 'x'.repeat(70_000) })
    expect(oversized.accepted).toBe(false)
    expect(oversized.status).toBe(413)

    const ok = captureFormSubmission(project.id, 'contact', { email: 'lead@acme.com' })
    expect(ok.accepted).toBe(true)
    expect(ok.submission?.teamId).toBe('team-isolated-beta')
    expect(listFormSubmissions(project.id, 'team-isolated-beta').length).toBe(1)
    expect(listFormSubmissions(project.id, 'team-default').length).toBe(0)
  })

  it('maintains tamper-evident SHA-256 audit log hash chain and detects mutation (#202)', () => {
    recordAuditLog({ teamId: 'team-chain', actor: 'a@x.com', role: 'owner', action: 'event.one', targetType: 'test', targetId: '1', metadata: { n: 1 } })
    const second = recordAuditLog({ teamId: 'team-chain', actor: 'a@x.com', role: 'owner', action: 'event.two', targetType: 'test', targetId: '2', metadata: { n: 2 } })
    expect(verifyAuditLogChain('team-chain').valid).toBe(true)

    // Tamper directly with row in SQLite
    const rawDb = new Database(dbPath)
    rawDb.prepare('UPDATE audit_logs SET action = ? WHERE id = ?').run('event.tampered', second.id)
    rawDb.close()

    const check = verifyAuditLogChain('team-chain')
    expect(check.valid).toBe(false)
    expect(check.brokenAtId).toBe(second.id)
  })

  it('rotates encrypted envelopes across accounts and secrets cleanly (#248)', () => {
    const oldKey = process.env.APP_KEY!
    const newKey = 'rotated-production-app-key-9876543210'
    insertStoredAccount({
      id: 'acc-rot-1',
      teamId: 'team-rot',
      provider: 'hetzner',
      label: 'rot-hetz',
      region: 'fsn1',
      allowWriteActions: false,
      encryptedCreds: encryptSecretJson({ token: 'hcloud_secret_123456789' }, oldKey, 'k1'),
      status: 'connected',
      createdAt: new Date().toISOString(),
    })
    setProjectSecret('proj-rot', 'production', 'STRIPE_KEY', 'sk_live_secret_value', { ...ownerCtx, teamId: 'team-rot' })

    const res = rotateAllEncryptedEnvelopes(oldKey, newKey, 'k2')
    expect(res.ok).toBe(true)
    expect(res.rotated.cloud_accounts).toBeGreaterThanOrEqual(1)
    expect(res.rotated.env_secrets).toBeGreaterThanOrEqual(1)

    const rawDb = new Database(dbPath)
    const row = rawDb.query('SELECT value_encrypted FROM env_secrets WHERE project_id = ?').get('proj-rot') as { value_encrypted: string }
    rawDb.close()
    expect(row.value_encrypted.startsWith('v2.k2.')).toBe(true)
    expect(decryptString(row.value_encrypted, newKey)).toBe('sk_live_secret_value')
  })
})
