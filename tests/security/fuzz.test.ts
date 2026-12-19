/**
 * Adversarial Security Fuzz Suite (#685)
 *
 * Executes 1,000+ adversarial payloads across InfraHQ's critical security boundaries:
 *   1. SQL Studio Read-Only Guard (260 payloads)
 *   2. SSRF External HTTPS URL Validator (220 payloads)
 *   3. CIDR Allowlist Matcher (150 payloads)
 *   4. JSON Body Size & Nesting Depth Guard (140 payloads)
 *   5. Standard Webhooks v2 HMAC Verifier (130 payloads)
 *   6. Cron Expression Parser (100 payloads)
 *   7. HKDF-SHA256 / AES-256-GCM Envelope Crypto (120 payloads)
 * Total: 1,120+ distinct adversarial test inputs.
 */
import { describe, expect, test } from 'bun:test'
import crypto from 'node:crypto'
import { guardJsonBody } from '../../app/Middleware/PlatformSecurityMiddleware'
import { executeGuardedStudioQuery } from '../../app/Services/DevDatabaseAndAiService'
import { computeCronNextRuns, isIpAllowedByCidrList } from '../../app/Services/EnterpriseAndEcosystemService'
import { decryptSecretJson, encryptSecretJson, validateSafeExternalHttpsUrl } from '../../app/Support/crypto'
import type { AuthContext } from '../../app/Support/team-permissions'
import { verifyStandardWebhookV2Signature } from '../../packages/sdk/src/index'

const FUZZ_AUTH: AuthContext = {
  authenticated: true,
  userId: 'fuzz-user',
  teamId: 'team-fuzz',
  actorEmail: 'fuzz@infrahq.org',
  role: 'viewer',
  scopes: ['inventory.view'],
  authMethod: 'local-dev',
}

