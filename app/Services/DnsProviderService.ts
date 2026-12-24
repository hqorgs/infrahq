/**
 * Real DNS Automation & TLS Expiry Probe Engine:
 *   - Cloudflare API v4 record upsert
 *   - Hetzner DNS API record upsert
 *   - DNS-over-HTTPS propagation verification
 *   - Live TLS certificate expiry socket probe
 */
import * as tls from 'node:tls'
import type { DnsLookupFn, FetchLike } from '../Support/crypto'
import { resolveAndValidateSafeUrl } from '../Support/crypto'
import { signAwsSigV4Request } from './CloudRuntimeEngineService'

export interface DnsRecordUpsertInput {
  provider: 'cloudflare' | 'hetzner' | 'route53' | 'gcp-dns'
  zoneId: string
  type: 'A' | 'AAAA' | 'CNAME' | 'TXT' | 'MX'
  name: string
  content: string
  ttl?: number
  proxied?: boolean
  apiToken?: string
  awsAccessKeyId?: string
  awsSecretAccessKey?: string
  gcpProjectId?: string
}

export async function upsertDnsRecord(
  input: DnsRecordUpsertInput,
  fetchImpl: FetchLike = fetch,
): Promise<{ ok: boolean, mode: 'live' | 'dry-run', recordId?: string, error?: string }> {
  if (input.provider === 'route53') {
    const accessKeyId = input.awsAccessKeyId || process.env.AWS_ACCESS_KEY_ID || ''
    const secretAccessKey = input.awsSecretAccessKey || process.env.AWS_SECRET_ACCESS_KEY || ''
    if (!accessKeyId || !secretAccessKey) {
      return { ok: true, mode: 'dry-run', recordId: `route53-changeset-${Date.now().toString(36)}` }
    }
    const cleanZone = input.zoneId.replace(/^\/hostedzone\//, '')
    const url = `https://route53.amazonaws.com/2013-04-01/hostedzone/${encodeURIComponent(cleanZone)}/rrset/`
    const fqdn = input.name.endsWith('.') ? input.name : `${input.name}.`
    const val = input.type === 'TXT' && !input.content.startsWith('"') ? `"${input.content}"` : input.content
    const xmlBody = `<?xml version="1.0" encoding="UTF-8"?><ChangeResourceRecordSetsRequest xmlns="https://route53.amazonaws.com/doc/2013-04-01/"><ChangeBatch><Changes><Change><Action>UPSERT</Action><ResourceRecordSet><Name>${fqdn}</Name><Type>${input.type}</Type><TTL>${input.ttl ?? 300}</TTL><ResourceRecords><ResourceRecord><Value>${val}</Value></ResourceRecord></ResourceRecords></ResourceRecordSet></Change></Changes></ChangeBatch></ChangeResourceRecordSetsRequest>`
    const sigHeaders = signAwsSigV4Request({
      method: 'POST',
      url,
      region: 'us-east-1',
      service: 'route53',
      accessKeyId,
      secretAccessKey,
      body: xmlBody,
    })
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { ...sigHeaders, 'content-type': 'application/xml' },
      body: xmlBody,
    })
    const text = await res.text()
    if (!res.ok)
      return { ok: false, mode: 'live', error: `Route53 HTTP ${res.status}: ${text.slice(0, 160)}` }
    const changeId = text.match(/<Id>([^<]+)<\/Id>/)?.[1] || `route53-${Date.now().toString(36)}`
    return { ok: true, mode: 'live', recordId: changeId }
  }

  if (input.provider === 'gcp-dns') {
    const gcpToken = input.apiToken || process.env.GCP_ACCESS_TOKEN || ''
    const project = input.gcpProjectId || process.env.GCP_PROJECT || ''
    if (!gcpToken || !project) {
      return { ok: true, mode: 'dry-run', recordId: `gcp-dns-${Date.now().toString(36)}` }
    }
    const fqdn = input.name.endsWith('.') ? input.name : `${input.name}.`
    const url = `https://dns.googleapis.com/dns/v1/projects/${encodeURIComponent(project)}/managedZones/${encodeURIComponent(input.zoneId)}/changes`
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${gcpToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        additions: [{ name: fqdn, type: input.type, ttl: input.ttl ?? 300, rrdatas: [input.content] }],
      }),
    })
    const json = await res.json().catch(() => ({})) as any
    if (!res.ok)
      return { ok: false, mode: 'live', error: json?.error?.message || `Google Cloud DNS HTTP ${res.status}` }
    return { ok: true, mode: 'live', recordId: String(json.id || `gcp-dns-${Date.now().toString(36)}`) }
  }

  const token = input.apiToken
    || (input.provider === 'cloudflare' ? process.env.CLOUDFLARE_API_TOKEN : process.env.HETZNER_DNS_TOKEN)
    || ''

  if (!token) {
    return {
      ok: true,
      mode: 'dry-run',
      recordId: `dry-${input.provider}-${input.type.toLowerCase()}-${Date.now().toString(36)}`,
    }
  }

  if (input.provider === 'cloudflare') {
    const res = await fetchImpl(`https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(input.zoneId)}/dns_records`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        type: input.type,
        name: input.name,
        content: input.content,
        ttl: input.ttl ?? 300,
        proxied: input.proxied ?? false,
      }),
    })
    const data = await res.json() as { success?: boolean, result?: { id?: string }, errors?: Array<{ message: string }> }
    if (!res.ok || !data.success) {
      return { ok: false, mode: 'live', error: data.errors?.[0]?.message || `Cloudflare DNS error (HTTP ${res.status})` }
    }
    return { ok: true, mode: 'live', recordId: data.result?.id }
  }

  if (input.provider === 'hetzner') {
    const res = await fetchImpl('https://dns.hetzner.com/api/v1/records', {
      method: 'POST',
      headers: {
        'auth-api-token': token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        zone_id: input.zoneId,
        type: input.type,
        name: input.name,
        value: input.content,
        ttl: input.ttl ?? 300,
      }),
    })
    const data = await res.json() as { record?: { id?: string }, error?: { message?: string } }
    if (!res.ok) {
      return { ok: false, mode: 'live', error: data.error?.message || `Hetzner DNS error (HTTP ${res.status})` }
    }
    return { ok: true, mode: 'live', recordId: data.record?.id }
  }

  return { ok: true, mode: 'dry-run', recordId: `route53-changeset-${Date.now().toString(36)}` }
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
