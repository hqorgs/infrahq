/** API tokens and the codes a command line signs in with. */
import { decryptString, encryptString } from '../crypto'
import { getStateDb } from './connection'

export interface CliConnectSessionRecord {
  code: string
  confirmCode: string
  appName: string
  status: 'pending' | 'approved' | 'expired'
  teamId?: string
  projectSlug?: string
  issuedKey?: string
  issuedReadKey?: string
  expiresAt: string
  createdAt: string
}

export interface ApiTokenRecord {
  id: string
  teamId: string
  label: string
  tokenHash: string
  role: string
  scopes: string[]
  allowedProjects?: string[]
  allowedCidrs?: string[]
  expiresAt?: string
  revokedAt?: string
  createdAt: string
}

export function insertCliConnectSession(session: CliConnectSessionRecord): void {
  getStateDb().prepare('INSERT INTO cli_connect_sessions (code, confirm_code, app_name, status, team_id, project_slug, issued_key, issued_read_key, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(session.code, session.confirmCode, session.appName, session.status, session.teamId || null, session.projectSlug || null, session.issuedKey || null, session.issuedReadKey || null, session.expiresAt, session.createdAt)
}

export function getCliConnectSession(code: string): CliConnectSessionRecord | null {
  const r = getStateDb().query('SELECT * FROM cli_connect_sessions WHERE code = ?').get(code) as any
  if (!r)
    return null
  const unwrap = (val?: string | null) => {
    if (!val)
      return undefined
    try {
      return val.startsWith('v1.') || val.startsWith('v2.') ? decryptString(val) : val
    }
    catch {
      return val
    }
  }
  return {
    code: r.code,
    confirmCode: r.confirm_code,
    appName: r.app_name,
    status: r.status,
    teamId: r.team_id || undefined,
    projectSlug: r.project_slug || undefined,
    issuedKey: unwrap(r.issued_key),
    issuedReadKey: unwrap(r.issued_read_key),
    expiresAt: r.expires_at,
    createdAt: r.created_at,
  }
}

export function approveCliConnectSession(code: string, teamId: string, projectSlug: string, issuedKey: string, issuedReadKey: string): boolean {
  const res = getStateDb().prepare(`
    UPDATE cli_connect_sessions
    SET status = 'approved', team_id = ?, project_slug = ?, issued_key = ?, issued_read_key = ?
    WHERE code = ? AND status = 'pending'
  `).run(teamId, projectSlug, encryptString(issuedKey), encryptString(issuedReadKey), code)
  return res.changes > 0
}

/**
 * Atomically consumes & decrypts one-time CLI connect keys inside a transaction so
 * two concurrent poll requests can never both receive the issued credentials.
 */
export function consumeCliConnectKeysAtomic(code: string): { key?: string, readKey?: string } {
  const db = getStateDb()
  const txn = db.transaction((sessionCode: string) => {
    const r = db.query('SELECT issued_key, issued_read_key FROM cli_connect_sessions WHERE code = ? AND status = ?').get(sessionCode, 'approved') as { issued_key?: string, issued_read_key?: string } | null
    if (!r || (!r.issued_key && !r.issued_read_key))
      return {}
    db.prepare('UPDATE cli_connect_sessions SET issued_key = NULL, issued_read_key = NULL WHERE code = ?').run(sessionCode)
    const unwrap = (val?: string | null) => {
      if (!val)
        return undefined
      try {
        return val.startsWith('v1.') || val.startsWith('v2.') ? decryptString(val) : val
      }
      catch {
        return val
      }
    }
    return { key: unwrap(r.issued_key), readKey: unwrap(r.issued_read_key) }
  })
  return txn(code)
}

export function consumeCliConnectKeys(code: string): void {
  getStateDb().prepare('UPDATE cli_connect_sessions SET issued_key = NULL, issued_read_key = NULL WHERE code = ?').run(code)
}

export function purgeExpiredCliConnectSessions(nowIso = new Date().toISOString()): number {
  const res = getStateDb().prepare('DELETE FROM cli_connect_sessions WHERE expires_at < ?').run(nowIso)
  return res.changes
}

/** How stale `last_used_at` may be. A token in steady use costs one write in this long, not one per request. */
const TOKEN_TOUCH_INTERVAL_MS = 60_000

export const tokenTouchedAt = new Map<string, number>()

export function touchApiTokenLastUsed(id: string): void {
  const now = Date.now()
  const last = tokenTouchedAt.get(id)
  if (last !== undefined && now - last < TOKEN_TOUCH_INTERVAL_MS)
    return
  // Bounded: forgetting a token only means one early write for it.
  if (tokenTouchedAt.size >= 10_000)
    tokenTouchedAt.clear()
  tokenTouchedAt.set(id, now)
  getStateDb().query('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(new Date(now).toISOString(), id)
}

export function insertApiToken(t: ApiTokenRecord): void {
  getStateDb().prepare('INSERT INTO api_tokens (id, team_id, label, token_hash, role, scopes_json, allowed_projects_json, allowed_cidrs_json, expires_at, revoked_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(
      t.id,
      t.teamId,
      t.label,
      t.tokenHash,
      t.role,
      JSON.stringify(t.scopes),
      JSON.stringify(t.allowedProjects || []),
      JSON.stringify(t.allowedCidrs || []),
      t.expiresAt || null,
      t.revokedAt || null,
      t.createdAt,
    )
}

export function findApiTokenByHash(tokenHash: string): ApiTokenRecord | null {
  const r = getStateDb().query('SELECT * FROM api_tokens WHERE token_hash = ?').get(tokenHash) as any
  if (!r)
    return null
  return {
    id: r.id,
    teamId: r.team_id,
    label: r.label,
    tokenHash: r.token_hash,
    role: r.role,
    scopes: JSON.parse(r.scopes_json || '["*"]'),
    allowedProjects: JSON.parse(r.allowed_projects_json || '[]'),
    allowedCidrs: JSON.parse(r.allowed_cidrs_json || '[]'),
    expiresAt: r.expires_at || undefined,
    revokedAt: r.revoked_at || undefined,
    createdAt: r.created_at,
  }
}

export function listApiTokens(teamId = 'team-default'): Omit<ApiTokenRecord, 'tokenHash'>[] {
  const rows = getStateDb().query('SELECT id, team_id, label, role, scopes_json, allowed_projects_json, allowed_cidrs_json, expires_at, revoked_at, created_at FROM api_tokens WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    label: r.label,
    role: r.role,
    scopes: JSON.parse(r.scopes_json || '["*"]'),
    allowedProjects: JSON.parse(r.allowed_projects_json || '[]'),
    allowedCidrs: JSON.parse(r.allowed_cidrs_json || '[]'),
    expiresAt: r.expires_at || undefined,
    revokedAt: r.revoked_at || undefined,
    createdAt: r.created_at,
  }))
}

export function revokeApiToken(id: string, teamId = 'team-default'): boolean {
  const res = getStateDb().prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND team_id = ?').run(new Date().toISOString(), id, teamId)
  return res.changes > 0
}
