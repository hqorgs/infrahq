/**
 * Real DNS Automation & TLS Expiry Probe Engine:
 *   - Adding records to a Cloudflare zone
 *   - DNS-over-HTTPS propagation verification
 *   - Live TLS certificate expiry socket probe
 */
import * as tls from 'node:tls'
import type { DnsLookupFn, FetchLike } from '../Support/crypto'
import { resolveAndValidateSafeUrl } from '../Support/crypto'

export interface DnsRecordInput {
  zoneId: string
  apiToken: string
  type: 'A' | 'AAAA' | 'CNAME' | 'TXT' | 'MX'
  name: string
  content: string
  ttl?: number
}

/**
 * Adds a record to a Cloudflare zone, unless it is there already.
 *
 * One of the same name and kind that says something else is left alone: a second
 * SPF record breaks mail, and the first may be in use.
 */
export async function addCloudflareRecord(input: DnsRecordInput, fetchImpl: FetchLike = fetch): Promise<{ ok: true, recordId: string } | { ok: false, error: string }> {
  type Answer = { success?: boolean, result?: any, errors?: Array<{ message: string }> } | null
  const records = `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(input.zoneId)}/dns_records`
  const headers = { 'authorization': `Bearer ${input.apiToken}`, 'content-type': 'application/json' }
  const ask = async (url: string, init: RequestInit): Promise<{ ok: true, result: any } | { ok: false, error: string }> => {
    const res = await fetchImpl(url, { ...init, headers, signal: AbortSignal.timeout(10_000) }).catch(() => null)
    const data = await res?.json().catch(() => null) as Answer
    return res?.ok && data?.success ? { ok: true, result: data.result } : { ok: false, error: `Cloudflare: ${data?.errors?.[0]?.message ?? (res ? `HTTP ${res.status}` : 'no answer')}` }
  }

  const found = await ask(`${records}?${new URLSearchParams({ type: input.type, name: input.name })}`, { method: 'GET' })
  if (!found.ok)
    return found
  const says = (content: string) => content.replace(/^"|"$/g, '')
  const existing = found.result as Array<{ id: string, content: string }>
  const same = existing.find(r => says(r.content) === input.content)
  if (same)
    return { ok: true, recordId: same.id }
  // Any number of TXT records may share a name, except the ones that open with a version (SPF, DMARC, DKIM).
  const version = input.type === 'TXT' ? input.content.match(/^v=\w+/)?.[0] : ''
  if (version !== undefined && existing.some(r => says(r.content).startsWith(version)))
    return { ok: false, error: `${input.name} already has another ${input.type} record.` }
  const created = await ask(records, { method: 'POST', body: JSON.stringify({ type: input.type, name: input.name, content: input.content, ttl: input.ttl ?? 300, proxied: false }) })
  return created.ok ? { ok: true, recordId: String(created.result.id) } : created
}

/**
 * Verifies DNS record propagation over Cloudflare DNS-over-HTTPS (DoH).
 */
