import * as crypto from 'node:crypto'
import { lookup as dnsLookup } from 'node:dns/promises'
import { isLocalEnvironment } from './environment'

const ALGO = 'aes-256-gcm'
const HKDF_INFO = Buffer.from('infrahq-envelope-v2', 'utf8')
const HKDF_SALT = Buffer.from('infrahq.org/vault/v2', 'utf8')
const CROCKFORD_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'

function resolveRawSecret(secret?: string): string {
  const candidate = (secret ?? process.env.APP_KEY ?? '').trim()
  if (candidate.length >= 16) {
    return candidate
  }
  // The fallback is in the source, so it protects nothing outside a development machine.
  if (!isLocalEnvironment())
    throw new Error('APP_KEY must be configured (minimum 16 characters) before encrypting, decrypting or signing anything')
  return 'infrahq-dev-ephemeral-key-do-not-use-in-prod'
}

/** A key for signing one kind of thing, so a signature made for another never passes for it. */
export function signingKey(purpose: string): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(resolveRawSecret(), 'utf8'), HKDF_SALT, Buffer.from(`infrahq-sign:${purpose}`, 'utf8'), 32))
}

function deriveLegacyV1Key(raw: string): Buffer {
  return crypto.createHash('sha256').update(raw).digest()
}

function deriveHkdfV2Key(raw: string, kid = 'k1'): Buffer {
  const salt = Buffer.concat([HKDF_SALT, Buffer.from(`:${kid}`, 'utf8')])
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(raw, 'utf8'), salt, HKDF_INFO, 32))
}

export function activeKeyId(): string {
  return (process.env.INFRAHQ_KEY_ID || 'k1').replace(/[^a-z0-9_-]/gi, '') || 'k1'
}

/**
 * Envelope-encrypt sensitive credentials (AWS IAM roles/keys, GCP SA JSON,
 * Hetzner/Cloudflare tokens, env secrets, webhook URLs) using AES-256-GCM
 * with HKDF-SHA256 derived keys and key-version metadata.
 *
 * Format: `v2.<kid>.<iv>.<tag>.<ciphertext>`
 * Legacy `v1.<iv>.<tag>.<ciphertext>` remains decryptable for seamless key rotation.
 */
export function encryptSecretJson(payload: Record<string, unknown>, secret?: string, kid = activeKeyId()): string {
  const raw = resolveRawSecret(secret)
  const key = deriveHkdfV2Key(raw, kid)
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv(ALGO, key, iv)
  cipher.setAAD(Buffer.from(`v2.${kid}`, 'utf8'))
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8')
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()
  return `v2.${kid}.${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`
}

function tryDecryptWithSecret<T>(encoded: string, raw: string): T {
  const parts = encoded.split('.')
  if (parts[0] === 'v2' && parts.length === 5) {
    const kid = parts[1]!
    const key = deriveHkdfV2Key(raw, kid)
    const iv = Buffer.from(parts[2]!, 'base64url')
    const tag = Buffer.from(parts[3]!, 'base64url')
    const ciphertext = Buffer.from(parts[4]!, 'base64url')
    const decipher = crypto.createDecipheriv(ALGO, key, iv)
    decipher.setAAD(Buffer.from(`v2.${kid}`, 'utf8'))
    decipher.setAuthTag(tag)
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    return JSON.parse(decrypted.toString('utf8')) as T
  }

  if (parts[0] === 'v1' && parts.length === 4) {
    const key = deriveLegacyV1Key(raw)
    const iv = Buffer.from(parts[1]!, 'base64url')
    const tag = Buffer.from(parts[2]!, 'base64url')
    const ciphertext = Buffer.from(parts[3]!, 'base64url')
    const decipher = crypto.createDecipheriv(ALGO, key, iv)
    decipher.setAuthTag(tag)
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    return JSON.parse(decrypted.toString('utf8')) as T
  }

  throw new Error('Unsupported encrypted credential envelope')
}

