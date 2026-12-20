import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerUserAccount } from '../app/Services/AuthSessionService'
import { createTeamRecord, resetStateStoreForTests, teamSlugExists } from '../app/Support/state-store'

let tmpDir = ''

beforeAll(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'infrahq-team-slugs-'))
  process.env.INFRAHQ_STATE_DB = join(tmpDir, 'teams.sqlite')
  process.env.APP_KEY = 'team-slug-test-key-0123456789abcdef'
  resetStateStoreForTests()
})

afterAll(() => {
  resetStateStoreForTests()
  rmSync(tmpDir, { recursive: true, force: true })
})

describe('team slugs', () => {
  it('numbers a slug derived from a name that is already taken', () => {
    const first = createTeamRecord({ name: 'Platform Team', createdBy: 'u1', ownerEmail: 'a@example.com' })
    const second = createTeamRecord({ name: 'Platform Team', createdBy: 'u2', ownerEmail: 'b@example.com' })
    const third = createTeamRecord({ name: 'platform team!', createdBy: 'u3', ownerEmail: 'c@example.com' })
    expect([first.slug, second.slug, third.slug]).toEqual(['platform-team', 'platform-team-2', 'platform-team-3'])
    expect(second.name).toBe('Platform Team')
  })

  it('leaves a slug the caller asked for to the caller', () => {
    createTeamRecord({ name: 'Ops', slug: 'ops', createdBy: 'u1', ownerEmail: 'a@example.com' })
    expect(teamSlugExists('ops')).toBe(true)
    expect(() => createTeamRecord({ name: 'Ops again', slug: 'ops', createdBy: 'u2', ownerEmail: 'b@example.com' })).toThrow()
  })

  it('signs up two people with the same name, each with their own workspace', () => {
    const alex1 = registerUserAccount({ name: 'Alex', email: 'alex1@example.com', password: 'long-enough-password' })
    const alex2 = registerUserAccount({ name: 'Alex', email: 'alex2@example.com', password: 'long-enough-password' })
    expect(alex1.ok).toBe(true)
    expect(alex2.ok).toBe(true)
    if (alex1.ok && alex2.ok)
      expect(alex1.teamId).not.toBe(alex2.teamId)
  })
})
