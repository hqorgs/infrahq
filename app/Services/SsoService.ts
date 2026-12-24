/**
 * Signs people in through a workspace's own identity provider, with OpenID
 * Connect: the code flow, PKCE, and an ID token checked against the keys the
 * provider publishes.
 *
 * What the provider says counts for its workspace only, and only for addresses
 * of the domain that workspace has shown to be its own.
 */
import type { FetchLike } from '../Support/crypto'
import type { Claims } from '../Support/jwt'
import type { SsoRole, SsoSettings } from '../Support/sso-settings'
import type { AuthContext } from '../Support/team-permissions'
import type { SsoFailure } from '../../resources/functions/sso-failures'
import { createHash, randomBytes } from 'node:crypto'
import { resolveTxt } from 'node:dns/promises'
import { INFRA_PLANS } from '../Billing/limits'
import { decryptString, encryptString, safeExternalFetch, validateSafeExternalHttpsUrl } from '../Support/crypto'
import { isLocalEnvironment } from '../Support/environment'
import { checkToken, KeyCache, readToken } from '../Support/jwt'
import { emailDomain, getSsoSettings, isSsoReady, purgeSsoSessions, removeSsoSettings, saveSsoSettings, ssoForDomain } from '../Support/sso-settings'
import { getTeamSubscription, recordAuditLog } from '../Support/state-store'
import { signInWithSso } from './AuthSessionService'
import { normalizePlanSlug } from './BillingService'
import { PersistentCompatStore } from './Compat/CompatStore'

const FLOW_MINUTES = 10
const COOKIE = 'ihq_sso'
const DOMAIN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const RANK: Record<SsoRole, number> = { viewer: 1, operator: 2, admin: 3 }

interface Flow {
  teamId: string
  nonce: string
  verifier: string
  /** Of the cookie given to the browser that started, so nobody can finish it in another one. */
  browser: string
  next: string
  expiresAt: number
}

interface Provider { issuer: string, authorize: string, token: string, keys: string, postsSecret: boolean }

type Refused = { ok: false, status: number, error: string }

const flows = new PersistentCompatStore<Flow>('auth:sso_flows')
const providers = new Map<string, { provider: Provider, at: number }>()

let fetchImpl: FetchLike = fetch
let lookupTxt: (name: string) => Promise<string[][]> = resolveTxt
const request = (url: string, init?: RequestInit) => safeExternalFetch(url, init, { fetchImpl, skipDnsInCustomFetch: fetchImpl !== fetch, maxRedirects: 0, timeoutMs: 8000 })
const keys = new KeyCache(url => request(url))

