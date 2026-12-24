import { afterEach, describe, expect, it } from 'bun:test'
import { authenticateUser, resolveSessionCookieAuth } from '../../app/Services/AuthSessionService'
import { createPasswordResetLink, purgeExpiredPasswordResets, resetPassword } from '../../app/Services/PasswordResetService'
import { getStateDb, listAuditLogs } from '../../app/Support/state-store'
import { PASSWORD, signUp, useProductionInstall } from './harness'

useProductionInstall()

const NEW = 'another-long-password'
const realNow = Date.now
afterEach(() => {
  Date.now = realNow
})

const tokenFor = (email: string) => new URL(createPasswordResetLink(email)!.url).hash.slice(1)
const signIn = (password: string) => authenticateUser({ email: 'ana@example.com', password }).ok

describe('a new password', () => {
  it('replaces the old one and ends every session', () => {
    const ana = signUp('ana@example.com')
    expect(resetPassword(tokenFor('ANA@example.com '), NEW)).toEqual({ ok: true })
    expect([signIn(PASSWORD), signIn(NEW)]).toEqual([false, true])
    expect(resolveSessionCookieAuth(ana.cookie)).toBeNull()
    expect(listAuditLogs(ana.ctx.teamId).some(entry => entry.action === 'auth.password_reset')).toBe(true)
  })

  it('leaves everyone else signed in', () => {
    signUp('ana@example.com')
    const bo = signUp('bo@example.com')
    resetPassword(tokenFor('ana@example.com'), NEW)
    expect(resolveSessionCookieAuth(bo.cookie)?.email).toBe('bo@example.com')
  })

  it('needs a link that is new, unused and the latest', () => {
    signUp('ana@example.com')
    const first = tokenFor('ana@example.com')
    const second = tokenFor('ana@example.com')
    expect(resetPassword(first, NEW)).toMatchObject({ ok: false, status: 400 })
    expect(resetPassword(second, NEW).ok).toBe(true)
    expect(resetPassword(second, 'yet-another-password')).toMatchObject({ ok: false, status: 400 })
    const late = tokenFor('ana@example.com')
    Date.now = () => realNow() + 31 * 60_000
    expect(resetPassword(late, 'yet-another-password').ok).toBe(false)
    expect(resetPassword('', NEW).ok).toBe(false)
  })

  it('may be corrected when it is too short, with the same link', () => {
    signUp('ana@example.com')
    const token = tokenFor('ana@example.com')
    expect(resetPassword(token, 'short')).toMatchObject({ ok: false, error: expect.stringContaining('at least 10') })
    expect(resetPassword(token, NEW).ok).toBe(true)
  })
})

describe('a link', () => {
  it('is only made for an account, and never stored as it is', () => {
    signUp('ana@example.com')
    expect(createPasswordResetLink('nobody@example.com')).toBeNull()
    const link = createPasswordResetLink('ana@example.com')!
    expect(link.url).toStartWith('https://infra.example.com/auth/reset#ihq_reset')
    expect(JSON.stringify(getStateDb().query('SELECT * FROM kv_overrides').all())).not.toContain(new URL(link.url).hash.slice(1))
  })

  it('is forgotten once it has expired', () => {
    signUp('ana@example.com')
    createPasswordResetLink('ana@example.com')
    expect(purgeExpiredPasswordResets()).toBe(0)
    expect(purgeExpiredPasswordResets(Date.now() + 31 * 60_000)).toBe(1)
  })
})
