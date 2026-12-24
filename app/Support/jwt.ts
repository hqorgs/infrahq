/** Checks tokens that somebody else signed, with the keys they publish. */
import type { KeyObject } from 'node:crypto'
import { createPublicKey, verify } from 'node:crypto'

export type Claims = Record<string, unknown>
type Jwk = Record<string, any>

const CLOCK_SKEW_SEC = 60
const ALGORITHMS: Record<string, { kty: string, hash: string, dsaEncoding?: 'ieee-p1363' }> = {
  RS256: { kty: 'RSA', hash: 'RSA-SHA256' },
  ES256: { kty: 'EC', hash: 'SHA256', dsaEncoding: 'ieee-p1363' },
}

/** Published signing keys, kept for an hour and asked for again when an unknown one turns up. */
export class KeyCache {
  private readonly known = new Map<string, { keys: Jwk[], at: number }>()

  constructor(private readonly load: (url: string) => Promise<Response>) {}

  clear(): void {
    this.known.clear()
  }

  async find(url: string, kid: string): Promise<Jwk | undefined> {
    // A provider with one key may leave out its name.
    const pick = (keys: Jwk[] = []) => kid ? keys.find(key => key.kid === kid) : keys.length === 1 ? keys[0] : undefined
    const cached = this.known.get(url)
    const known = pick(cached?.keys)
    const age = Date.now() - (cached?.at ?? 0)
    // An unknown key may be a new one, but asking again for each made-up one would let anybody flood the provider.
    if ((known && age < 3_600_000) || (cached && !known && age < 60_000))
      return known
    const res = await this.load(url).catch(() => null)
    const keys = res?.ok ? (await res.json().catch(() => null) as any)?.keys : null
    if (!Array.isArray(keys))
      return known
    this.known.set(url, { keys, at: Date.now() })
    return pick(keys)
  }
}

export interface ReadToken { header: Claims, claims: Claims, signed: string, signature: Buffer }

/** Takes a token apart. Nothing in it is to be believed until `checkToken` has passed. */
export function readToken(jwt: string): ReadToken | null {
  const [head, body, signature, ...rest] = jwt.trim().split('.')
  try {
    if (!signature || rest.length)
      return null
    const header = JSON.parse(Buffer.from(head!, 'base64url').toString('utf8'))
    const claims = JSON.parse(Buffer.from(body!, 'base64url').toString('utf8'))
    return header && claims ? { header, claims, signed: `${head}.${body}`, signature: Buffer.from(signature, 'base64url') } : null
  }
  catch {
    return null
  }
}

/** Checks the signature, the time and who the token is for. Returns what is wrong, or null. */
export async function checkToken(token: ReadToken, options: { keys: KeyCache, keysUrl: string, audience: string, algorithms: string[] }): Promise<string | null> {
  const name = String(token.header.alg ?? '')
  const algorithm = options.algorithms.includes(name) ? ALGORITHMS[name] : undefined
  if (!algorithm)
    return `The token is not signed with ${options.algorithms.join(' or ')}.`
  const key = await options.keys.find(options.keysUrl, String(token.header.kid ?? ''))
  if (!key || key.kty !== algorithm.kty)
    return 'The key that signed the token is not one the issuer publishes.'
  let publicKey: KeyObject
  try {
    publicKey = createPublicKey({ key: key as any, format: 'jwk' })
  }
  catch {
    return 'The issuer publishes a key that cannot be read.'
  }
  if (!verify(algorithm.hash, Buffer.from(token.signed), { key: publicKey, dsaEncoding: algorithm.dsaEncoding }, token.signature))
    return 'The signature does not match the token.'
  const now = Date.now() / 1000
  if (!(Number(token.claims.exp) > now - CLOCK_SKEW_SEC))
    return 'The token has expired.'
  if (token.claims.nbf !== undefined && !(Number(token.claims.nbf) <= now + CLOCK_SKEW_SEC))
    return 'The token is not valid yet.'
  if (![token.claims.aud].flat().includes(options.audience))
    return `The token is not meant for ${options.audience}.`
  return null
}
