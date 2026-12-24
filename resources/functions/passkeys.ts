/** Passkeys in the browser: the API hands out a challenge, the device signs it. */
import {
  authenticationCredentialToJSON,
  browserSupportsWebAuthn,
  registrationCredentialToJSON,
  startAuthentication,
  startRegistration,
} from '@stacksjs/ts-auth/passkeys-browser'
import { type ApiAnswer, apiAction } from './api'

const refused = (error: string): ApiAnswer => ({ ok: false, status: 0, body: {}, error })
const UNSUPPORTED = 'This browser cannot use passkeys.'
const CLOSED = 'No passkey was used.'

export async function signInWithPasskey(extra: { inviteToken?: string } = {}): Promise<ApiAnswer> {
  if (!browserSupportsWebAuthn())
    return refused(UNSUPPORTED)
  const start = await apiAction('/api/auth/passkey/challenge')
  if (!start.ok)
    return start
  try {
    const credential = await startAuthentication(start.body.data.options)
    return await apiAction('/api/auth/passkey/login', { body: { challengeId: start.body.data.challengeId, credential: authenticationCredentialToJSON(credential), ...extra } })
  }
  catch {
    return refused(CLOSED)
  }
}

export async function addPasskey(label: string, proof: { password?: string, code?: string }): Promise<ApiAnswer> {
  if (!browserSupportsWebAuthn())
    return refused(UNSUPPORTED)
  const start = await apiAction('/api/auth/passkeys/setup', { body: proof })
  if (!start.ok)
    return start
  try {
    const credential = await startRegistration(start.body.data.options)
    return await apiAction('/api/auth/passkeys', { body: { challengeId: start.body.data.challengeId, credential: registrationCredentialToJSON(credential), label } })
  }
  catch {
    return refused('No passkey was added.')
  }
}
