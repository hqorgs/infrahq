/** Moving every stored secret to a new APP_KEY. */
import { decryptSecretJson, rotateSecretEnvelope } from '../crypto'
import { getStateDb } from './connection'

/** An encrypted envelope, wherever it is: a column of its own or a value inside stored JSON. */
const ENVELOPE = /\bv(?:1|2\.[\w-]+)\.[\w-]{16}\.[\w-]{22}\.[\w-]+/g

export interface KeyRotation {
  /** Whether the new values were kept. */
  ok: boolean
  /** Re-encrypted values, by the table they are in. */
  rotated: Record<string, number>
  /** Values that were under the new key before this ran. */
  alreadyRotated: number
  /** Values neither key opens, by table and column. */
  unreadable: Record<string, number>
}

/**
 * Re-encrypts everything stored under the old key.
 *
 * It looks through every text column of every table for envelopes rather than
 * keeping a list of places, so a new kind of secret cannot be forgotten. If
 * neither key opens a value, nothing changes unless `force` says to leave it.
 */
export function rotateAllEncryptedEnvelopes(oldSecret: string, newSecret: string, newKid = 'k2', force = false): KeyRotation {
  const db = getStateDb()
  const result: KeyRotation = { ok: true, rotated: {}, alreadyRotated: 0, unreadable: {} }

  const rotateIn = (text: string, table: string, column: string) => text.replace(ENVELOPE, (envelope) => {
    try {
      const next = rotateSecretEnvelope(envelope, oldSecret, newSecret, newKid)
      result.rotated[table] = (result.rotated[table] ?? 0) + 1
      return next
    }
    catch {}
    try {
      decryptSecretJson(envelope, newSecret)
      result.alreadyRotated++
    }
    catch {
      const place = `${table}.${column}`
      result.unreadable[place] = (result.unreadable[place] ?? 0) + 1
    }
    return envelope
  })

  // One statement at a time inside one immediate transaction, so a running
  // server cannot store a value under the old key halfway through.
  db.run('BEGIN IMMEDIATE')
  try {
    // The audit log is hashed as it stands and never holds a secret.
    const tables = db.query('SELECT name FROM sqlite_master WHERE type = \'table\' AND name NOT LIKE \'sqlite_%\' AND name <> \'audit_logs\'').all() as Array<{ name: string }>
    for (const { name: table } of tables) {
      const columns = (db.query(`PRAGMA table_info("${table}")`).all() as Array<{ name: string, type: string }>).filter(c => /TEXT|CHAR|CLOB|JSON|^$/i.test(c.type))
      for (const { name: column } of columns) {
        const rows = db.query(`SELECT rowid AS row, "${column}" AS value FROM "${table}" WHERE "${column}" LIKE '%v1.%' OR "${column}" LIKE '%v2.%'`).all() as Array<{ row: number, value: unknown }>
        const update = db.prepare(`UPDATE "${table}" SET "${column}" = ? WHERE rowid = ?`)
        for (const { row, value } of rows) {
          if (typeof value !== 'string')
            continue
          const next = rotateIn(value, table, column)
          if (next !== value)
            update.run(next, row)
        }
      }
    }
    result.ok = force || Object.keys(result.unreadable).length === 0
    db.run(result.ok ? 'COMMIT' : 'ROLLBACK')
  }
  catch (error) {
    db.run('ROLLBACK')
    throw error
  }
  return result.ok ? result : { ...result, rotated: {} }
}
