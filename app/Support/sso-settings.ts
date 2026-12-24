/**
 * How a workspace's people sign in through its own identity provider.
 *
 * The settings count only once the workspace has shown that the email domain is
 * its own. Without that, anybody could name someone else's domain, point it at a
 * provider of their making, and sign in as the people there.
 */
import type { InfraRole } from './team-permissions'
import { PersistentCompatStore } from '../Services/Compat/CompatStore'

export type SsoRole = Exclude<InfraRole, 'owner'>

export interface SsoSettings {
  teamId: string
  issuerUrl: string
  clientId: string
  clientSecretSealed: string
  /** The addresses it is for: everything after the @. */
  domain: string
  /** What the domain's DNS has to say for it to count as theirs. */
  domainToken: string
  domainVerifiedAt?: string
  /** People of the domain can no longer use a password here, except for owners. */
  enforced: boolean
  /** The provider's groups, and the role each one gives. */
  groupRoleMap: Record<string, SsoRole>
  updatedAt: string
}

interface SsoSession { teamId: string, expiresAt: number }

const settings = new PersistentCompatStore<SsoSettings>('enterprise:sso')
/** Sessions the provider opened. They are good for its workspace and no other. */
const sessions = new PersistentCompatStore<SsoSession>('auth:sso_sessions')

export function emailDomain(email: string): string {
  return email.slice(email.lastIndexOf('@') + 1).trim().toLowerCase()
}

export function getSsoSettings(teamId: string): SsoSettings | null {
  const saved = settings.get(teamId)
  return saved ? { ...saved, teamId, clientId: saved.clientId ?? '', clientSecretSealed: saved.clientSecretSealed ?? '', domainToken: saved.domainToken ?? '', groupRoleMap: saved.groupRoleMap ?? {} } : null
}

export function saveSsoSettings(next: SsoSettings): SsoSettings {
  return settings.set(next.teamId, next)
}

export function removeSsoSettings(teamId: string): boolean {
  return settings.delete(teamId)
}

/** Whether people can sign in with it as it stands. */
export function isSsoReady(sso: SsoSettings | null): sso is SsoSettings {
  return Boolean(sso?.issuerUrl && sso.clientId && sso.clientSecretSealed && sso.domainVerifiedAt)
}

/** The workspace that has shown a domain to be its own. */
export function ssoForDomain(domain: string): SsoSettings | null {
  const owner = settings.entries().find(([, sso]) => sso.domain === domain && sso.domainVerifiedAt)
  return owner ? getSsoSettings(owner[0]) : null
}

/** Whether someone has to use the provider to get into a workspace. Owners keep their password, so a broken provider locks nobody out. */
export function isSsoRequired(teamId: string, email: string, permanentRole: InfraRole): boolean {
  if (permanentRole === 'owner')
    return false
  const sso = getSsoSettings(teamId)
  return isSsoReady(sso) && sso.enforced && sso.domain === emailDomain(email)
}

export function markSsoSession(sessionId: string, session: SsoSession): void {
  sessions.set(sessionId, session)
}

/** The workspace a provider opened this session for, or null when it was opened another way. */
export function ssoSessionTeam(sessionId: string): string | null {
  return sessions.get(sessionId)?.teamId ?? null
}

export function purgeSsoSessions(now = Date.now()): number {
  const ended = sessions.entries().filter(([, session]) => session.expiresAt <= now)
  for (const [id] of ended)
    sessions.delete(id)
  return ended.length
}