/** For tests: answers for providers and DNS. Null goes back to asking them. */
export function setSsoTransport(transport: { fetch: FetchLike, resolveTxt: typeof lookupTxt } | null): void {
  fetchImpl = transport?.fetch ?? fetch
  lookupTxt = transport?.resolveTxt ?? resolveTxt
  providers.clear()
  keys.clear()
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('base64url')
const random = () => randomBytes(32).toString('base64url')
const appUrl = () => (process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '')

export const ssoRedirectUri = () => `${appUrl()}/api/auth/sso/callback`

export function purgeExpiredSsoRecords(now = Date.now()): number {
  const ended = flows.entries().filter(([, flow]) => flow.expiresAt <= now)
  for (const [id] of ended)
    flows.delete(id)
  return ended.length + purgeSsoSessions(now)
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** The settings as the dashboard shows them. The client secret never comes back. */
export function describeSso(teamId: string) {
  const sso = getSsoSettings(teamId)
  return {
    redirectUri: ssoRedirectUri(),
    configured: Boolean(sso),
    ready: isSsoReady(sso),
    issuerUrl: sso?.issuerUrl ?? '',
    clientId: sso?.clientId ?? '',
    hasClientSecret: Boolean(sso?.clientSecretSealed),
    domain: sso?.domain ?? '',
    domainVerified: Boolean(sso?.domainVerifiedAt),
    dnsRecord: sso?.domainToken ? { type: 'TXT', name: `_infrahq.${sso.domain}`, value: `infrahq-verify=${sso.domainToken}` } : null,
    enforced: Boolean(sso?.enforced),
    groupRoleMap: sso?.groupRoleMap ?? {},
  }
}

/** Plans count only where they are sold. An install you run for yourself has everything. */
function planAllows(teamId: string): boolean {
  return !process.env.STRIPE_SECRET_KEY || INFRA_PLANS[normalizePlanSlug(getTeamSubscription(teamId).plan)].sso
}

function audit(ctx: AuthContext, action: string, metadata: Record<string, unknown>): void {
  recordAuditLog({ teamId: ctx.teamId, actor: ctx.actorEmail, role: ctx.role, action, targetType: 'sso', targetId: ctx.teamId, metadata })
}

export function configureSso(input: {
  issuerUrl: string
  clientId: string
  /** Left out to keep the saved one. */
  clientSecret?: string
  domain: string
  enforced?: boolean
  groupRoleMap?: Record<string, unknown>
}, ctx: AuthContext): { ok: true, sso: ReturnType<typeof describeSso> } | (Refused & { field?: string }) {
  const invalid = (field: string, error: string) => ({ ok: false as const, status: 422, field, error })
  if (!planAllows(ctx.teamId))
    return { ok: false, status: 402, error: 'Single sign-on comes with the Team and Scale plans.' }
  const issuerUrl = input.issuerUrl.trim().replace(/\/\.well-known\/openid-configuration$/, '').replace(/\/+$/, '')
  if (!validateSafeExternalHttpsUrl(issuerUrl).ok)
    return invalid('issuerUrl', 'The issuer has to be a public https address.')
  const clientId = input.clientId.trim()
  if (!clientId)
    return invalid('clientId', 'Enter the client ID your provider gave you.')
  const domain = input.domain.trim().toLowerCase().replace(/^@/, '')
  if (!DOMAIN.test(domain))
    return invalid('domain', 'Enter the part of your addresses after the @, such as example.com.')
  const groupRoleMap: Record<string, SsoRole> = {}
  for (const [group, role] of Object.entries(input.groupRoleMap ?? getSsoSettings(ctx.teamId)?.groupRoleMap ?? {})) {
    if (!Object.hasOwn(RANK, String(role)))
      return invalid('groupRoleMap', `A group can give the role admin, operator or viewer, not "${role}".`)
    groupRoleMap[group.trim()] = role as SsoRole
  }

  const saved = getSsoSettings(ctx.teamId)
  const sameProvider = saved?.issuerUrl === issuerUrl && saved.clientId === clientId
  const clientSecretSealed = input.clientSecret ? encryptString(input.clientSecret) : sameProvider ? saved.clientSecretSealed : ''
  // The saved secret belongs to the saved provider and is not sent to another one.
  if (!clientSecretSealed)
    return invalid('clientSecret', 'Enter the client secret your provider gave you.')
  const sameDomain = saved?.domain === domain && Boolean(saved.domainToken)
  const next: SsoSettings = {
    teamId: ctx.teamId,
    issuerUrl,
    clientId,
    clientSecretSealed,
    domain,
    domainToken: sameDomain ? saved.domainToken : random(),
    domainVerifiedAt: sameDomain ? saved.domainVerifiedAt : undefined,
    enforced: input.enforced ?? saved?.enforced ?? false,
    groupRoleMap,
    updatedAt: new Date().toISOString(),
  }
  if (input.enforced && !isSsoReady(next))
    return { ok: false, status: 409, error: 'Verify the domain before you make single sign-on the only way in.' }
  // A domain that is no longer shown to be yours cannot keep anybody out.
  next.enforced &&= isSsoReady(next)
  saveSsoSettings(next)
  audit(ctx, 'enterprise.sso_configured', { issuerUrl, domain, enforced: next.enforced, groups: Object.keys(groupRoleMap).length })
  return { ok: true, sso: describeSso(ctx.teamId) }
}

export function disableSso(ctx: AuthContext): boolean {
  const removed = removeSsoSettings(ctx.teamId)
  if (removed)
    audit(ctx, 'enterprise.sso_removed', {})
  return removed
}

/** Looks for the record that shows the domain is theirs. */
export async function verifySsoDomain(ctx: AuthContext): Promise<{ ok: true, sso: ReturnType<typeof describeSso> } | Refused> {
  const sso = getSsoSettings(ctx.teamId)
  if (!sso?.domainToken)
    return { ok: false, status: 409, error: 'Save your provider and domain first.' }
  const name = `_infrahq.${sso.domain}`
  const records = await lookupTxt(name).catch(() => [])
  if (!records.some(parts => parts.join('') === `infrahq-verify=${sso.domainToken}`))
    return { ok: false, status: 409, error: `${name} does not have the TXT record yet. A new record can take a while to show up.` }
  // Read again: the settings may have changed while DNS was answering.
  const current = getSsoSettings(ctx.teamId)
  if (current?.domainToken !== sso.domainToken)
    return { ok: false, status: 409, error: 'The settings changed meanwhile. Try again.' }
  const holder = ssoForDomain(sso.domain)
  if (holder && holder.teamId !== ctx.teamId)
    return { ok: false, status: 409, error: 'Another workspace here already signs people in for this domain.' }
  saveSsoSettings({ ...current, domainVerifiedAt: current.domainVerifiedAt ?? new Date().toISOString() })
  audit(ctx, 'enterprise.sso_domain_verified', { domain: sso.domain })
  return { ok: true, sso: describeSso(ctx.teamId) }
}

/** The best role a person's groups give, or null when none of them is mapped. */
export function ssoRoleForGroups(map: Record<string, SsoRole>, groups: string[]): SsoRole | null {
  let best: SsoRole | null = null
  for (const group of groups) {
    const role = Object.hasOwn(map, group) ? map[group]! : null
    if (role && (!best || RANK[role] > RANK[best]))
      best = role
  }
  return best
}

// ---------------------------------------------------------------------------
// Signing in
// ---------------------------------------------------------------------------

async function discover(issuerUrl: string): Promise<Provider | null> {
  const cached = providers.get(issuerUrl)
  if (cached && Date.now() - cached.at < 3_600_000)
    return cached.provider
  const res = await request(`${issuerUrl}/.well-known/openid-configuration`).catch(() => null)
  const doc = res?.ok ? await res.json().catch(() => null) as any : null
  const urls = [doc?.authorization_endpoint, doc?.token_endpoint, doc?.jwks_uri].map(url => String(url ?? ''))
  if (String(doc?.issuer ?? '').replace(/\/+$/, '') !== issuerUrl || !urls.every(url => validateSafeExternalHttpsUrl(url).ok))
    return null
  const methods = doc.token_endpoint_auth_methods_supported
  const provider: Provider = { issuer: doc.issuer, authorize: urls[0]!, token: urls[1]!, keys: urls[2]!, postsSecret: Array.isArray(methods) && !methods.includes('client_secret_basic') }
  providers.set(issuerUrl, { provider, at: Date.now() })
  return provider
}

function flowCookie(value: string, maxAge: number): string {
  return `${COOKIE}=${value}; Path=/api/auth/sso; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isLocalEnvironment() ? '' : '; Secure'}`
}

/** Where to send someone who wants to sign in, and the cookie that ties the answer to their browser. */
export async function beginSso(email: string, next: string): Promise<{ ok: true, url: string, setCookie: string } | Refused> {
  const sso = ssoForDomain(emailDomain(email))
  if (!isSsoReady(sso) || !planAllows(sso.teamId))
    return { ok: false, status: 404, error: 'No workspace here uses single sign-on for that address.' }
  const provider = await discover(sso.issuerUrl)
  if (!provider)
    return { ok: false, status: 502, error: 'Your identity provider did not answer as expected. Try again, or tell the owner of your workspace.' }
  purgeExpiredSsoRecords()
  const [state, browser, nonce, verifier] = [random(), random(), random(), random()]
  flows.set(sha256(state), { teamId: sso.teamId, nonce, verifier, browser: sha256(browser), next, expiresAt: Date.now() + FLOW_MINUTES * 60_000 })
  const url = new URL(provider.authorize)
  for (const [name, value] of Object.entries({
    response_type: 'code',
    client_id: sso.clientId,
    redirect_uri: ssoRedirectUri(),
    scope: 'openid email profile',
    state,
    nonce,
    code_challenge: sha256(verifier),
    code_challenge_method: 'S256',
    login_hint: email.trim(),
  }))
    url.searchParams.set(name, value)
  return { ok: true, url: url.toString(), setCookie: flowCookie(browser, FLOW_MINUTES * 60) }
}

async function redeemCode(sso: SsoSettings, provider: Provider, flow: Flow, code: string): Promise<Claims | string> {
  const secret = decryptString(sso.clientSecretSealed)
  const form = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: ssoRedirectUri(), code_verifier: flow.verifier })
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', 'accept': 'application/json' }
  if (provider.postsSecret) {
    form.set('client_id', sso.clientId)
    form.set('client_secret', secret)
  }
  else {
    headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(sso.clientId)}:${encodeURIComponent(secret)}`).toString('base64')}`
  }
  const res = await request(provider.token, { method: 'POST', headers, body: form.toString() }).catch(() => null)
  const answer = res?.ok ? await res.json().catch(() => null) as any : null
  const token = typeof answer?.id_token === 'string' ? readToken(answer.id_token) : null
  if (!token)
    return 'The provider did not accept the code. The client secret may be wrong or have expired.'
  const { claims } = token
  if (claims.iss !== provider.issuer)
    return 'The answer comes from another provider.'
  const error = await checkToken(token, { keys, keysUrl: provider.keys, audience: sso.clientId, algorithms: ['RS256', 'ES256'] })
  if (error)
    return error
  if (claims.nonce !== flow.nonce || ([claims.aud].flat().length > 1 && claims.azp !== sso.clientId))
    return 'The answer belongs to another sign-in.'
  return claims
}

