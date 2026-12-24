import * as crypto from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { authenticateUser, registerUserAccount, resolveSessionCookieAuth, signInVerifiedUser, switchSessionTeam } from '../../app/Services/AuthSessionService'
import { beginSso, configureSso, describeSso, disableSso, finishSso, purgeExpiredSsoRecords, setSsoTransport, verifySsoDomain } from '../../app/Services/SsoService'
import { findAppUserByEmail, findTeamMember, getStateDb, listAuditLogs } from '../../app/Support/state-store'
import { listTeamsVisibleTo, resolveAuthContext } from '../../app/Support/team-permissions'
import { cookie, invite, PASSWORD, signUp, useProductionInstall } from './harness'

useProductionInstall()

const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
const stranger = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

/** An identity provider, answering what a real one would unless a test says otherwise. */
class Provider {
  issuer = 'https://login.acme.com'
  clientId = 'infrahq'
  dns: Record<string, string[][]> = {}
  codes = new Map<string, { claims: Record<string, unknown>, challenge: string }>()
  requests: Array<{ url: string, init?: RequestInit }> = []
  alg: 'RS256' | 'ES256' | 'none' = 'RS256'
  key = rsa.privateKey

  transport = {
    resolveTxt: async (name: string) => {
      if (!this.dns[name])
        throw new Error('ENOTFOUND')
      return this.dns[name]!
    },
    fetch: (async (url: string, init?: RequestInit) => {
      this.requests.push({ url: String(url), init })
      const { pathname } = new URL(String(url))
      if (pathname.endsWith('/openid-configuration'))
        return Response.json({ issuer: this.issuer, authorization_endpoint: `${this.issuer}/authorize`, token_endpoint: `${this.issuer}/token`, jwks_uri: `${this.issuer}/keys` })
      if (pathname === '/keys')
        return Response.json({ keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'RS256' }, { ...ec.publicKey.export({ format: 'jwk' }), kid: 'ES256' }] })
      const form = new URLSearchParams(String(init?.body))
      const grant = this.codes.get(form.get('code') ?? '')
      const verified = grant && crypto.createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') === grant.challenge
      const secret = new Headers(init?.headers).get('authorization') === `Basic ${btoa(`${this.clientId}:shh`)}`
      return verified && secret ? Response.json({ id_token: this.sign(grant.claims) }) : Response.json({ error: 'invalid_grant' }, { status: 400 })
    }) as any,
  }

  sign(claims: Record<string, unknown>): string {
    const signed = `${part({ alg: this.alg, kid: this.alg })}.${part(claims)}`
    const signature = this.alg === 'none' ? Buffer.from('x') : this.alg === 'ES256' ? crypto.sign('SHA256', Buffer.from(signed), { key: ec.privateKey, dsaEncoding: 'ieee-p1363' }) : crypto.sign('RSA-SHA256', Buffer.from(signed), this.key)
    return `${signed}.${signature.toString('base64url')}`
  }

  /** What happens in the browser between the two halves: somebody signs in there, and is sent back. */
  approve(url: string, claims: Record<string, unknown>): { state: string, code: string } {
    const query = new URL(url).searchParams
    const code = crypto.randomUUID()
    const now = Math.floor(Date.now() / 1000)
    this.codes.set(code, { challenge: query.get('code_challenge')!, claims: { iss: this.issuer, aud: this.clientId, exp: now + 300, nonce: query.get('nonce'), email_verified: true, ...claims } })
    return { state: query.get('state')!, code }
  }
}

let provider: Provider
beforeEach(() => {
  provider = new Provider()
  setSsoTransport(provider.transport)
})
afterEach(() => {
  setSsoTransport(null)
})

type Person = ReturnType<typeof signUp>

