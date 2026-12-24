import { describe, expect, it } from 'bun:test'
import { beginTotpEnrollment, confirmTotpEnrollment, disableTotp } from '../../app/Services/AccountSecurityService'
import { acceptInvite, authenticateUser, buildSessionSetCookieHeader, decideJitElevation, registerUserAccount, requestJitElevation, resolveSessionCookieAuth, stepUpSession, switchSessionTeam } from '../../app/Services/AuthSessionService'
import { computeTotpCode } from '../../app/Services/totp'
import { findAppUserByEmail, findTeamMember, listTeamMembers, listTeamsForUser, removeTeamMember } from '../../app/Support/state-store'
import { canIssueTokenWith, resolveAuthContext } from '../../app/Support/team-permissions'
import { cookie, invite, PASSWORD, signUp, useProductionInstall } from './harness'

useProductionInstall()

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
function fromBase32(text: string): Buffer {
  const bits = [...text].map(c => BASE32.indexOf(c).toString(2).padStart(5, '0')).join('')
  return Buffer.from((bits.match(/.{8}/g) ?? []).map(b => Number.parseInt(b, 2)))
}

describe('signing in', () => {
  it('lands in a workspace the person belongs to', () => {
    const alice = signUp('alice@example.com')
    const login = authenticateUser({ email: 'alice@example.com', password: PASSWORD })
    expect(login).toMatchObject({ ok: true, teamId: alice.teamId, role: 'owner' })
  })

  it('refuses a workspace the person is not a member of', () => {
    const alice = signUp('alice@example.com')
    signUp('mallory@example.com')
    expect(authenticateUser({ email: 'mallory@example.com', password: PASSWORD, teamId: alice.teamId })).toMatchObject({ ok: false, status: 403 })
  })

  it('gives someone who left their last workspace a new one', () => {
    const alice = signUp('alice@example.com')
    const bob = signUp('bob@example.com', invite(alice.teamId, 'bob@example.com', 'operator'))
    removeTeamMember(findTeamMember(alice.teamId, bob.user.id)!.id, alice.teamId)
    const login = authenticateUser({ email: 'bob@example.com', password: PASSWORD })
    expect(login.ok && login.teamId !== alice.teamId && login.role).toBe('owner')
  })

  it('keeps the session cookie to HTTPS outside development', () => {
    expect(buildSessionSetCookieHeader('x')).toContain('; Secure')
    process.env.APP_ENV = 'local'
    expect(buildSessionSetCookieHeader('x')).not.toContain('Secure')
  })
})

describe('membership', () => {
  it('ends access the moment someone is removed, even with an approved elevation', () => {
    const alice = signUp('alice@example.com')
    const bob = signUp('bob@example.com', invite(alice.teamId, 'bob@example.com', 'operator'))
    const grant = requestJitElevation({ requestedRole: 'owner', reason: 'incident' }, bob.ctx)
    expect(decideJitElevation(grant.id, 'approved', alice.ctx).ok).toBe(true)
    expect(resolveSessionCookieAuth(bob.cookie)?.role).toBe('owner')

    removeTeamMember(findTeamMember(alice.teamId, bob.user.id)!.id, alice.teamId)
    expect(resolveSessionCookieAuth(bob.cookie)).toBeNull()
    expect(resolveAuthContext({ headers: { cookie: bob.cookie } })).toBeNull()
  })

  it('switches only between the workspaces someone belongs to', () => {
    const alice = signUp('alice@example.com')
    const bob = signUp('bob@example.com')
    expect(switchSessionTeam(bob.cookie, alice.teamId)).toMatchObject({ ok: false, status: 403 })
    expect(acceptInvite(invite(alice.teamId, 'bob@example.com', 'viewer'), { id: bob.user.id, email: 'bob@example.com' }).ok).toBe(true)
    expect(switchSessionTeam(bob.cookie, alice.teamId)).toMatchObject({ ok: true, role: 'viewer' })
    expect(resolveSessionCookieAuth(bob.cookie)?.teamId).toBe(alice.teamId)
    expect(listTeamsForUser(bob.user.id)).toHaveLength(2)
  })
})

describe('invitations', () => {
  it('creates no account when the invitation is bad', () => {
    expect(registerUserAccount({ name: 'Eve', email: 'eve@example.com', password: PASSWORD, inviteToken: 'nope' })).toMatchObject({ ok: false, status: 400 })
    expect(findAppUserByEmail('eve@example.com')).toBeNull()
  })

  it('works only for the address it was sent to, and only once', () => {
    const alice = signUp('alice@example.com')
    const token = invite(alice.teamId, 'bob@example.com', 'admin')
    expect(registerUserAccount({ name: 'Eve', email: 'eve@example.com', password: PASSWORD, inviteToken: token })).toMatchObject({ ok: false, status: 403 })
    expect(findAppUserByEmail('eve@example.com')).toBeNull()

    const bob = signUp('bob@example.com', token)
    expect(bob.role).toBe('admin')
    expect(acceptInvite(token, { id: bob.user.id, email: 'bob@example.com' })).toMatchObject({ ok: false, status: 400 })
    expect(listTeamMembers(alice.teamId)).toHaveLength(2)
  })

  it('never lowers a role someone already has', () => {
    const alice = signUp('alice@example.com')
    acceptInvite(invite(alice.teamId, 'alice@example.com', 'viewer'), { id: alice.user.id, email: 'alice@example.com' })
    expect(findTeamMember(alice.teamId, alice.user.id)?.role).toBe('owner')
  })
})

