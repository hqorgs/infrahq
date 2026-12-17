import * as crypto from 'node:crypto'

const ALGO = 'aes-256-gcm'

function deriveKey(secret?: string): Buffer {
  const raw = secret || process.env.APP_KEY || 'infrahq-dev-ephemeral-key'
  return crypto.createHash('sha256').update(raw).digest()
}

/**
 * Envelope-encrypt sensitive cloud credentials (AWS keys, GCP SA JSON, Hetzner API tokens)
 * at rest using AES-256-GCM keyed from APP_KEY.
 */
export function encryptSecretJson(payload: Record<string, unknown>, secret?: string): string {
  const key = deriveKey(secret)
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv(ALGO, key, iv)
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8')
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`
}

export function decryptSecretJson<T = Record<string, unknown>>(encoded: string, secret?: string): T {
  const parts = encoded.split('.')
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Unsupported encrypted credential envelope')
  }
  const key = deriveKey(secret)
  const iv = Buffer.from(parts[1]!, 'base64url')
  const tag = Buffer.from(parts[2]!, 'base64url')
  const ciphertext = Buffer.from(parts[3]!, 'base64url')
  const decipher = crypto.createDecipheriv(ALGO, key, iv)
  decipher.setAuthTag(tag)
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()])
  return JSON.parse(decrypted.toString('utf8')) as T
}