async function workspace(options: { enforced?: boolean, groups?: Record<string, string>, owner?: string } = {}): Promise<Person> {
  const owner = signUp(options.owner ?? 'owner@acme.com')
  const settings = { issuerUrl: provider.issuer, clientId: 'infrahq', clientSecret: 'shh', domain: 'acme.com', groupRoleMap: options.groups }
  expect(configureSso(settings, owner.ctx)).toMatchObject({ ok: true, sso: { ready: false } })
  const record = describeSso(owner.ctx.teamId).dnsRecord!
  provider.dns[record.name] = [['something else'], [record.value.slice(0, 20), record.value.slice(20)]]
  expect(await verifySsoDomain(owner.ctx)).toMatchObject({ ok: true, sso: { ready: true } })
  if (options.enforced)
    expect(configureSso({ ...settings, clientSecret: undefined, enforced: true }, owner.ctx)).toMatchObject({ ok: true, sso: { enforced: true } })
  return owner
}

async function signInAs(email: string, claims: Record<string, unknown> = {}, change: { cookieHeader?: string } = {}) {
  const begun = await beginSso(email, '/dashboard/servers')
  if (!begun.ok)
    throw new Error(begun.error)
  return finishSso({ ...provider.approve(begun.url, { email, name: 'Ana', ...claims }), cookieHeader: change.cookieHeader ?? begun.setCookie.split(';')[0]! })
}

const sessionOf = (result: { ok: boolean, setCookie?: string }) => result.setCookie!.split(';')[0]!

describe('signing in with SSO', () => {
  it('makes an account and a place in the workspace, with the role the groups give', async () => {
    const owner = await workspace({ groups: { sre: 'admin', devs: 'operator' } })
    const result = await signInAs('Ana@acme.com', { groups: ['devs', 'sre', 'lunch'] })
    expect(result).toMatchObject({ ok: true, next: '/dashboard/servers' })
    expect(resolveSessionCookieAuth(sessionOf(result as any))).toMatchObject({ email: 'ana@acme.com', name: 'Ana', teamId: owner.ctx.teamId, role: 'admin', viaSso: true })
    expect((result as any).setCookie).toContain('Max-Age=43200')
    // Nobody can sign in with a password the account does not have.
    expect(authenticateUser({ email: 'ana@acme.com', password: '' }).ok).toBe(false)

    await signInAs('ana@acme.com', { groups: ['devs'] })
    expect(findTeamMember(owner.ctx.teamId, findAppUserByEmail('ana@acme.com')!.id)?.role).toBe('operator')
    await signInAs('ana@acme.com')
    expect(findTeamMember(owner.ctx.teamId, findAppUserByEmail('ana@acme.com')!.id)?.role).toBe('operator')
  })

  it('starts a person without a mapped group as a viewer and never demotes an owner', async () => {
    const owner = await workspace({ groups: { devs: 'operator' } })
    expect(resolveSessionCookieAuth(sessionOf(await signInAs('bo@acme.com', { groups: ['constructor'] }) as any))?.role).toBe('viewer')
    expect(resolveSessionCookieAuth(sessionOf(await signInAs('owner@acme.com', { groups: ['devs'] }) as any))).toMatchObject({ userId: owner.ctx.userId, role: 'owner' })
  })

  it('works with ES256 keys', async () => {
    await workspace()
    provider.alg = 'ES256'
    expect((await signInAs('ana@acme.com')).ok).toBe(true)
  })

  it('keeps the client secret to itself', async () => {
    const owner = await workspace()
    expect(JSON.stringify(describeSso(owner.ctx.teamId))).not.toContain('shh')
    expect(JSON.stringify(getStateDb().query('SELECT * FROM kv_overrides').all())).not.toContain('shh')
  })
})

