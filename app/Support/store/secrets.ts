/** Environment variables, encrypted, with their earlier versions. */
import { generateId } from '../crypto'
import { getStateDb } from './connection'

export interface EnvSecretRecord {
  id: string
  teamId: string
  projectId: string
  scope: 'production' | 'staging' | 'preview' | 'shared'
  key: string
  valueEncrypted: string
  maskedValue: string
  version: number
  updatedBy: string
  updatedAt: string
}

export function listEnvSecrets(projectId: string, teamId = 'team-default', scope?: EnvSecretRecord['scope']): EnvSecretRecord[] {
  const rows = scope
    ? getStateDb().query('SELECT * FROM env_secrets WHERE team_id = ? AND project_id = ? AND scope = ? ORDER BY key ASC').all(teamId, projectId, scope) as any[]
    : getStateDb().query('SELECT * FROM env_secrets WHERE team_id = ? AND project_id = ? ORDER BY scope ASC, key ASC').all(teamId, projectId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    projectId: r.project_id,
    scope: r.scope,
    key: r.key,
    valueEncrypted: r.value_encrypted,
    maskedValue: r.masked_value,
    version: r.version,
    updatedBy: r.updated_by,
    updatedAt: r.updated_at,
  }))
}

export function upsertEnvSecret(s: EnvSecretRecord): void {
  const db = getStateDb()
  const existing = db.query('SELECT version FROM env_secrets WHERE team_id = ? AND project_id = ? AND scope = ? AND key = ?').get(s.teamId, s.projectId, s.scope, s.key) as { version: number } | null
  const nextVersion = existing ? existing.version + 1 : s.version
  db.prepare(`
    INSERT INTO env_secrets (id, team_id, project_id, scope, key, value_encrypted, masked_value, version, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(team_id, project_id, scope, key) DO UPDATE SET
      value_encrypted = excluded.value_encrypted,
      masked_value = excluded.masked_value,
      version = excluded.version,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  `).run(s.id, s.teamId, s.projectId, s.scope, s.key, s.valueEncrypted, s.maskedValue, nextVersion, s.updatedBy, s.updatedAt)

  db.prepare(`
    INSERT INTO env_secret_versions (id, team_id, project_id, scope, key, version, value_encrypted, masked_value, updated_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(generateId('secv'), s.teamId, s.projectId, s.scope, s.key, nextVersion, s.valueEncrypted, s.maskedValue, s.updatedBy, s.updatedAt)
}

export function listEnvSecretVersions(projectId: string, scope: string, key: string, teamId = 'team-default'): Array<{ id: string, version: number, maskedValue: string, updatedBy: string, createdAt: string }> {
  const rows = getStateDb().query('SELECT id, version, masked_value, updated_by, created_at FROM env_secret_versions WHERE team_id = ? AND project_id = ? AND scope = ? AND key = ? ORDER BY version DESC LIMIT 10').all(teamId, projectId, scope, key) as any[]
  return rows.map(r => ({
    id: r.id,
    version: r.version,
    maskedValue: r.masked_value,
    updatedBy: r.updated_by,
    createdAt: r.created_at,
  }))
}

export function rollbackEnvSecretToVersion(projectId: string, scope: EnvSecretRecord['scope'], key: string, targetVersion: number, actor: string, teamId = 'team-default'): boolean {
  const db = getStateDb()
  const row = db.query('SELECT * FROM env_secret_versions WHERE team_id = ? AND project_id = ? AND scope = ? AND key = ? AND version = ?').get(teamId, projectId, scope, key, targetVersion) as any
  if (!row)
    return false
  upsertEnvSecret({
    id: generateId('sec'),
    teamId,
    projectId,
    scope,
    key,
    valueEncrypted: row.value_encrypted,
    maskedValue: row.masked_value,
    version: targetVersion + 1,
    updatedBy: actor,
    updatedAt: new Date().toISOString(),
  })
  return true
}

export function deleteEnvSecret(projectId: string, scope: string, key: string, teamId = 'team-default'): boolean {
  const res = getStateDb().prepare('DELETE FROM env_secrets WHERE team_id = ? AND project_id = ? AND scope = ? AND key = ?').run(teamId, projectId, scope, key)
  return res.changes > 0
}