export function decryptSecretJson<T = Record<string, unknown>>(encoded: string, secret?: string): T {
  const primary = resolveRawSecret(secret)
  const candidates = [primary]
  if (!secret && process.env.APP_PREVIOUS_KEYS) {
    for (const prev of process.env.APP_PREVIOUS_KEYS.split(',')) {
      const trimmed = prev.trim()
      if (trimmed.length >= 16)
        candidates.push(trimmed)
    }
  }

  let lastErr: unknown
  for (const keyMaterial of candidates) {
    try {
      return tryDecryptWithSecret<T>(encoded, keyMaterial)
    }
    catch (err) {
      lastErr = err
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Failed to decrypt secret envelope')
}

/**
 * Extract the key ID (`k1`, `k2`, or `v1-legacy`) from an encrypted envelope without decrypting it.
 */
export function envelopeKeyId(encoded: string): string {
  const parts = encoded.split('.')
  if (parts[0] === 'v2' && parts.length === 5)
    return parts[1]!
  if (parts[0] === 'v1' && parts.length === 4)
    return 'v1-legacy'
  return 'unknown'
}

/**
 * Re-encrypt a secret envelope under a new key / key ID during key rotation.
 */
export function rotateSecretEnvelope(encoded: string, oldSecret: string, newSecret: string, newKid = 'k2'): string {
  const plain = decryptSecretJson<Record<string, unknown>>(encoded, oldSecret)
  return encryptSecretJson(plain, newSecret, newKid)
}

export function encryptString(value: string, secret?: string): string {
  return encryptSecretJson({ v: value }, secret)
}

export function decryptString(encoded: string, secret?: string): string {
  return String(decryptSecretJson<{ v?: string }>(encoded, secret).v ?? '')
}

export function maskSecretValue(value: string, visiblePrefix = 6): string {
  const clean = value.trim()
  if (clean.length <= visiblePrefix + 4)
    return '********'
  return `${clean.slice(0, visiblePrefix)}...${clean.slice(-4)}`
}

export function signWebhookPayload(payload: string, secret: string, timestampSec = Math.floor(Date.now() / 1000)): string {
  const mac = crypto.createHmac('sha256', secret).update(`${timestampSec}.${payload}`).digest('hex')
  return `t=${timestampSec},v1=${mac}`
}

export function verifyWebhookSignature(payload: string, signatureHeader: string, secret: string, maxSkewSeconds = 300): boolean {
  const parts = Object.fromEntries(
    signatureHeader.split(',').map((pair) => {
      const idx = pair.indexOf('=')
      return idx === -1 ? [pair.trim(), ''] : [pair.slice(0, idx).trim(), pair.slice(idx + 1).trim()]
    }),
  )
  const ts = Number(parts.t)
  const sig = parts.v1 || ''
  if (!Number.isFinite(ts) || !sig)
    return false
  const nowSec = Math.floor(Date.now() / 1000)
  if (Math.abs(nowSec - ts) > maxSkewSeconds)
    return false
  const expected = crypto.createHmac('sha256', secret).update(`${ts}.${payload}`).digest('hex')
  const a = Buffer.from(sig, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

export function verifyGitHubSignature(payload: string, signature256Header: string, secret: string): boolean {
  if (!secret || !signature256Header.startsWith('sha256='))
    return false
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(payload).digest('hex')}`
  const a = Buffer.from(signature256Header, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

export function verifyStripeSignature(payload: string, stripeSigHeader: string, secret: string, maxSkewSeconds = 300): boolean {
  if (!secret || !stripeSigHeader)
    return false
  return verifyWebhookSignature(payload, stripeSigHeader, secret, maxSkewSeconds)
}

export function hashApiToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}

export function generateOpaqueToken(prefix = 'ihq'): string {
  return `${prefix}_${crypto.randomBytes(24).toString('base64url')}`
}

/**
 * CSPRNG prefixed identifier generator (replaces Math.random() across all services).
 */
export function generateId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`
}

/**
 * CSPRNG 8-character human-readable confirmation code (`XXXX-XXXX`, unambiguous alphabet).
 */
export function generateConfirmCode(): string {
  const bytes = crypto.randomBytes(8)
  let out = ''
  for (let i = 0; i < 8; i++) {
    out += CROCKFORD_ALPHABET[bytes[i]! % CROCKFORD_ALPHABET.length]
    if (i === 3)
      out += '-'
  }
  return out
}

/**
 * CSPRNG 7-char hex commit placeholder when a manual deploy omits commitSha.
 */
export function generateShortSha(): string {
  return crypto.randomBytes(4).toString('hex').slice(0, 7)
}

/**
 * Deterministic SHA-256 hash chain entry for tamper-evident SOC 2 audit logs.
 */
export function computeAuditEntryHash(input: {
  prevHash: string
  id: string
  teamId: string
  actor: string
  role: string
  action: string
  targetType: string
  targetId: string
  metadataJson: string
  createdAt: string
}): string {
  const canonical = [
    input.prevHash || 'GENESIS',
    input.id,
    input.teamId,
    input.actor,
    input.role,
    input.action,
    input.targetType,
    input.targetId,
    input.metadataJson,
    input.createdAt,
  ].join('|')
  return crypto.createHash('sha256').update(canonical).digest('hex')
}

export function isValidIpv4Address(ip: string): boolean {
  const parts = ip.split('.')
  if (parts.length !== 4)
    return false
  return parts.every((seg) => {
    if (!/^\d{1,3}$/.test(seg))
      return false
    if (seg.length > 1 && seg.startsWith('0'))
      return false
    const n = Number(seg)
    return n >= 0 && n <= 255
  })
}

/**
 * Checks whether an IPv4 or IPv6 address belongs to loopback, RFC1918 private,
 * link-local (including AWS/GCP 169.254.169.254 metadata), CGNAT, multicast,
 * unspecified, IPv6 ULA/link-local, or IPv4-mapped IPv6 private space.
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!ip)
    return true

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1 or ::ffff:7f00:1
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice(7)
    if (mapped.includes('.'))
      return isPrivateOrReservedIp(mapped)
    const hexParts = mapped.split(':')
    if (hexParts.length === 2) {
      const hi = Number.parseInt(hexParts[0]!, 16)
      const lo = Number.parseInt(hexParts[1]!, 16)
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`
        return isPrivateOrReservedIp(ipv4)
      }
    }
    return true
  }

  if (ip === '::1' || ip === '::' || ip === '0:0:0:0:0:0:0:1' || ip === '0:0:0:0:0:0:0:0')
    return true
  if (ip.includes(':')) {
    // IPv6 ULA (fc00::/7), link-local (fe80::/10), multicast (ff00::/8)
    const firstHextet = Number.parseInt(ip.split(':')[0] || '0', 16)
    if (!Number.isFinite(firstHextet))
      return true
    if ((firstHextet & 0xFE00) === 0xFC00)
      return true
    if ((firstHextet & 0xFFC0) === 0xFE80)
      return true
    if ((firstHextet & 0xFF00) === 0xFF00)
      return true
    return false
  }

  if (!isValidIpv4Address(ip))
    return true
  const [a, b] = ip.split('.').map(Number) as [number, number, number, number]
  if (a === 0)
    return true // 0.0.0.0/8
  if (a === 10)
    return true // 10.0.0.0/8
  if (a === 127)
    return true // 127.0.0.0/8 loopback
  if (a === 169 && b === 254)
    return true // 169.254.0.0/16 link-local / IMDS
  if (a === 172 && b >= 16 && b <= 31)
    return true // 172.16.0.0/12
  if (a === 192 && b === 168)
    return true // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127)
    return true // 100.64.0.0/10 CGNAT
  if (a >= 224)
    return true // multicast & reserved
  return false
}

/**
 * Synchronous SSRF syntax guard for outbound webhook / healthcheck / deploy-hook URLs.
 * Rejects non-HTTPS schemes, embedded credentials, integer/hex/octal IP tricks,
 * private RFC1918, loopback, link-local metadata, and IPv6 ULA/loopback targets.
 */
export function validateSafeExternalHttpsUrl(rawUrl: string): { ok: true, url: URL } | { ok: false, error: string } {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  }
  catch {
    return { ok: false, error: 'Invalid URL format' }
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'URL must use https://' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URL must not contain embedded credentials' }
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (
    !host
    || host === 'localhost'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || host.endsWith('.internal')
    || host.endsWith('.arpa')
    || /^0x[0-9a-f]+$/i.test(host)
    || /^\d+$/.test(host)
  ) {
    return { ok: false, error: 'Private, loopback, or metadata network hosts are blocked' }
  }

  // Direct IP literal (IPv4 or IPv6)
  if (host.includes(':') || /^\d+(?:\.\d+){1,3}$/.test(host)) {
    if (isPrivateOrReservedIp(host)) {
      return { ok: false, error: 'Private, loopback, or metadata network hosts are blocked' }
    }
  }

  return { ok: true, url: parsed }
}

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string, family: number }>>

const defaultDnsLookup: DnsLookupFn = async (hostname: string) => {
  const res = await dnsLookup(hostname, { all: true })
  return res.map(entry => ({ address: entry.address, family: entry.family }))
}

/**
 * Async DNS-rebinding SSRF guard: validates URL syntax AND resolves every A/AAAA
 * record to guarantee no hostname resolves to loopback, RFC1918, or IMDS metadata IPs.
 */
export async function resolveAndValidateSafeUrl(
  rawUrl: string,
  lookupFn: DnsLookupFn = defaultDnsLookup,
): Promise<{ ok: true, url: URL, resolvedIps: string[] } | { ok: false, error: string }> {
  const syntax = validateSafeExternalHttpsUrl(rawUrl)
  if (!syntax.ok)
    return syntax

  const host = syntax.url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host.includes(':') || isValidIpv4Address(host)) {
    if (isPrivateOrReservedIp(host))
      return { ok: false, error: 'Private, loopback, or metadata network hosts are blocked' }
    return { ok: true, url: syntax.url, resolvedIps: [host] }
  }

  try {
    const records = await lookupFn(host)
    if (!records.length)
      return { ok: false, error: `DNS lookup returned no addresses for ${host}` }
    const ips: string[] = []
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        return { ok: false, error: `DNS rebinding blocked: ${host} resolved to private/reserved IP ${rec.address}` }
      }
      ips.push(rec.address)
    }
    return { ok: true, url: syntax.url, resolvedIps: ips }
  }
  catch (err) {
    return { ok: false, error: err instanceof Error ? `DNS lookup failed for ${host}: ${err.message}` : `DNS lookup failed for ${host}` }
  }
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

