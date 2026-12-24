import { decryptSecretJson } from '../Support/crypto'
import type { StoredAccountRecord } from '../Support/state-store'
import { listStoredAccounts } from '../Support/state-store'

export interface AwsKeys { accessKeyId: string, secretAccessKey: string, sessionToken?: string }

export type CloudAccess =
  | { provider: 'aws', kind: 'keys', keys: AwsKeys }
  | { provider: 'aws', kind: 'profile', profile: string }
  | { provider: 'gcp', kind: 'service-account', credentials: Record<string, unknown> }
  | { provider: 'gcp', kind: 'gcloud-cli', projectId?: string }
  | { provider: 'hetzner', kind: 'token', token: string }

export type CloudAccessResult = { ok: true, access: CloudAccess } | { ok: false, error: string }

/**
 * Reads an AWS key pair from what the accounts form accepts:
 * `ACCESS_KEY_ID:SECRET[:SESSION_TOKEN]`, or JSON with the same three fields.
 */
export function parseAwsKeys(raw: string): AwsKeys | null {
  const value = raw.trim()
  if (value.startsWith('{')) {
    try {
      const json = JSON.parse(value) as Record<string, unknown>
      const accessKeyId = String(json.accessKeyId ?? json.AccessKeyId ?? '').trim()
      const secretAccessKey = String(json.secretAccessKey ?? json.SecretAccessKey ?? '').trim()
      const sessionToken = String(json.sessionToken ?? json.SessionToken ?? '').trim()
      if (!accessKeyId || !secretAccessKey)
        return null
      return { accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) }
    }
    catch {
      return null
    }
  }
  const match = value.match(/^((?:AKIA|ASIA)[0-9A-Z]{16})[:\s]+([A-Za-z0-9/+=]{40})(?:[:\s]+(\S+))?$/)
  if (!match)
    return null
  return { accessKeyId: match[1]!, secretAccessKey: match[2]!, ...(match[3] ? { sessionToken: match[3] } : {}) }
}

/** Accounts the demo workspace shows have this in place of a sealed credential. */
export function hasStoredCredential(account: Pick<StoredAccountRecord, 'encryptedCreds'>): boolean {
  return Boolean(account.encryptedCreds) && account.encryptedCreds !== 'v1.vault'
}

/**
 * Opens a stored account's credential. An account that cannot be used says why,
 * so that nobody falls back to a different identity without being told.
 */
export function readCloudAccess(account: Pick<StoredAccountRecord, 'provider' | 'label' | 'encryptedCreds'>): CloudAccessResult {
  if (!hasStoredCredential(account))
    return { ok: false, error: `Account "${account.label}" has no stored credential.` }

  let secret: { credential?: string, token?: string, profile?: string, projectId?: string }
  try {
    secret = decryptSecretJson(account.encryptedCreds)
  }
  catch {
    return { ok: false, error: `The credential of account "${account.label}" cannot be decrypted with the current APP_KEY.` }
  }

  const credential = String(secret.credential || secret.token || '').trim()
  if (account.provider === 'hetzner') {
    return credential && credential !== 'read-only-placeholder'
      ? { ok: true, access: { provider: 'hetzner', kind: 'token', token: credential } }
      : { ok: false, error: `Account "${account.label}" has an empty Hetzner token.` }
  }

  if (account.provider === 'aws') {
    const profile = secret.profile || (credential.startsWith('profile:') ? credential.slice(8).trim() : '')
    if (profile)
      return { ok: true, access: { provider: 'aws', kind: 'profile', profile } }
    const keys = parseAwsKeys(credential)
    if (keys)
      return { ok: true, access: { provider: 'aws', kind: 'keys', keys } }
    if (credential.startsWith('arn:'))
      return { ok: false, error: `Account "${account.label}" uses an IAM role ARN, which InfraHQ cannot assume yet. Reconnect it with an access key and secret.` }
    return { ok: false, error: `Account "${account.label}" has no secret access key. Reconnect it as ACCESS_KEY_ID:SECRET_ACCESS_KEY.` }
  }

  if (account.provider === 'gcp') {
    if (credential.startsWith('gcloud-cli:'))
      return { ok: true, access: { provider: 'gcp', kind: 'gcloud-cli', projectId: credential.slice(11).trim() || secret.projectId } }
    try {
      return { ok: true, access: { provider: 'gcp', kind: 'service-account', credentials: JSON.parse(credential) } }
    }
    catch {
      return { ok: false, error: `Account "${account.label}" has no valid service account key.` }
    }
  }

  return { ok: false, error: `Provider "${account.provider}" has no live integration.` }
}

/**
 * The credential of one of the team's own accounts: the one named, or its only
 * one for the provider. The host's own keys are never used in its place.
 */
export function teamCloudAccess<P extends CloudAccess['provider']>(teamId: string, provider: P, accountId?: string):
  { ok: true, access: Extract<CloudAccess, { provider: P }> } | { ok: false, error: string } {
  const accounts = listStoredAccounts(teamId).filter(a => a.provider === provider && hasStoredCredential(a))
  const account = accountId ? accounts.find(a => a.id === accountId) : accounts[0]
  if (!account)
    return { ok: false, error: accountId ? 'Account not found.' : `Connect a ${provider} account first.` }
  if (!accountId && accounts.length > 1)
    return { ok: false, error: `This workspace has ${accounts.length} ${provider} accounts. Name one with accountId.` }
  return readCloudAccess(account) as ReturnType<typeof teamCloudAccess<P>>
}