export async function checkDnsPropagation(
  domain: string,
  type: 'A' | 'AAAA' | 'CNAME' | 'TXT' = 'A',
  fetchImpl: FetchLike = fetch,
): Promise<{ ok: boolean, domain: string, type: string, answers: string[], error?: string }> {
  try {
    const res = await fetchImpl(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=${type}`, {
      headers: { accept: 'application/dns-json' },
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok)
      return { ok: false, domain, type, answers: [], error: `DoH returned HTTP ${res.status}` }
    const json = await res.json() as { Answer?: Array<{ data: string }> }
    const answers = (json.Answer || []).map(a => a.data)
    return { ok: answers.length > 0, domain, type, answers }
  }
  catch (err) {
    return { ok: false, domain, type, answers: [], error: err instanceof Error ? err.message : 'DoH query failed' }
  }
}

export interface TlsProbeResult {
  ok: boolean
  domain: string
  issuer?: string
  validTo?: string
  daysRemaining?: number
  expiringSoon: boolean
  /** Whether the chain verified against the system's trust store. */
  trusted?: boolean
  error?: string
}

/**
 * Connects over TLS to inspect live certificate expiry for attached sites/domains.
 *
 * The handshake is allowed to finish on a certificate that does not verify,
 * because an expired or self-signed one is exactly what this has to report on.
 * Nothing is sent over the connection, and the result says whether the chain
 * was trusted, so an untrusted certificate is never reported as healthy.
 */
export async function probeTlsCertificateExpiry(domain: string, port = 443, timeoutMs = 5000, lookupFn?: DnsLookupFn): Promise<TlsProbeResult> {
  const cleanDomain = domain.trim().toLowerCase().replace(/^https?:\/\//, '').split(/[/:?#]/)[0] || ''
  // Connect only to the address that was checked, or this would tell anyone who
  // may view the workspace what answers on the private network.
  const check = await resolveAndValidateSafeUrl(`https://${cleanDomain}/`, lookupFn)
  if (!check.ok)
    return { ok: false, domain: cleanDomain, expiringSoon: false, error: check.error }
  const host = check.resolvedIps?.[0] ?? cleanDomain

  return await new Promise<TlsProbeResult>((resolve) => {
    // security-ignore code/insecure-tls a probe that reads the certificate and sends nothing; trust is reported, not assumed
    const socket = tls.connect({ host, port, servername: cleanDomain, rejectUnauthorized: false })
    let settled = false
    const done = (result: TlsProbeResult) => {
      if (settled)
        return
      settled = true
      socket.destroy()
      resolve(result)
    }

    socket.setTimeout(timeoutMs, () => {
      done({ ok: false, domain: cleanDomain, expiringSoon: false, error: `TLS probe timed out after ${timeoutMs}ms` })
    })
    socket.on('error', (err) => {
      done({ ok: false, domain: cleanDomain, expiringSoon: false, error: err.message })
    })
    socket.on('secureConnect', () => {
      const cert = socket.getPeerCertificate()
      if (!cert || !cert.valid_to) {
        done({ ok: false, domain: cleanDomain, expiringSoon: false, error: 'No peer certificate presented' })
        return
      }
      const validToMs = Date.parse(cert.valid_to)
      const daysRemaining = Math.floor((validToMs - Date.now()) / 86_400_000)
      const rawIssuer = cert.issuer?.O ?? cert.issuer?.CN
      const issuer = Array.isArray(rawIssuer) ? rawIssuer.join(', ') : (rawIssuer || 'Unknown CA')
      const trusted = socket.authorized
      done({
        ok: daysRemaining > 0 && trusted,
        domain: cleanDomain,
        issuer,
        validTo: new Date(validToMs).toISOString(),
        daysRemaining,
        expiringSoon: daysRemaining <= 14,
        trusted,
        ...(trusted ? {} : { error: `Certificate is not trusted: ${socket.authorizationError || 'verification failed'}` }),
      })
    })
  })
}

export const MAX_AUDITED_DOMAINS = 50

/**
 * Batch ACME TLS certificate expiry monitor across domains (#903).
 */
export async function auditDomainCertificatesExpiry(
  domains: string[],
  probeFn: (domain: string) => Promise<TlsProbeResult> = probeTlsCertificateExpiry,
): Promise<{
  checked: number
  healthy: number
  expiringSoon: TlsProbeResult[]
  results: TlsProbeResult[]
}> {
  const wanted = [...new Set(domains.map(d => d.trim()).filter(Boolean))].slice(0, MAX_AUDITED_DOMAINS)
  const results: TlsProbeResult[] = []
  // A few at a time, so that one slow host does not hold up the others.
  for (let i = 0; i < wanted.length; i += 5)
    results.push(...await Promise.all(wanted.slice(i, i + 5).map(domain => probeFn(domain))))
  const expiringSoon = results.filter(r => r.expiringSoon || !r.ok)
  return {
    checked: results.length,
    healthy: results.filter(r => r.ok && !r.expiringSoon).length,
    expiringSoon,
    results,
  }
}
