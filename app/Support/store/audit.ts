/** The audit log, in which each entry is chained to the one before it. */
import { computeAuditEntryHash, generateId } from '../crypto'
import { getStateDb } from './connection'

export interface AuditLogRecord {
  id: string
  teamId: string
  actor: string
  role: string
  action: string
  targetType: string
  targetId: string
  metadata: Record<string, unknown>
  createdAt: string
}

export function recordAuditLog(entry: Omit<AuditLogRecord, 'id' | 'createdAt'>): AuditLogRecord {
  const db = getStateDb()
  const full: AuditLogRecord = {
    ...entry,
    id: generateId('aud'),
    createdAt: new Date().toISOString(),
  }
  const metadataJson = JSON.stringify(full.metadata)
  const prevRow = db.query('SELECT entry_hash FROM audit_logs WHERE team_id = ? ORDER BY rowid DESC LIMIT 1').get(full.teamId) as { entry_hash?: string } | null
  const prevHash = prevRow?.entry_hash || 'GENESIS'
  const entryHash = computeAuditEntryHash({
    prevHash,
    id: full.id,
    teamId: full.teamId,
    actor: full.actor,
    role: full.role,
    action: full.action,
    targetType: full.targetType,
    targetId: full.targetId,
    metadataJson,
    createdAt: full.createdAt,
  })
  db.prepare('INSERT INTO audit_logs (id, team_id, actor, role, action, target_type, target_id, metadata_json, prev_hash, entry_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(full.id, full.teamId, full.actor, full.role, full.action, full.targetType, full.targetId, metadataJson, prevHash, entryHash, full.createdAt)
  return full
}

export function verifyAuditLogChain(teamId = 'team-default'): {
  valid: boolean
  checked: number
  brokenAtId?: string
  latestHash: string
} {
  const rows = getStateDb().query('SELECT * FROM audit_logs WHERE team_id = ? ORDER BY rowid ASC').all(teamId) as any[]
  let expectedPrev = 'GENESIS'
  for (const r of rows) {
    if (!r.entry_hash) {
      expectedPrev = r.entry_hash || expectedPrev
      continue
    }
    if (r.prev_hash !== expectedPrev) {
      return { valid: false, checked: rows.length, brokenAtId: r.id, latestHash: expectedPrev }
    }
    const recomputed = computeAuditEntryHash({
      prevHash: r.prev_hash,
      id: r.id,
      teamId: r.team_id,
      actor: r.actor,
      role: r.role,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id,
      metadataJson: r.metadata_json,
      createdAt: r.created_at,
    })
    if (recomputed !== r.entry_hash) {
      return { valid: false, checked: rows.length, brokenAtId: r.id, latestHash: expectedPrev }
    }
    expectedPrev = r.entry_hash
  }
  return { valid: true, checked: rows.length, latestHash: expectedPrev }
}

export function listAuditLogs(teamId = 'team-default', limit = 100): AuditLogRecord[] {
  const rows = getStateDb().query('SELECT * FROM audit_logs WHERE team_id = ? ORDER BY created_at DESC LIMIT ?').all(teamId, limit) as any[]
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    actor: r.actor,
    role: r.role,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id,
    metadata: JSON.parse(r.metadata_json || '{}'),
    createdAt: r.created_at,
  }))
}