describe('an answer from the provider', () => {
  it.each([
    ['another audience', { aud: 'someone-else' }, 'provider'],
    ['several audiences and no word on whose it is', { aud: ['infrahq', 'other'] }, 'provider'],
    ['another issuer', { iss: 'https://login.evil.com' }, 'provider'],
    ['another sign-in', { nonce: 'replayed' }, 'provider'],
    ['the past', { exp: 1000 }, 'provider'],
    ['an address of another company', { email: 'ceo@other.com' }, 'domain'],
    ['a look-alike address', { email: 'ana@acme.com@other.com' }, 'email'],
    ['an unverified address', { email_verified: false }, 'email'],
    ['nobody in particular', { email: undefined }, 'email'],
  ])('is refused when it is for %s', async (_what, claims, reason) => {
    const owner = await workspace()
    expect(await signInAs('ana@acme.com', claims)).toMatchObject({ ok: false, reason })
    expect(findAppUserByEmail('ana@acme.com')).toBeNull()
    expect(listAuditLogs(owner.ctx.teamId).find(entry => entry.action === 'auth.sso_failed')?.metadata).toMatchObject({ reason })
  })

  it('is refused when it is signed by somebody else, or not at all', async () => {
    await workspace()
    provider.key = stranger.privateKey
    expect(await signInAs('ana@acme.com')).toMatchObject({ ok: false, reason: 'provider' })
    provider.alg = 'none'
    expect(await signInAs('ana@acme.com')).toMatchObject({ ok: false, reason: 'provider' })
  })

  it('works once, in the browser that asked, and not for long', async () => {
    await workspace()
    expect(await signInAs('ana@acme.com', {}, { cookieHeader: 'ihq_sso=other' })).toMatchObject({ ok: false, reason: 'browser' })
    expect(await signInAs('ana@acme.com', {}, { cookieHeader: '' })).toMatchObject({ ok: false, reason: 'browser' })
    const begun = await beginSso('ana@acme.com', '/dashboard')
    if (!begun.ok)
      throw new Error(begun.error)
    const answer = { ...provider.approve(begun.url, { email: 'ana@acme.com' }), cookieHeader: begun.setCookie.split(';')[0]! }
    expect((await finishSso(answer)).ok).toBe(true)
    expect(await finishSso(answer)).toMatchObject({ ok: false, reason: 'expired' })
    await beginSso('ana@acme.com', '/dashboard')
    expect(purgeExpiredSsoRecords(Date.now() + 11 * 60_000)).toBe(1)
  })

  it('needs an account of the company itself at Google', async () => {
    provider.issuer = 'https://accounts.google.com'
    await workspace()
    expect(await signInAs('ana@acme.com')).toMatchObject({ ok: false, reason: 'domain' })
    expect((await signInAs('ana@acme.com', { hd: 'acme.com' })).ok).toBe(true)
  })
})

describe('a domain', () => {
  it('counts only once DNS says it is theirs', async () => {
    const mallory = signUp('mallory@evil.com')
    configureSso({ issuerUrl: provider.issuer, clientId: 'infrahq', clientSecret: 'shh', domain: 'acme.com' }, mallory.ctx)
    expect(await beginSso('ana@acme.com', '/dashboard')).toMatchObject({ ok: false, status: 404 })
    expect(await verifySsoDomain(mallory.ctx)).toMatchObject({ ok: false, status: 409 })
    provider.dns['_infrahq.acme.com'] = [['infrahq-verify=guess']]
    expect((await verifySsoDomain(mallory.ctx)).ok).toBe(false)
  })

  it('belongs to one workspace, and has to be shown again when it changes', async () => {
    const owner = await workspace()
    const other = signUp('other@acme.com')
    configureSso({ issuerUrl: provider.issuer, clientId: 'x', clientSecret: 'y', domain: 'acme.com' }, other.ctx)
    provider.dns['_infrahq.acme.com']!.push([describeSso(other.ctx.teamId).dnsRecord!.value])
    expect(await verifySsoDomain(other.ctx)).toMatchObject({ ok: false, error: expect.stringContaining('Another workspace') })
    expect(configureSso({ issuerUrl: provider.issuer, clientId: 'infrahq', domain: 'bank.com' }, owner.ctx)).toMatchObject({ ok: true, sso: { ready: false } })
    expect((await beginSso('ana@bank.com', '/')).ok).toBe(false)
  })
})

