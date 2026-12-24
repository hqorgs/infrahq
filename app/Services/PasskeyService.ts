import * as crypto from 'node:crypto'
import process from 'node:process'
import {
  authenticationCredentialFromJSON,
  authenticationOptionsToJSON,
  decodeBase64URL,
  encodeBase64URL,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  registrationCredentialFromJSON,
  registrationOptionsToJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@stacksjs/ts-auth'
import type { AuthenticationCredentialJSON, RegistrationCredentialJSON } from '@stacksjs/ts-auth'
import type { AccountActor } from './AccountSecurityService'
import { generateId } from '../Support/crypto'
import { deleteOverride, getOverrideMap, getOverrideValue, recordAuditLog, setOverride } from '../Support/state-store'

const ACCOUNT_SCOPE = 'global'
const CHALLENGE_TTL_MS = 5 * 60_000

interface StoredPasskey {
  userId: string
  publicKey: string
  counter: number
  label: string
  createdAt: string
}

interface StoredChallenge {
  challenge: string
  /** Set while adding a passkey: only this person may finish it. */
  userId?: string
  expiresAt: number
}

type Result<T = object> = ({ ok: true } & T) | { ok: false, status: number, error: string }

/** The site passkeys belong to. A browser refuses to use them anywhere else. */
export function passkeySite(): { origin: string, rpID: string } {
  const raw = (process.env.APP_URL || 'http://localhost:3000').trim()
  const { origin, hostname } = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
  return { origin, rpID: hostname }
}

function saveChallenge(challenge: Uint8Array, userId?: string): string {
  const id = generateId('pkc')
  const stored: StoredChallenge = { challenge: encodeBase64URL(challenge), userId, expiresAt: Date.now() + CHALLENGE_TTL_MS }
  setOverride('passkey_challenges', id, JSON.stringify(stored), ACCOUNT_SCOPE)
  return id
}

function takeChallenge(id: string): StoredChallenge | null {
  const raw = getOverrideValue('passkey_challenges', id, ACCOUNT_SCOPE)
  if (!raw || !deleteOverride('passkey_challenges', id, ACCOUNT_SCOPE))
    return null
  const stored = JSON.parse(raw) as StoredChallenge
  return stored.expiresAt > Date.now() ? stored : null
}

export function purgeExpiredPasskeyChallenges(nowMs = Date.now()): number {
  let purged = 0
  for (const [id, raw] of getOverrideMap('passkey_challenges', ACCOUNT_SCOPE)) {
    if ((JSON.parse(raw) as StoredChallenge).expiresAt <= nowMs && deleteOverride('passkey_challenges', id, ACCOUNT_SCOPE))
      purged++
  }
  return purged
}

export function listPasskeys(userId: string): Array<{ id: string, label: string, createdAt: string }> {
  return [...getOverrideMap('passkeys', ACCOUNT_SCOPE)]
    .map(([id, raw]) => ({ id, ...JSON.parse(raw) as StoredPasskey }))
    .filter(passkey => passkey.userId === userId)
    .map(({ id, label, createdAt }) => ({ id, label, createdAt }))
}

export function beginPasskeyRegistration(actor: AccountActor) {
  const { rpID } = passkeySite()
  const challenge = crypto.randomBytes(32)
  const options = generateRegistrationOptions({
    rpName: 'InfraHQ',
    rpID,
    userID: actor.userId,
    userName: actor.email,
    challenge,
    attestationType: 'none',
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    excludeCredentials: listPasskeys(actor.userId).map(({ id }) => ({ id, type: 'public-key' as const })),
  })
  return { challengeId: saveChallenge(challenge, actor.userId), options: registrationOptionsToJSON(options) }
}

export async function finishPasskeyRegistration(actor: AccountActor, input: { challengeId: string, credential: RegistrationCredentialJSON, label?: string }): Promise<Result<{ id: string }>> {
  const stored = takeChallenge(input.challengeId)
  if (!stored || stored.userId !== actor.userId)
    return { ok: false, status: 410, error: 'This passkey request has expired. Try again.' }
  const { origin, rpID } = passkeySite()
  const verified = await verifyRegistrationResponse(registrationCredentialFromJSON(input.credential), new Uint8Array(decodeBase64URL(stored.challenge)), origin, rpID, { requireUserVerification: true })
    .catch(() => null)
  if (!verified?.verified || !verified.registrationInfo)
    return { ok: false, status: 400, error: 'This passkey could not be verified.' }

  const { credential } = verified.registrationInfo
  const id = typeof credential.id === 'string' ? credential.id : encodeBase64URL(credential.id)
  if (getOverrideValue('passkeys', id, ACCOUNT_SCOPE))
    return { ok: false, status: 409, error: 'This passkey is already in use.' }
  const passkey: StoredPasskey = {
    userId: actor.userId,
    publicKey: encodeBase64URL(credential.publicKey),
    counter: credential.counter,
    label: (input.label || 'Passkey').trim().slice(0, 60),
    createdAt: new Date().toISOString(),
  }
  setOverride('passkeys', id, JSON.stringify(passkey), ACCOUNT_SCOPE)
  recordAuditLog({ teamId: actor.teamId, actor: actor.email, role: actor.role as 'viewer', action: 'auth.passkey.added', targetType: 'user', targetId: actor.userId, metadata: { label: passkey.label } })
  return { ok: true, id }
}

export function removePasskey(actor: AccountActor, id: string): boolean {
  if (!listPasskeys(actor.userId).some(passkey => passkey.id === id))
    return false
  recordAuditLog({ teamId: actor.teamId, actor: actor.email, role: actor.role as 'viewer', action: 'auth.passkey.removed', targetType: 'user', targetId: actor.userId, metadata: {} })
  return deleteOverride('passkeys', id, ACCOUNT_SCOPE)
}

/** Names no account, so asking tells nobody which addresses have one. */
export function beginPasskeyLogin() {
  const challenge = crypto.randomBytes(32)
  const options = generateAuthenticationOptions({ rpID: passkeySite().rpID, challenge, userVerification: 'required' })
  return { challengeId: saveChallenge(challenge), options: authenticationOptionsToJSON(options) }
}

/** The account a signed passkey answer belongs to. */
export async function verifyPasskeyLogin(input: { challengeId: string, credential: AuthenticationCredentialJSON }): Promise<Result<{ userId: string }>> {
  const refused = { ok: false as const, status: 401, error: 'This passkey was not accepted.' }
  const stored = takeChallenge(String(input.challengeId || ''))
  if (!stored || stored.userId)
    return refused
  const id = String(input.credential?.id || '')
  const raw = getOverrideValue('passkeys', id, ACCOUNT_SCOPE)
  if (!raw)
    return refused
  const passkey = JSON.parse(raw) as StoredPasskey
  const { origin, rpID } = passkeySite()
  const verified = await verifyAuthenticationResponse(authenticationCredentialFromJSON(input.credential), new Uint8Array(decodeBase64URL(stored.challenge)), origin, rpID, decodeBase64URL(passkey.publicKey), passkey.counter, { requireUserVerification: true })
    .catch(() => null)
  if (!verified?.verified)
    return refused
  setOverride('passkeys', id, JSON.stringify({ ...passkey, counter: verified.authenticationInfo?.newCounter ?? passkey.counter }), ACCOUNT_SCOPE)
  return { ok: true, userId: passkey.userId }
}
