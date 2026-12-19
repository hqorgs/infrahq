import { beforeEach, describe, expect, it } from 'bun:test'
import { checkPlanQuota, formatCurrencyCents } from '../app/Billing/limits'
import { buildSafeRemoteConnectCommand } from '../app/Desktop/Agent'
import { executeGatedResourceAction } from '../app/Services/InfraInventoryService'
import {
  decryptSecretJson,
  encryptSecretJson,
  generateOpaqueToken,
  hashApiToken,
  rotateSecretEnvelope,
  signWebhookPayload,
  validateSafeExternalHttpsUrl,
  verifyGitHubSignature,
  verifyWebhookSignature,
} from '../app/Support/crypto'
import {
  insertApiToken,
  insertStoredAccount,
  listStoredAccounts,
  resetStateStoreForTests,
  revokeApiToken,
} from '../app/Support/state-store'
import { authorizeRequest, type AuthContext } from '../app/Support/team-permissions'

describe('Security, Crypto v2/HKDF, SSRF, RBAC, Tenant Isolation & Desktop Safety', () => {
  beforeEach(() => {
    process.env.INFRAHQ_STATE_DB = ':memory:'
    resetStateStoreForTests()
  })

  it('encrypts with HKDF v2 envelopes, rotates keys cleanly, and enforces production fail-closed APP_KEY', () => {
    const key1 = 'super-secret-app-key-version-one-12345'
    const key2 = 'super-secret-app-key-version-two-67890'
    const enc = encryptSecretJson({ provider: 'hetzner', token: 'hc_live_abc' }, key1, 'k1')
    expect(enc.startsWith('v2.k1.')).toBe(true)
    expect(enc).not.toContain('hc_live_abc')

    const dec = decryptSecretJson<{ token: string }>(enc, key1)
    expect(dec.token).toBe('hc_live_abc')

    const rotated = rotateSecretEnvelope(enc, key1, key2, 'k2')
    expect(rotated.startsWith('v2.k2.')).toBe(true)
    expect(decryptSecretJson<{ token: string }>(rotated, key2).token).toBe('hc_live_abc')
    expect(() => decryptSecretJson(rotated, key1)).toThrow()

    const prevEnv = process.env.NODE_ENV
    const prevAppKey = process.env.APP_KEY
    try {
      process.env.NODE_ENV = 'production'
      delete process.env.APP_KEY
      expect(() => encryptSecretJson({ test: 1 })).toThrow(/APP_KEY must be configured/)
    }
    finally {
      process.env.NODE_ENV = prevEnv
      if (prevAppKey !== undefined)
        process.env.APP_KEY = prevAppKey
    }
  })

  it('verifies HMAC-SHA256 webhook signatures, GitHub signatures, and blocks SSRF URLs', () => {
    const body = JSON.stringify({ event: 'deploy.live' })
    const sig = signWebhookPayload(body, 'whsec_test_123')
    expect(verifyWebhookSignature(body, sig, 'whsec_test_123')).toBe(true)
    expect(verifyWebhookSignature(body, sig, 'whsec_wrong')).toBe(false)
    expect(verifyWebhookSignature(`${body}tampered`, sig, 'whsec_test_123')).toBe(false)

    // GitHub sha256 verification
    const ghSecret = 'gh_hook_secret'
    const cryptoNode = require('node:crypto') as typeof import('node:crypto')
    const ghSig = `sha256=${cryptoNode.createHmac('sha256', ghSecret).update(body).digest('hex')}`
    expect(verifyGitHubSignature(body, ghSig, ghSecret)).toBe(true)
    expect(verifyGitHubSignature(body, 'sha256=deadbeef', ghSecret)).toBe(false)

    // SSRF guard
    expect(validateSafeExternalHttpsUrl('https://hooks.slack.com/services/T1/B2/C3').ok).toBe(true)
    expect(validateSafeExternalHttpsUrl('http://hooks.slack.com/insecure').ok).toBe(false)
    expect(validateSafeExternalHttpsUrl('https://169.254.169.254/latest/meta-data').ok).toBe(false)
    expect(validateSafeExternalHttpsUrl('https://127.0.0.1:8080/internal').ok).toBe(false)
    expect(validateSafeExternalHttpsUrl('https://10.0.0.5/admin').ok).toBe(false)
    expect(validateSafeExternalHttpsUrl('https://192.168.1.1/router').ok).toBe(false)
    expect(validateSafeExternalHttpsUrl('https://localhost/api').ok).toBe(false)
  })

  it('enforces RBAC roles, scoped API tokens, token revocation, and strict team_id isolation', () => {
    const viewerReq = { headers: new Headers({ 'x-infrahq-role': 'viewer', 'x-infrahq-team': 'team-a' }) }
    expect(authorizeRequest(viewerReq, 'inventory.view').ok).toBe(true)
    expect(authorizeRequest(viewerReq, 'deployments.create').ok).toBe(false)
    expect(authorizeRequest(viewerReq, 'secrets.manage').ok).toBe(false)

    const opReq = { headers: new Headers({ 'x-infrahq-role': 'operator', 'x-infrahq-team': 'team-a' }) }
    expect(authorizeRequest(opReq, 'deployments.create').ok).toBe(true)
    expect(authorizeRequest(opReq, 'deployments.rollback').ok).toBe(true)
    expect(authorizeRequest(opReq, 'secrets.manage').ok).toBe(false)

    // Scoped API token authentication + revocation
    const rawToken = generateOpaqueToken('ihq_pat')
    insertApiToken({
      id: 'tok-scoped-1',
      teamId: 'team-beta',
      label: 'MCP Read-Only',
      tokenHash: hashApiToken(rawToken),
      role: 'operator',
      scopes: ['inventory.view', 'deployments.view'],
      createdAt: new Date().toISOString(),
    })
    const tokReq = { headers: new Headers({ authorization: `Bearer ${rawToken}` }) }
    const allowed = authorizeRequest(tokReq, 'deployments.view')
    expect(allowed.ok).toBe(true)
    if (allowed.ok)
      expect(allowed.ctx.teamId).toBe('team-beta')
    // Lacks deployments.create scope despite operator role
    expect(authorizeRequest(tokReq, 'deployments.create').ok).toBe(false)

    // Revoking token immediately blocks auth
    expect(revokeApiToken('tok-scoped-1', 'team-beta')).toBe(true)
    expect(authorizeRequest(tokReq, 'inventory.view').ok).toBe(false)

    // Strict tenant isolation between team-a and team-b
    insertStoredAccount({
      id: 'acc-team-a-only',
      teamId: 'team-a',
      provider: 'hetzner',
      label: 'team-a-eu',
      region: 'fsn1',
      allowWriteActions: false,
      encryptedCreds: encryptSecretJson({ token: 'secret-a' }),
      status: 'connected',
      createdAt: new Date().toISOString(),
    })
    expect(listStoredAccounts('team-a').some(a => a.id === 'acc-team-a-only')).toBe(true)
    expect(listStoredAccounts('team-b').some(a => a.id === 'acc-team-a-only')).toBe(false)
  })

  it('blocks write actions on read-only cloud accounts and prevents SSH flag injection', async () => {
    const ctx: AuthContext = {
      authenticated: true,
      userId: 'u1',
      actorEmail: 'ops@infrahq.org',
      teamId: 'team-default',
      role: 'operator',
      authMethod: 'session',
      scopes: ['*'],
    }
    // acc-gcp-1 is seeded read-only (allowWriteActions: false)
    const gcpReboot = await executeGatedResourceAction('gcp:stacks-ai:gce:us-central1:ml-embed-worker-1', 'reboot', ctx)
    expect(gcpReboot.ok).toBe(false)
    if (!gcpReboot.ok)
      expect(gcpReboot.status).toBe(403)

    // Healthcheck is allowed even on read-only account
    const gcpHealth = await executeGatedResourceAction('gcp:stacks-ai:gce:us-central1:ml-embed-worker-1', 'healthcheck', ctx)
    expect(gcpHealth.ok).toBe(true)

    // Desktop SSH command builder rejects injection attempts
    expect(buildSafeRemoteConnectCommand({ provider: 'aws', target: 'i-08a4f91e', region: 'us-east-1' }).ok).toBe(true)
    expect(buildSafeRemoteConnectCommand({ provider: 'aws', target: 'i-08a4f91e; rm -rf /', region: 'us-east-1' }).ok).toBe(false)
    expect(buildSafeRemoteConnectCommand({ provider: 'hetzner', target: '49.13.84.210', user: 'root' }).ok).toBe(true)
    expect(buildSafeRemoteConnectCommand({ provider: 'ssh', target: '-o ProxyCommand=evil 1.2.3.4' }).ok).toBe(false)

    // Billing multi-currency & quota enforcement
    expect(formatCurrencyCents(10000, 'USD')).toBe('$100')
    expect(formatCurrencyCents(10000, 'EUR')).toBe('€92')
    expect(formatCurrencyCents(10000, 'GBP')).toBe('£79')
    expect(checkPlanQuota('starter', 'cloudAccounts', 5).allowed).toBe(true)
    expect(checkPlanQuota('starter', 'cloudAccounts', 6).allowed).toBe(false)
  })
})