describe('temporary elevation', () => {
  function team() {
    const alice = signUp('alice@example.com')
    const bob = signUp('bob@example.com', invite(alice.teamId, 'bob@example.com', 'admin'))
    const carol = signUp('carol@example.com', invite(alice.teamId, 'carol@example.com', 'admin'))
    return { alice, bob, carol }
  }

  it('cannot be approved by the person asking, by a lower role, or by a token', () => {
    const { alice, bob, carol } = team()
    const grant = requestJitElevation({ requestedRole: 'owner', reason: 'incident' }, bob.ctx)
    expect(decideJitElevation(grant.id, 'approved', bob.ctx)).toMatchObject({ ok: false, status: 403 })
    expect(decideJitElevation(grant.id, 'approved', carol.ctx)).toMatchObject({ ok: false, status: 403 })
    expect(decideJitElevation(grant.id, 'approved', { ...alice.ctx, authMethod: 'api-token' })).toMatchObject({ ok: false, status: 403 })
    expect(resolveSessionCookieAuth(bob.cookie)?.role).toBe('admin')
    expect(decideJitElevation(grant.id, 'approved', alice.ctx).ok).toBe(true)
  })

  it('cannot be turned into a token that outlives it', () => {
    const { alice, bob } = team()
    const grant = requestJitElevation({ requestedRole: 'owner', reason: 'incident' }, bob.ctx)
    decideJitElevation(grant.id, 'approved', alice.ctx)
    const elevated = resolveAuthContext({ headers: { cookie: bob.cookie } })!
    expect(elevated).toMatchObject({ role: 'owner', baseRole: 'admin' })
    expect(canIssueTokenWith(elevated, 'owner', ['*']).ok).toBe(false)
    expect(canIssueTokenWith(elevated, 'admin', ['*']).ok).toBe(true)
  })
})

describe('two-factor authentication', () => {
  function enroll() {
    const alice = signUp('alice@example.com')
    const setup = beginTotpEnrollment(alice.session)
    if (!setup.ok)
      throw new Error(setup.error)
    const secret = fromBase32(setup.secret)
    const confirmed = confirmTotpEnrollment(alice.session, computeTotpCode(secret, -1))
    if (!confirmed.ok)
      throw new Error(confirmed.error)
    return { alice, secret, recoveryCodes: confirmed.recoveryCodes }
  }
  const signIn = (code?: string) => authenticateUser({ email: 'alice@example.com', password: PASSWORD, code })

  it('matches the RFC 6238 test vectors', () => {
    const secret = Buffer.from('12345678901234567890')
    expect([59, 1111111109, 20000000000].map(t => computeTotpCode(secret, 0, t * 1000))).toEqual(['287082', '081804', '353130'])
  })

  it('asks for a code at sign-in and takes each code once', () => {
    const { secret } = enroll()
    expect(signIn()).toMatchObject({ ok: false, mfaRequired: true })
    expect(signIn('000000').ok).toBe(false)
    const code = computeTotpCode(secret)
    expect(signIn(code).ok).toBe(true)
    expect(signIn(code)).toMatchObject({ ok: false, status: 401 })
  })

  it('takes each recovery code once', () => {
    const { recoveryCodes } = enroll()
    expect(recoveryCodes).toHaveLength(10)
    expect(signIn(recoveryCodes[0]).ok).toBe(true)
    expect(signIn(recoveryCodes[0]).ok).toBe(false)
  })

  it('stops guessing after a few wrong codes', () => {
    const { secret } = enroll()
    for (let i = 0; i < 8; i++)
      signIn('12345')
    expect(signIn(computeTotpCode(secret))).toMatchObject({ ok: false, status: 429 })
  })

  it('wants a fresh code before sensitive changes, and to be turned off', () => {
    const { alice, secret, recoveryCodes } = enroll()
    expect(resolveAuthContext({ headers: { cookie: alice.cookie } })?.stepUpRequired).toBe(true)
    const session = resolveSessionCookieAuth(alice.cookie)!
    expect(stepUpSession(session, { password: PASSWORD }).ok).toBe(false)
    expect(stepUpSession(session, { code: computeTotpCode(secret) }).ok).toBe(true)
    expect(resolveAuthContext({ headers: { cookie: alice.cookie } })?.stepUpRequired).toBe(false)
    expect(disableTotp(session, 'wrong').ok).toBe(false)
    expect(disableTotp(session, recoveryCodes[1]!).ok).toBe(true)
    expect(signIn().ok).toBe(true)
  })

  it('has nothing on until the first code is confirmed', () => {
    const alice = signUp('alice@example.com')
    beginTotpEnrollment(alice.session)
    expect(confirmTotpEnrollment(alice.session, '000000').ok).toBe(false)
    expect(authenticateUser({ email: 'alice@example.com', password: PASSWORD }).ok).toBe(true)
    expect(cookie('x')).toBe('ihq_session=x')
  })
})
