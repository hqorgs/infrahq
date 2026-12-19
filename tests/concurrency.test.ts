import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateConfirmCode, generateOpaqueToken } from '../app/Support/crypto'
import {
  approveCliConnectSession,
  consumeCliConnectKeysAtomic,
  createTeamRecord,
  insertCliConnectSession,
  listTeamMembers,
  recordAuditLog,
  removeTeamMember,
  resetStateStoreForTests,
  updateTeamMemberRole,
  upsertTeamMember,
  verifyAuditLogChain,
} from '../app/Support/state-store'

let tmpDir = ''

beforeAll(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'infrahq-conc-'))
  process.env.INFRAHQ_STATE_DB = join(tmpDir, 'conc.sqlite')
  process.env.APP_KEY = 'concurrency-test-key-0123456789abcdef'
  resetStateStoreForTests()
})

afterAll(() => {
  resetStateStoreForTests()
  rmSync(tmpDir, { recursive: true, force: true })
})

describe('Concurrency, Atomic One-Time Keys & Team Safety (#193, #241, #283)', () => {
  it('delivers CLI connect keys to AT MOST ONE concurrent poller', async () => {
    const code = generateOpaqueToken('ihqconn')
    insertCliConnectSession({
      code,
      confirmCode: generateConfirmCode(),
      appName: 'RaceTestApp',
      status: 'pending',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      createdAt: new Date().toISOString(),
    })
    approveCliConnectSession(code, 'team-race', 'race-app', 'ihq_live_once_only', 'ihq_read_once_only')

    const results = await Promise.all(Array.from({ length: 10 }, () => Promise.resolve(consumeCliConnectKeysAtomic(code))))
    const winners = results.filter(r => Boolean(r.key))
    expect(winners.length).toBe(1)
    expect(winners[0]?.key).toBe('ihq_live_once_only')
    expect(winners[0]?.readKey).toBe('ihq_read_once_only')
  })

  it('maintains valid SHA-256 hash chain under 25 concurrent audit writes', async () => {
    await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        Promise.resolve(recordAuditLog({
          teamId: 'team-parallel-audit',
          actor: `bot-${i}@infrahq.org`,
          role: 'operator',
          action: 'parallel.event',
          targetType: 'job',
          targetId: `job-${i}`,
          metadata: { i },
        }))),
    )
    const verified = verifyAuditLogChain('team-parallel-audit')
    expect(verified.valid).toBe(true)
    expect(verified.checked).toBe(25)
  })

  it('prevents removing or demoting the last workspace owner', () => {
    const team = createTeamRecord({ name: 'Acme Ops', createdBy: 'u-1', ownerEmail: 'founder@acme.io' })
    const members = listTeamMembers(team.id)
    expect(members.length).toBe(1)
    const owner = members[0]!

    expect(removeTeamMember(owner.id, team.id).ok).toBe(false)
    expect(updateTeamMemberRole(owner.id, team.id, 'admin').ok).toBe(false)

    upsertTeamMember({ id: 'tm-2', teamId: team.id, userId: 'u-2', email: 'co@acme.io', role: 'owner', joinedAt: new Date().toISOString() })
    expect(updateTeamMemberRole(owner.id, team.id, 'admin').ok).toBe(true)
  })
})