/**
 * The request sent to the very address that was checked. Asking for the name
 * again could get a different answer, which is how DNS rebinding reaches a
 * private address. The certificate is still checked against the name.
 */
function pinnedTo(check: { url: URL, resolvedIps?: string[] }, init: RequestInit): { url: string, init: RequestInit } {
  const ip = check.resolvedIps?.find(address => !address.includes(':')) ?? check.resolvedIps?.[0]
  if (!ip || ip === check.url.hostname)
    return { url: check.url.toString(), init }
  const url = new URL(check.url)
  url.hostname = ip.includes(':') ? `[${ip}]` : ip
  const headers = new Headers(init.headers)
  headers.set('host', check.url.host)
  return { url: url.toString(), init: { ...init, headers, tls: { serverName: check.url.hostname } } as RequestInit }
}

/**
 * SSRF-safe outbound HTTPS fetch: validates DNS before every hop, uses
 * `redirect: 'manual'`, and re-validates every 3xx redirect target (max 3 hops).
 */
export async function safeExternalFetch(
  rawUrl: string,
  init: RequestInit = {},
  options: {
    fetchImpl?: FetchLike
    lookupFn?: DnsLookupFn
    skipDnsInCustomFetch?: boolean
    maxRedirects?: number
    timeoutMs?: number
  } = {},
): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? fetch
  const maxRedirects = options.maxRedirects ?? 3
  const timeoutMs = options.timeoutMs ?? 8000
  let currentUrl = rawUrl
  let request = init

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const check = options.skipDnsInCustomFetch
      ? validateSafeExternalHttpsUrl(currentUrl)
      : await resolveAndValidateSafeUrl(currentUrl, options.lookupFn)
    if (!check.ok) {
      throw new Error(check.error)
    }

    const target = fetchImpl !== fetch ? { url: check.url.toString(), init: request } : pinnedTo(check, request)
    const res = await fetchImpl(target.url, {
      ...target.init,
      redirect: 'manual',
      signal: init.signal ?? AbortSignal.timeout(timeoutMs),
    })

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      if (!location)
        return res
      if (hop === maxRedirects) {
        throw new Error(`Too many redirects (max ${maxRedirects})`)
      }
      const next = new URL(location, check.url)
      // Credentials were meant for the first host, not for wherever it points.
      if (next.origin !== check.url.origin) {
        const headers = new Headers(request.headers)
        for (const name of ['authorization', 'cookie', 'x-api-key', 'x-auth-token'])
          headers.delete(name)
        request = { ...request, headers }
      }
      currentUrl = next.toString()
      continue
    }

    return res
  }

  throw new Error('Redirect limit exceeded')
}