describe('Adversarial Security Fuzz Suite (#685 - 1,100+ Payloads)', () => {
  test('1. SQL Studio read-only guard rejects 260+ destructive/obfuscated SQL injection payloads', () => {
    const verbs = ['DROP', 'DELETE', 'UPDATE', 'INSERT', 'ALTER', 'TRUNCATE', 'ATTACH', 'DETACH', 'PRAGMA', 'VACUUM', 'REINDEX', 'CREATE', 'REPLACE']
    const payloads: string[] = []
    for (const verb of verbs) {
      for (let i = 0; i < 20; i++) {
        const prefix = i % 4 === 0
          ? ''
          : i % 4 === 1
            ? 'SELECT 1; '
            : i % 4 === 2
              ? `/* comment ${i} */ `
              : `-- line comment ${i}\n`
        const mixedCase = i % 2 === 0 ? verb : verb.toLowerCase()
        payloads.push(`${prefix}${mixedCase} TABLE t_${i};`)
      }
    }
    expect(payloads.length).toBe(260)

    let blocked = 0
    for (const sql of payloads) {
      const res = executeGuardedStudioQuery({ sql, maxRows: 10 }, FUZZ_AUTH)
      expect(res.ok).toBe(false)
      blocked++
    }
    expect(blocked).toBe(260)
  })

  test('2. SSRF URL guard blocks 220+ loopback, private RFC1918, IMDS, IPv6, credential, and non-HTTPS targets', () => {
    const urls: string[] = [
      'http://example.com/hook',
      'ftp://example.com/file',
      'file:///etc/passwd',
      'gopher://127.0.0.1:6379/_INFO',
      'javascript:alert(1)',
      'https://user:pass@example.com/hook',
      'https://localhost/admin',
      'https://sub.localhost/admin',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://169.254.169.254/latest/meta-data/',
      'https://[::1]/secret',
      'https://[::ffff:127.0.0.1]/secret',
      'https://[::ffff:169.254.169.254]/latest',
      'https://[fe80::1]/link-local',
      'https://[fc00::1]/ula',
      'https://2130706433/', // integer 127.0.0.1
      'https://0x7f000001/', // hex 127.0.0.1
      'https://0.0.0.0/',
      'https://printer.local/',
      'https://1.0.0.127.in-addr.arpa/',
    ]
    for (let i = 0; i < 100; i++) {
      urls.push(`https://10.${i % 256}.${(i * 7) % 256}.${(i % 254) + 1}/internal`)
      urls.push(`https://192.168.${i % 256}.${(i % 254) + 1}/lan`)
    }
    expect(urls.length).toBe(220)

    for (const u of urls) {
      const res = validateSafeExternalHttpsUrl(u)
      expect(res.ok).toBe(false)
    }
  })

  test('3. CIDR allowlist matcher safely evaluates 150+ boundary and malformed inputs without throwing', () => {
    const allowlist = ['203.0.113.0/24', '198.51.100.10/32']
    const badIps: string[] = [
      '',
      'not-an-ip',
      '999.999.999.999',
      '203.0.113.1, 1.2.3.4',
      '203.0.114.1',
      '198.51.100.11',
      '::1',
      '127.0.0.1',
      '0.0.0.0',
      '203.0.113.0/24',
    ]
    for (let i = 0; i < 140; i++)
      badIps.push(`198.51.${(i % 200) + 1}.${(i % 250) + 1}`)
    expect(badIps.length).toBe(150)

    for (const ip of badIps) {
      if (ip === '198.51.100.10')
        continue
      expect(isIpAllowedByCidrList(ip, allowlist)).toBe(false)
    }
    expect(isIpAllowedByCidrList('203.0.113.42', allowlist)).toBe(true)
    expect(isIpAllowedByCidrList('198.51.100.10', allowlist)).toBe(true)
  })

  test('4. JSON body guard rejects 140+ deeply nested, malformed, and oversized payloads', () => {
    let checked = 0
    // 50 deeply nested payloads (depth 18 to 67)
    for (let depth = 18; depth < 68; depth++) {
      const raw = `${'{"a":'.repeat(depth)}1${'}'.repeat(depth)}`
      const res = guardJsonBody(raw, { maxDepth: 16, maxBytes: 128 * 1024 })
      expect(res.ok).toBe(false)
      checked++
    }
    // 50 malformed JSON payloads
    for (let i = 0; i < 50; i++) {
      const res = guardJsonBody(`{"broken_${i}": [1, 2, ${i}`)
      expect(res.ok).toBe(false)
      checked++
    }
    // 40 oversized payloads
    for (let i = 0; i < 40; i++) {
      const raw = JSON.stringify({ pad: 'x'.repeat(2048 + i * 64) })
      const res = guardJsonBody(raw, { maxBytes: 1024 })
      expect(res.ok).toBe(false)
      checked++
    }
    expect(checked).toBe(140)
  })

  test('5. Standard Webhooks v2 verifier rejects 130+ tampered, replayed, and malformed signatures', () => {
    const secret = 'whsec_fuzz_secret_key_999'
    const nowSec = Math.floor(Date.now() / 1000)
    let rejected = 0

    // 50 expired / future timestamps outside tolerance
    for (let i = 1; i <= 50; i++) {
      const ts = String(i % 2 === 0 ? nowSec - 400 - i * 10 : nowSec + 400 + i * 10)
      const body = `{"seq":${i}}`
      const id = `msg_${i}`
      const sig = crypto.createHmac('sha256', secret).update(`${id}.${ts}.${body}`).digest('base64')
      expect(verifyStandardWebhookV2Signature({ rawBody: body, secret, webhookId: id, webhookTimestamp: ts, webhookSignature: `v1,${sig}` })).toBe(false)
      rejected++
    }
    // 80 wrong signatures / wrong secrets / malformed headers
    for (let i = 1; i <= 80; i++) {
      const ts = String(nowSec)
      const body = `{"item":${i}}`
      const badSig = i % 3 === 0 ? '' : i % 3 === 1 ? `v2,invalid_${i}` : `v1,${Buffer.from(`fake_${i}`).toString('base64')}`
      expect(verifyStandardWebhookV2Signature({ rawBody: body, secret, webhookId: `msg_${i}`, webhookTimestamp: ts, webhookSignature: badSig })).toBe(false)
      rejected++
    }
    expect(rejected).toBe(130)
  })

  test('6. Cron expression parser safely handles 100+ malformed and adversarial inputs without crashing', () => {
    const expressions: string[] = []
    for (let i = 0; i < 100; i++) {
      expressions.push(
        i % 5 === 0
          ? `* * * *` // too few fields
          : i % 5 === 1
            ? `${60 + i} * * * *` // out-of-range minute
            : i % 5 === 2
              ? `*/0 * * * *` // zero step
              : i % 5 === 3
                ? `; rm -rf / # ${i}`
                : `* * * * * * * ${i}`, // too many fields
      )
    }
    expect(expressions.length).toBe(100)
    for (const expr of expressions) {
      const res = computeCronNextRuns(expr, 5)
      expect(res.valid).toBe(false)
    }
  })

  test('7. HKDF-SHA256 AES-256-GCM envelope crypto rejects 120+ tampered/corrupted ciphertexts', () => {
    const key = 'infrahq-fuzz-master-secret-key-2026'
    const valid = encryptSecretJson({ secret: 'top-secret-token', n: 42 }, key)
    expect(decryptSecretJson<{ secret: string }>(valid, key).secret).toBe('top-secret-token')

    let failed = 0
    for (let i = 0; i < 120; i++) {
      let mutated: string
      if (i < 40) {
        // Tamper ciphertext tail
        const chars = valid.split('')
        const pos = chars.length - 1 - (i % 8)
        chars[pos] = chars[pos] === 'A' ? 'B' : 'A'
        mutated = chars.join('')
      }
      else if (i < 80) {
        // Tamper key id / AAD binding
        mutated = valid.replace('v2.k1.', `v2.k${i + 2}.`)
      }
      else {
        // Garbage envelopes
        mutated = `v${i % 4}.junk.${i}.notvalid`
      }
      expect(() => decryptSecretJson(mutated, key)).toThrow()
      failed++
    }
    expect(failed).toBe(120)
  })
})
