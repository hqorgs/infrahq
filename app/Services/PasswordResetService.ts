/**
 * Sets a new password for someone who cannot sign in.
 *
 * The link goes out by mail when CommsHQ is set up. Without it, whoever runs the
 * install makes one with `./buddy infra:reset-password`. A link works once, for
 * half an hour, and using it signs the account out everywhere.
 */
import { generateOpaqueToken, hashApiToken } from '../Support/crypto'
import { deleteAppSessionsOfUser, findAppUserByEmail, findAppUserById, listTeamsForUser, recordAuditLog, updateAppUserPassword, withStateTransaction } from '../Support/state-store'
import { renderPasswordResetEmail } from '../Mail/OpsMailTemplates'
import { hashPassword, MIN_PASSWORD_LENGTH } from './AuthSessionService'
import { PersistentCompatStore } from './Compat/CompatStore'
import { sendViaCommsHq } from './SelfTelemetryService'

const LINK_MINUTES = 30

interface PendingReset { userId: string, expiresAt: number }

/** Keyed by the hash of the link's token, which is never kept itself. */
const pending = new PersistentCompatStore<PendingReset>('auth:password_resets')

export function canMailResetLinks(): boolean {
  return Boolean(process.env.COMMSHQ_KEY)
}

function forget(matches: (reset: PendingReset) => boolean): number {
  const gone = pending.entries().filter(([, reset]) => matches(reset))
  for (const [key] of gone)
    pending.delete(key)
  return gone.length
}

export function purgeExpiredPasswordResets(now = Date.now()): number {
  return forget(reset => reset.expiresAt <= now)
}

/** Makes a link for an account, replacing the one made before. Null when there is no such account. */
export function createPasswordResetLink(email: string): { url: string, email: string, minutes: number } | null {
  const user = findAppUserByEmail(email.trim().toLowerCase())
  if (!user)
    return null
  const token = generateOpaqueToken('ihq_reset')
  withStateTransaction(() => {
    forget(reset => reset.userId === user.id)
    pending.set(hashApiToken(token), { userId: user.id, expiresAt: Date.now() + LINK_MINUTES * 60_000 })
  })
  // After the #, so that the token reaches neither a server's log nor another site.
  const origin = (process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '')
  return { url: `${origin}/auth/reset#${token}`, email: user.email, minutes: LINK_MINUTES }
}

/** Mails a link if the address has an account. The caller must not say whether it did. */
export async function mailPasswordResetLink(email: string): Promise<void> {
  if (!canMailResetLinks())
    return
  const link = createPasswordResetLink(email)
  if (link)
    await sendViaCommsHq({ to: link.email, ...renderPasswordResetEmail(link) })
}

export function resetPassword(token: string, password: string): { ok: true } | { ok: false, status: number, error: string } {
  if (password.length < MIN_PASSWORD_LENGTH)
    return { ok: false, status: 400, error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` }
  const key = hashApiToken(token.trim())
  const user = withStateTransaction(() => {
    const reset = pending.get(key)
    const found = reset && reset.expiresAt > Date.now() ? findAppUserById(reset.userId) : null
    pending.delete(key)
    if (!found)
      return null
    updateAppUserPassword(found.id, hashPassword(password))
    deleteAppSessionsOfUser(found.id)
    return found
  })
  if (!user)
    return { ok: false, status: 400, error: 'This link was already used or has expired. Ask for a new one.' }
  for (const team of listTeamsForUser(user.id))
    recordAuditLog({ teamId: team.id, actor: user.email, role: 'viewer', action: 'auth.password_reset', targetType: 'user', targetId: user.id, metadata: {} })
  return { ok: true }
}
