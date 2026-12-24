import { expect, test } from 'bun:test'
import { decryptString, encryptString } from '../../app/Support/crypto'
import { getOverrideValue, rotateAllEncryptedEnvelopes, setOverride, updateAppUserSecurity } from '../../app/Support/state-store'
import { signUp, useProductionInstall } from '../access/harness'

useProductionInstall()

const NEW_KEY = 'a-new-app-key-0123456789abcdef'

test('finds secrets inside stored JSON and in every table', () => {
  const alice = signUp('alice@example.com')
  updateAppUserSecurity(alice.ctx.userId, { totpSecretEncrypted: encryptString('totp') })
  setOverride('compat', 'one', JSON.stringify({ name: 'v2.0 release', sealed: encryptString('a "quoted" value') }), alice.teamId)
  const result = rotateAllEncryptedEnvelopes(process.env.APP_KEY!, NEW_KEY, 'k2')
  expect(result).toMatchObject({ ok: true, unreadable: {}, rotated: { app_users: 1, kv_overrides: 1 } })
  const stored = JSON.parse(getOverrideValue('compat', 'one', alice.teamId)!)
  expect(stored.name).toBe('v2.0 release')
  expect(decryptString(stored.sealed, NEW_KEY)).toBe('a "quoted" value')
  // A second run finds nothing left to do.
  expect(rotateAllEncryptedEnvelopes(process.env.APP_KEY!, NEW_KEY, 'k2')).toMatchObject({ ok: true, alreadyRotated: 2, rotated: {} })
})

test('changes nothing when the old key is wrong, unless forced', () => {
  const alice = signUp('alice@example.com')
  const foreign = encryptString('lost', 'some-forgotten-key-0123456789')
  const good = encryptString('fine')
  setOverride('compat', 'foreign', foreign, alice.teamId)
  setOverride('compat', 'good', good, alice.teamId)
  expect(rotateAllEncryptedEnvelopes(process.env.APP_KEY!, NEW_KEY, 'k2')).toMatchObject({ ok: false, rotated: {}, unreadable: { 'kv_overrides.value': 1 } })
  expect(getOverrideValue('compat', 'good', alice.teamId)).toBe(good)
  expect(rotateAllEncryptedEnvelopes(process.env.APP_KEY!, NEW_KEY, 'k2', true)).toMatchObject({ ok: true, rotated: { kv_overrides: 1 } })
  expect(getOverrideValue('compat', 'foreign', alice.teamId)).toBe(foreign)
})