describe('the settings', () => {
  it('do not send a saved secret to another provider', async () => {
    const owner = await workspace()
    expect(configureSso({ issuerUrl: 'https://login.evil.com', clientId: 'infrahq', domain: 'acme.com' }, owner.ctx)).toMatchObject({ ok: false, field: 'clientSecret' })
  })

  it('cannot shut people out before they work', () => {
    const owner = signUp('owner@acme.com')
    expect(configureSso({ issuerUrl: provider.issuer, clientId: 'a', clientSecret: 'b', domain: 'acme.com', enforced: true }, owner.ctx)).toMatchObject({ ok: false, status: 409 })
  })

  it('follow the plan only where plans are sold', () => {
    const owner = signUp('owner@acme.com')
    process.env.STRIPE_SECRET_KEY = 'sk_test_x'
    expect(configureSso({ issuerUrl: provider.issuer, clientId: 'a', clientSecret: 'b', domain: 'acme.com' }, owner.ctx)).toMatchObject({ ok: false, status: 402 })
  })
})

describe('a session the provider opened', () => {
  it('stays in its own workspace', async () => {
    const ana = signUp('ana@acme.com')
    const owner = await workspace()
    const header = sessionOf(await signInAs('ana@acme.com') as any)
    expect(switchSessionTeam(header, ana.ctx.teamId)).toMatchObject({ ok: false, status: 403 })
    const ctx = resolveAuthContext({ headers: { cookie: header } })!
    expect(ctx).toMatchObject({ teamId: owner.ctx.teamId, userId: ana.ctx.userId, oneWorkspace: true })
    expect(listTeamsVisibleTo(ctx).map(team => team.id)).toEqual([owner.ctx.teamId])
    // Even if the session's row were pointed somewhere else.
    getStateDb().prepare('UPDATE app_sessions SET team_id = ? WHERE team_id = ? AND user_id = ?').run(ana.ctx.teamId, owner.ctx.teamId, ana.ctx.userId)
    expect(resolveSessionCookieAuth(header)).toBeNull()
  })
})

describe('when passwords are refused', () => {
  it('lets members in through the provider only, and owners either way', async () => {
    const owner = await workspace()
    const ana = signUp('ana@acme.com', invite(owner.ctx.teamId, 'ana@acme.com', 'operator'))
    const guest = signUp('guest@agency.com', invite(owner.ctx.teamId, 'guest@agency.com', 'viewer'))
    expect(configureSso({ issuerUrl: provider.issuer, clientId: 'infrahq', domain: 'acme.com', enforced: true }, owner.ctx).ok).toBe(true)
    // Open sessions end with it, except for owners and for people the provider does not know.
    expect([ana, owner, guest].map(person => Boolean(resolveSessionCookieAuth(person.cookie)))).toEqual([false, true, true])
    expect(authenticateUser({ email: 'ana@acme.com', password: PASSWORD })).toMatchObject({ ok: false, status: 403, error: expect.stringContaining('SSO') })
    expect(signInVerifiedUser(ana.ctx.userId)).toMatchObject({ ok: false, status: 403 })
    expect(authenticateUser({ email: 'owner@acme.com', password: PASSWORD }).ok).toBe(true)
    expect(authenticateUser({ email: 'guest@agency.com', password: PASSWORD }).ok).toBe(true)
    expect(registerUserAccount({ name: 'Bo', email: 'bo@acme.com', password: PASSWORD, inviteToken: invite(owner.ctx.teamId, 'bo@acme.com', 'viewer') })).toMatchObject({ ok: false, status: 403 })
    expect((await signInAs('ana@acme.com')).ok).toBe(true)

    disableSso(owner.ctx)
    expect(authenticateUser({ email: 'ana@acme.com', password: PASSWORD }).ok).toBe(true)
  })

  it('leaves someone their other workspaces', async () => {
    const owner = await workspace({ enforced: true })
    const ana = signUp('ana@acme.com')
    await signInAs('ana@acme.com')
    const again = authenticateUser({ email: 'ana@acme.com', password: PASSWORD })
    expect(again).toMatchObject({ ok: true, teamId: ana.ctx.teamId })
    expect(switchSessionTeam(cookie((again as any).sessionToken), owner.ctx.teamId)).toMatchObject({ ok: false, status: 403 })
  })
})
