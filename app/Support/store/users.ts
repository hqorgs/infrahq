/** People who sign in here, and their sessions. */
import { getStateDb } from './connection'

export interface AppUserRecord {
  id: string
  email: string
  name: string
  passwordHash: string
  totpSecretEncrypted?: string
  passkeyCredentialId?: string
  createdAt: string
}

export interface AppSessionRecord {
  id: string
  userId: string
  teamId: string
  tokenHash: string
  stepUpVerifiedAt?: string
  expiresAt: string
  createdAt: string
}

export function insertAppUser(u: AppUserRecord): void {
  getStateDb().prepare('INSERT INTO app_users (id, email, name, password_hash, totp_secret_encrypted, passkey_credential_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(u.id, u.email.toLowerCase(), u.name, u.passwordHash, u.totpSecretEncrypted || null, u.passkeyCredentialId || null, u.createdAt)
}

export function findAppUserByEmail(email: string): AppUserRecord | null {
  const r = getStateDb().query('SELECT * FROM app_users WHERE LOWER(email) = LOWER(?)').get(email.trim()) as any
  if (!r)
    return null
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    passwordHash: r.password_hash,
    totpSecretEncrypted: r.totp_secret_encrypted || undefined,
    passkeyCredentialId: r.passkey_credential_id || undefined,
    createdAt: r.created_at,
  }
}

export function findAppUserById(id: string): AppUserRecord | null {
  const r = getStateDb().query('SELECT * FROM app_users WHERE id = ?').get(id) as any
  if (!r)
    return null
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    passwordHash: r.password_hash,
    totpSecretEncrypted: r.totp_secret_encrypted || undefined,
    passkeyCredentialId: r.passkey_credential_id || undefined,
    createdAt: r.created_at,
  }
}

export function updateAppUserSecurity(id: string, patch: { totpSecretEncrypted?: string | null, passkeyCredentialId?: string }): void {
  const db = getStateDb()
  if (patch.totpSecretEncrypted !== undefined)
    db.prepare('UPDATE app_users SET totp_secret_encrypted = ? WHERE id = ?').run(patch.totpSecretEncrypted, id)
  if (patch.passkeyCredentialId !== undefined)
    db.prepare('UPDATE app_users SET passkey_credential_id = ? WHERE id = ?').run(patch.passkeyCredentialId, id)
}

export function insertAppSession(s: AppSessionRecord): void {
  getStateDb().prepare('INSERT INTO app_sessions (id, user_id, team_id, token_hash, step_up_verified_at, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(s.id, s.userId, s.teamId, s.tokenHash, s.stepUpVerifiedAt || null, s.expiresAt, s.createdAt)
}

export function findAppSessionByTokenHash(tokenHash: string): AppSessionRecord | null {
  const r = getStateDb().query('SELECT * FROM app_sessions WHERE token_hash = ?').get(tokenHash) as any
  if (!r)
    return null
  return {
    id: r.id,
    userId: r.user_id,
    teamId: r.team_id,
    tokenHash: r.token_hash,
    stepUpVerifiedAt: r.step_up_verified_at || undefined,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  }
}

export function markSessionStepUpVerified(sessionId: string): void {
  getStateDb().prepare('UPDATE app_sessions SET step_up_verified_at = ? WHERE id = ?').run(new Date().toISOString(), sessionId)
}

export function updateSessionTeam(sessionId: string, teamId: string): void {
  getStateDb().prepare('UPDATE app_sessions SET team_id = ? WHERE id = ?').run(teamId, sessionId)
}

export function deleteAppSessionByTokenHash(tokenHash: string): void {
  getStateDb().prepare('DELETE FROM app_sessions WHERE token_hash = ?').run(tokenHash)
}

export function updateAppUserPassword(id: string, passwordHash: string): void {
  getStateDb().prepare('UPDATE app_users SET password_hash = ? WHERE id = ?').run(passwordHash, id)
}

/** Signs someone out everywhere. */
export function deleteAppSessionsOfUser(userId: string): number {
  return getStateDb().prepare('DELETE FROM app_sessions WHERE user_id = ?').run(userId).changes
}