/** Finishes a sign-in with what the provider sent the browser back with. */
export async function finishSso(input: { state: string, code: string, cookieHeader: string }): Promise<{ clearCookie: string } & ({ ok: true, setCookie: string, next: string } | { ok: false, reason: SsoFailure })> {
  const clearCookie = flowCookie('', 0)
  const key = sha256(input.state)
  const flow = flows.get(key)
  const refuse = (reason: SsoFailure, detail = '', email = '') => {
    if (flow)
      recordAuditLog({ teamId: flow.teamId, actor: email || 'unknown', role: 'viewer', action: 'auth.sso_failed', targetType: 'sso', targetId: flow.teamId, metadata: { reason, detail } })
    return { ok: false as const, reason, clearCookie }
  }
  // Good for one try, whatever comes of it.
  if (!input.state || !flow || !flows.delete(key) || flow.expiresAt <= Date.now())
    return refuse('expired')
  const browser = input.cookieHeader.split(';').map(part => part.trim()).find(part => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? ''
  if (sha256(browser) !== flow.browser)
    return refuse('browser')
  const sso = getSsoSettings(flow.teamId)
  if (!isSsoReady(sso) || !planAllows(sso.teamId))
    return refuse('off')
  if (!input.code)
    return refuse('denied')
  const provider = await discover(sso.issuerUrl)
  if (!provider)
    return refuse('provider', 'The provider does not publish a usable openid-configuration.')
  const claims = await redeemCode(sso, provider, flow, input.code)
  if (typeof claims === 'string')
    return refuse('provider', claims)

  const email = String(claims.email ?? '').trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+$/.test(email))
    return refuse('email', 'The token has no "email" claim.')
  if (claims.email_verified === false || claims.email_verified === 'false')
    return refuse('email', 'The provider has not verified the address.', email)
  // Anybody can have a Google account with an address of this domain. Only the company's own carry `hd`.
  if (emailDomain(email) !== sso.domain || (provider.issuer === 'https://accounts.google.com' && claims.hd !== sso.domain))
    return refuse('domain', '', email)
  const groups = [claims.groups, claims.roles].flat().filter((group): group is string => typeof group === 'string')
  const res = signInWithSso({ teamId: sso.teamId, email, name: String(claims.name ?? ''), role: ssoRoleForGroups(sso.groupRoleMap, groups) })
  return res.ok ? { ok: true, setCookie: res.setCookie, next: flow.next, clearCookie } : refuse('full', res.error, email)
}
