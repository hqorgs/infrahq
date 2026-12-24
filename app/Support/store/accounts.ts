/** Connected cloud accounts. */
import { getStateDb } from './connection'
import type { ProviderType } from './platform'
import { getOverrideValue, setOverride } from './settings'

export interface StoredAccountRecord {
  id: string
  teamId: string
  provider: ProviderType
  label: string
  region: string
  allowWriteActions: boolean
  encryptedCreds: string
  status: 'connected' | 'syncing' | 'error'
  lastError?: string
  lastSyncedAt?: string
  createdAt: string
}

export function listStoredAccounts(teamId = 'team-default'): StoredAccountRecord[] {
  const rows = getStateDb().query('SELECT * FROM cloud_accounts WHERE team_id = ? ORDER BY created_at DESC').all(teamId) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    provider: r.provider,
    label: r.label,
    region: r.region,
    allowWriteActions: Boolean(r.allow_write_actions),
    encryptedCreds: r.encrypted_creds,
    status: r.status,
    lastError: r.last_error || undefined,
    lastSyncedAt: r.last_synced_at || undefined,
    createdAt: r.created_at,
  }))
}

export function getStoredAccount(id: string, teamId = 'team-default'): StoredAccountRecord | null {
  const r = getStateDb().query('SELECT * FROM cloud_accounts WHERE id = ? AND team_id = ?').get(id, teamId) as any
  if (!r)
    return null
  return {
    id: r.id,
    teamId: r.team_id,
    provider: r.provider,
    label: r.label,
    region: r.region,
    allowWriteActions: Boolean(r.allow_write_actions),
    encryptedCreds: r.encrypted_creds,
    status: r.status,
    lastError: r.last_error || undefined,
    lastSyncedAt: r.last_synced_at || undefined,
    createdAt: r.created_at,
  }
}

export function insertStoredAccount(account: Omit<StoredAccountRecord, 'teamId'> & { teamId?: string }): void {
  const teamId = account.teamId || 'team-default'
  getStateDb().prepare('INSERT INTO cloud_accounts (id, team_id, provider, label, region, allow_write_actions, encrypted_creds, status, last_error, last_synced_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(account.id, teamId, account.provider, account.label, account.region, account.allowWriteActions ? 1 : 0, account.encryptedCreds, account.status, account.lastError || null, account.lastSyncedAt || null, account.createdAt)
}

export function updateAccountSyncState(id: string, status: 'connected' | 'syncing' | 'error', lastError?: string, teamId = 'team-default'): void {
  getStateDb().prepare('UPDATE cloud_accounts SET status = ?, last_error = ?, last_synced_at = ? WHERE id = ? AND team_id = ?')
    .run(status, lastError || null, new Date().toISOString(), id, teamId)
}

export function deleteStoredAccount(id: string, teamId = 'team-default'): boolean {
  const res = getStateDb().prepare('DELETE FROM cloud_accounts WHERE id = ? AND team_id = ?').run(id, teamId)
  return res.changes > 0
}

export function getSavedLocalCloudSelection(teamId = 'team-default'): { awsProfiles: string[], gcpProjects: string[] } | null {
  const raw = getOverrideValue('local_clouds', 'selection', teamId)
  if (!raw)
    return null
  try {
    const parsed = JSON.parse(raw)
    return {
      awsProfiles: Array.isArray(parsed?.awsProfiles) ? parsed.awsProfiles.map(String).filter(Boolean) : [],
      gcpProjects: Array.isArray(parsed?.gcpProjects) ? parsed.gcpProjects.map(String).filter(Boolean) : [],
    }
  }
  catch {
    return null
  }
}

export function saveLocalCloudSelectionRecord(
  teamId: string,
  selection: { awsProfiles: string[], gcpProjects: string[] },
): void {
  setOverride('local_clouds', 'selection', JSON.stringify(selection), teamId)
}

export function updateStoredAccount(
  id: string,
  teamId: string,
  patch: { allowWriteActions?: boolean, status?: StoredAccountRecord['status'], lastError?: string | null, lastSyncedAt?: string },
): boolean {
  const db = getStateDb()
  const row = db.query('SELECT * FROM cloud_accounts WHERE id = ? AND team_id = ?').get(id, teamId) as any
  if (!row)
    return false
  const nextWrite = patch.allowWriteActions !== undefined ? (patch.allowWriteActions ? 1 : 0) : row.allow_write_actions
  const nextStatus = patch.status ?? row.status
  const nextError = patch.lastError === undefined ? row.last_error : patch.lastError
  const nextSync = patch.lastSyncedAt ?? row.last_synced_at
  const res = db.prepare('UPDATE cloud_accounts SET allow_write_actions = ?, status = ?, last_error = ?, last_synced_at = ? WHERE id = ? AND team_id = ?')
    .run(nextWrite, nextStatus, nextError, nextSync, id, teamId)
  return res.changes > 0
}
