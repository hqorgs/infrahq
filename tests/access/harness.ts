import type { AuthContext, InfraRole } from '../../app/Support/team-permissions'
import { afterEach, beforeEach } from 'bun:test'
import { registerUserAccount, resolveSessionCookieAuth } from '../../app/Services/AuthSessionService'
import { generateOpaqueToken, hashApiToken } from '../../app/Support/crypto'
import { createTeamInvite, resetStateStoreForTests } from '../../app/Support/state-store'

const NAMES = ['INFRAHQ_STATE_DB', 'APP_ENV', 'NODE_ENV', 'APP_KEY', 'APP_URL', 'INFRAHQ_DEMO_DATA', 'INFRAHQ_REQUIRE_AUTH', 'STRIPE_SECRET_KEY', 'COMMSHQ_KEY']

/** Gives every test an empty install like the one a customer runs. */
export function useProductionInstall(): void {
  let saved: Record<string, string | undefined> = {}
  beforeEach(() => {
    saved = Object.fromEntries(NAMES.map(name => [name, process.env[name]]))
    delete process.env.INFRAHQ_DEMO_DATA
    delete process.env.INFRAHQ_REQUIRE_AUTH
    delete process.env.STRIPE_SECRET_KEY
    delete process.env.COMMSHQ_KEY
    process.env.INFRAHQ_STATE_DB = ':memory:'
    process.env.APP_ENV = 'production'
    process.env.APP_KEY = 'access-test-key-0123456789abcdef'
    process.env.APP_URL = 'https://infra.example.com'
    resetStateStoreForTests()
  })
  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined)
        delete process.env[name]
      else
        process.env[name] = value
    }
    resetStateStoreForTests()
  })
}

export const PASSWORD = 'a-long-enough-password'

export function cookie(sessionToken: string): string {
  return `ihq_session=${encodeURIComponent(sessionToken)}`
}

export function invite(teamId: string, email: string, role: InfraRole): string {
  const token = generateOpaqueToken('ihq_inv')
  createTeamInvite({ teamId, email, role, tokenHash: hashApiToken(token), invitedBy: 'owner@example.com', expiresAt: new Date(Date.now() + 60_000).toISOString() })
  return token
}

export function signUp(email: string, inviteToken?: string) {
  const result = registerUserAccount({ name: email.split('@')[0]!, email, password: PASSWORD, inviteToken })
  if (!result.ok)
    throw new Error(result.error)
  const session = resolveSessionCookieAuth(cookie(result.sessionToken))!
  const ctx: AuthContext = { authenticated: true, userId: session.userId, actorEmail: session.email, teamId: session.teamId, role: session.role, baseRole: session.baseRole, authMethod: 'session', scopes: ['*'] }
  return { ...result, session, ctx, cookie: cookie(result.sessionToken) }
}
