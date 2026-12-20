/**
 * The record store's lists: every scope pages correctly in both directions,
 * and each one reads from an index rather than walking the team's records.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { countRecords, insertRecord, listRecords, pageRecords } from '../../app/Services/Compat/Forge/store'
import { getStateDb, touchApiTokenLastUsed } from '../../app/Support/state-store'
import { bootForgeApi, shutdownForgeApi, TEAM } from './harness'

const KIND = 'store-test'
const SCOPES: Array<Record<string, number>> = [
  {},
  { serverId: 1 },
  { serverId: 1, siteId: 0 },
  { serverId: 1, siteId: 7 },
  { serverId: 1, siteId: 7, parentId: 0 },
  { siteId: 7 },
  { parentId: 3 },
]

describe('forge record store', () => {
  const ids: Array<{ id: number, serverId: number, siteId: number, parentId: number }> = []

  beforeAll(async () => {
    await bootForgeApi('store')
    // Interleaved, so no scope's rows sit next to each other.
    for (let round = 0; round < 12; round++) {
      for (const [serverId, siteId, parentId] of [[0, 0, 0], [1, 0, 0], [1, 7, 0], [1, 7, 3], [2, 7, 3], [1, 8, 0], [2, 0, 0]] as const) {
        ids.push({ id: insertRecord({ teamId: TEAM, kind: KIND, serverId, siteId, parentId, name: `r${round}` }).id, serverId, siteId, parentId })
        insertRecord({ teamId: TEAM, kind: 'store-noise', serverId, siteId, parentId })
        insertRecord({ teamId: 'team-other', kind: KIND, serverId, siteId, parentId })
      }
    }
  })
  afterAll(() => shutdownForgeApi())

  const expected = (scope: Record<string, number>): number[] => ids
    .filter(row => Object.entries(scope).every(([key, value]) => (row as any)[key] === value))
    .map(row => row.id)

  it('lists and counts each scope', () => {
    for (const scope of SCOPES) {
      expect(listRecords(TEAM, KIND, scope).map(row => row.id)).toEqual(expected(scope))
      expect(listRecords(TEAM, KIND, scope, true).map(row => row.id)).toEqual(expected(scope).reverse())
      expect(countRecords(TEAM, KIND, scope)).toBe(expected(scope).length)
    }
  })

  it('pages each scope forwards and backwards without a gap or a repeat', () => {
    for (const scope of SCOPES) {
      for (const desc of [false, true]) {
        const seen: number[] = []
        for (let after = 0, guard = 0; guard < 50; guard++) {
          const page = pageRecords(TEAM, KIND, scope, after, 5, desc)
          // One extra row says another page follows.
          seen.push(...page.slice(0, 5).map(row => row.id))
          if (page.length <= 5)
            break
          after = page[4]!.id
        }
        expect(seen).toEqual(desc ? expected(scope).reverse() : expected(scope))
      }
    }
  })

  it('reads every list from an index that matches its scope', () => {
    const db = getStateDb()
    const seenSql: string[] = []
    const realQuery = db.query.bind(db)
    db.query = ((sql: string) => {
      seenSql.push(sql)
      return realQuery(sql)
    }) as typeof db.query
    try {
      for (const scope of SCOPES) {
        listRecords(TEAM, KIND, scope)
        countRecords(TEAM, KIND, scope)
        pageRecords(TEAM, KIND, scope, 0, 5)
        pageRecords(TEAM, KIND, scope, 40, 5, true)
      }
    }
    finally {
      db.query = realQuery
    }
    expect(seenSql.length).toBe(SCOPES.length * 4)
    for (const sql of seenSql) {
      const plan = (realQuery(`EXPLAIN QUERY PLAN ${sql}`).all(...Array.from({ length: sql.split('?').length - 1 }, () => 1)) as Array<{ detail: string }>).map(step => step.detail)
      // Never the team-only index, and never a walk over the whole table.
      expect(plan.some(step => /forge_records_(?:scope|kind|server)_idx/.test(step))).toBe(true)
      expect(plan.filter(step => step.includes('forge_records_team_id_idx') || step.startsWith('SCAN forge_records'))).toEqual([])
    }
    // A page of an organization, a server or an exact parent comes off the index in order.
    for (const sql of seenSql.filter(sql => sql.includes('LIMIT') && !sql.includes('IN (SELECT'))) {
      const plan = (realQuery(`EXPLAIN QUERY PLAN ${sql}`).all(...Array.from({ length: sql.split('?').length - 1 }, () => 1)) as Array<{ detail: string }>).map(step => step.detail)
      expect(plan.filter(step => step.includes('TEMP B-TREE'))).toEqual([])
    }
  })

  it('writes a token\'s last-used time once, not on every request', () => {
    const db = getStateDb()
    const token = db.query('SELECT id FROM api_tokens LIMIT 1').get() as { id: string }
    db.query('UPDATE api_tokens SET last_used_at = NULL WHERE id = ?').run(token.id)
    const fresh = `tok-${Date.now()}`
    db.query('INSERT INTO api_tokens (id, team_id, label, token_hash, role, scopes_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(fresh, TEAM, 'touch', fresh, 'viewer', '[]', new Date().toISOString())
    const lastUsed = (): string | null => (db.query('SELECT last_used_at FROM api_tokens WHERE id = ?').get(fresh) as { last_used_at: string | null }).last_used_at

    touchApiTokenLastUsed(fresh)
    const first = lastUsed()
    expect(first).not.toBeNull()
    db.query('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run('marker', fresh)
    touchApiTokenLastUsed(fresh)
    expect(lastUsed()).toBe('marker')
  })
})
