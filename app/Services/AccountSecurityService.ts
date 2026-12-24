import * as crypto from 'node:crypto'
import { computeTotpCode } from './totp'
import { decryptString, encryptString, hashApiToken } from '../Support/crypto'
import {
  deleteOverride,
  findAppUserById,
  getOverrideValue,
  recordAuditLog,
  setOverride,
  updateAppUserSecurity,
} from '../Support/state-store'

/** What belongs to a person rather than a workspace is filed here. */
const ACCOUNT_SCOPE = 'global'
const PENDING_TTL_MS = 10 * 60_000
const MAX_FAILURES = 8
const FAILURE_WINDOW_MS = 15 * 60_000
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export interface AccountActor { userId: string, email: string, teamId: string, role: string }

type Result<T = object> = ({ ok: true } & T) | { ok: false, status: number, error: string }

function toBase32(bytes: Buffer): string {
  let bits = ''
  for (const byte of bytes)
    bits += byte.toString(2).padStart(8, '0')
  return (bits.match(/.{1,5}/g) ?? []).map(chunk => BASE32[Number.parseInt(chunk.padEnd(5, '0'), 2)]).join('')
}

function audit(actor: AccountActor, action: string): void {
  recordAuditLog({ teamId: actor.teamId, actor: actor.email, role: actor.role as 'viewer', action, targetType: 'user', targetId: actor.userId, metadata: {} })
}

export function isTotpEnabled(userId: string): boolean {
  return Boolean(findAppUserById(userId)?.totpSecretEncrypted)
}

/** Starts setting up an authenticator app. Nothing changes until a code from it is confirmed. */
export function beginTotpEnrollment(actor: AccountActor): Result<{ secret: string, otpauthUrl: string }> {
  if (isTotpEnabled(actor.userId))
    return { ok: false, status: 409, error: 'Two-factor authentication is already on. Turn it off first to use another app.' }
  const secret = crypto.randomBytes(20)
  setOverride('totp_pending', actor.userId, encryptString(JSON.stringify({ hex: secret.toString('hex'), expiresAt: Date.now() + PENDING_TTL_MS })), ACCOUNT_SCOPE)
  const base32 = toBase32(secret)
  const label = encodeURIComponent(`InfraHQ:${actor.email}`)
  return { ok: true, secret: base32, otpauthUrl: `otpauth://totp/${label}?secret=${base32}&issuer=InfraHQ&algorithm=SHA1&digits=6&period=30` }
}

/** Turns two-factor authentication on and returns the recovery codes, which are shown this once. */
export function confirmTotpEnrollment(actor: AccountActor, code: string): Result<{ recoveryCodes: string[] }> {
  const raw = getOverrideValue('totp_pending', actor.userId, ACCOUNT_SCOPE)
  const pending = raw ? JSON.parse(decryptString(raw)) as { hex: string, expiresAt: number } : null
  if (!pending || pending.expiresAt < Date.now())
    return { ok: false, status: 410, error: 'This setup has expired. Start again.' }
  const counter = matchTotp(pending.hex, code)
  if (counter === null)
    return { ok: false, status: 401, error: 'That code is not right. Check the time on your phone and try the next one.' }

  updateAppUserSecurity(actor.userId, { totpSecretEncrypted: encryptString(pending.hex) })
  deleteOverride('totp_pending', actor.userId, ACCOUNT_SCOPE)
  setOverride('totp_last_counter', actor.userId, String(counter), ACCOUNT_SCOPE)
  const recoveryCodes = Array.from({ length: 10 }, () => crypto.randomBytes(5).toString('hex').replace(/^(.{5})/, '$1-'))
  setOverride('recovery_codes', actor.userId, JSON.stringify(recoveryCodes.map(hashApiToken)), ACCOUNT_SCOPE)
  audit(actor, 'auth.totp.enabled')
  return { ok: true, recoveryCodes }
}

export function disableTotp(actor: AccountActor, code: string): Result {
  const check = verifySecondFactor(actor.userId, code)
  if (!check.ok)
    return check
  updateAppUserSecurity(actor.userId, { totpSecretEncrypted: null })
  for (const namespace of ['totp_last_counter', 'recovery_codes', 'totp_failures'])
    deleteOverride(namespace, actor.userId, ACCOUNT_SCOPE)
  audit(actor, 'auth.totp.disabled')
  return { ok: true }
}

/** Accepts the current code from the authenticator app, or a recovery code. Each works once. */
export function verifySecondFactor(userId: string, input: string): Result {
  const encrypted = findAppUserById(userId)?.totpSecretEncrypted
  if (!encrypted)
    return { ok: false, status: 409, error: 'Two-factor authentication is not on for this account.' }

  const failures = readFailures(userId)
  if (failures.length >= MAX_FAILURES)
    return { ok: false, status: 429, error: 'Too many wrong codes. Wait 15 minutes and try again.' }

  const counter = matchTotp(decryptString(encrypted), input)
  const lastCounter = Number(getOverrideValue('totp_last_counter', userId, ACCOUNT_SCOPE) ?? -1)
  if (counter !== null && counter > lastCounter) {
    setOverride('totp_last_counter', userId, String(counter), ACCOUNT_SCOPE)
    deleteOverride('totp_failures', userId, ACCOUNT_SCOPE)
    return { ok: true }
  }
  if (consumeRecoveryCode(userId, input)) {
    deleteOverride('totp_failures', userId, ACCOUNT_SCOPE)
    return { ok: true }
  }

  setOverride('totp_failures', userId, JSON.stringify([...failures, Date.now()]), ACCOUNT_SCOPE)
  return { ok: false, status: 401, error: counter === null ? 'That code is not right.' : 'That code was already used. Wait for the next one.' }
}

function readFailures(userId: string): number[] {
  const raw = getOverrideValue('totp_failures', userId, ACCOUNT_SCOPE)
  return raw ? (JSON.parse(raw) as number[]).filter(at => at > Date.now() - FAILURE_WINDOW_MS) : []
}

function consumeRecoveryCode(userId: string, input: string): boolean {
  const raw = getOverrideValue('recovery_codes', userId, ACCOUNT_SCOPE)
  if (!raw)
    return false
  const hashes = JSON.parse(raw) as string[]
  const rest = hashes.filter(hash => hash !== hashApiToken(input.trim().toLowerCase()))
  if (rest.length === hashes.length)
    return false
  setOverride('recovery_codes', userId, JSON.stringify(rest), ACCOUNT_SCOPE)
  return true
}

/** The time step a code belongs to, or null when it is not a code for this secret right now. */
function matchTotp(secretHex: string, input: string): number | null {
  const code = input.replace(/\s+/g, '')
  if (!/^\d{6}$/.test(code))
    return null
  const step = Math.floor(Date.now() / 30_000)
  for (const offset of [-1, 0, 1]) {
    const expected = computeTotpCode(Buffer.from(secretHex, 'hex'), offset)
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(code)))
      return step + offset
  }
  return null
}
