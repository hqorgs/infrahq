import * as crypto from 'node:crypto'
import { describe, expect, it } from 'bun:test'
import { signInVerifiedUser } from '../../app/Services/AuthSessionService'
import { beginPasskeyLogin, beginPasskeyRegistration, finishPasskeyRegistration, listPasskeys, removePasskey, verifyPasskeyLogin } from '../../app/Services/PasskeyService'
import { signUp, useProductionInstall } from './harness'

useProductionInstall()

type Cbor = number | string | Buffer | Map<number | string, Cbor>

function cbor(value: Cbor): Buffer {
  const head = (major: number, n: number) => n < 24 ? Buffer.from([major << 5 | n]) : n < 256 ? Buffer.from([major << 5 | 24, n]) : Buffer.from([major << 5 | 25, n >> 8, n & 255])
  if (typeof value === 'number')
    return value >= 0 ? head(0, value) : head(1, -1 - value)
  if (typeof value === 'string')
    return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)])
  if (Buffer.isBuffer(value))
    return Buffer.concat([head(2, value.length), value])
  return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])])
}

/** Answers like a security key would. */
class Authenticator {
  readonly id = crypto.randomBytes(16)
  counter = 0
  private readonly keys = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })

  private data(rpId: string, flags: number): Buffer {
    const counter = Buffer.alloc(4)
    counter.writeUInt32BE(++this.counter)
    return Buffer.concat([crypto.createHash('sha256').update(rpId).digest(), Buffer.from([flags]), counter])
  }

  private client(type: string, challenge: string, origin: string): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }))
  }

  register(challenge: string, origin = 'https://infra.example.com', rpId = 'infra.example.com') {
    const jwk = this.keys.publicKey.export({ format: 'jwk' })
    const key = cbor(new Map<number, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, 'base64url')], [-3, Buffer.from(jwk.y!, 'base64url')]]))
    const authData = Buffer.concat([this.data(rpId, 0x45), Buffer.alloc(16), Buffer.from([0, this.id.length]), this.id, key])
    const id = this.id.toString('base64url')
    return {
      id,
      rawId: id,
      type: 'public-key',
      response: {
        clientDataJSON: this.client('webauthn.create', challenge, origin).toString('base64url'),
        attestationObject: cbor(new Map<string, Cbor>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]])).toString('base64url'),
      },
    }
  }

  sign(challenge: string, origin = 'https://infra.example.com') {
    const client = this.client('webauthn.get', challenge, origin)
    const data = this.data('infra.example.com', 0x05)
    const signature = crypto.sign('sha256', Buffer.concat([data, crypto.createHash('sha256').update(client).digest()]), this.keys.privateKey)
    const id = this.id.toString('base64url')
    return { id, rawId: id, type: 'public-key', response: { clientDataJSON: client.toString('base64url'), authenticatorData: data.toString('base64url'), signature: signature.toString('base64url'), userHandle: null } }
  }
}

async function withPasskey() {
  const alice = signUp('alice@example.com')
  const device = new Authenticator()
  const start = beginPasskeyRegistration(alice.session)
  const added = await finishPasskeyRegistration(alice.session, { challengeId: start.challengeId, credential: device.register(start.options.challenge), label: 'Laptop' })
  expect(added).toMatchObject({ ok: true })
  return { alice, device }
}

describe('passkeys', () => {
  it('adds one and signs in with it', async () => {
    const { alice, device } = await withPasskey()
    expect(listPasskeys(alice.user.id)).toMatchObject([{ label: 'Laptop' }])
    const start = beginPasskeyLogin()
    const verified = await verifyPasskeyLogin({ challengeId: start.challengeId, credential: device.sign(start.options.challenge) })
    expect(verified).toEqual({ ok: true, userId: alice.user.id })
    expect(signInVerifiedUser(alice.user.id)).toMatchObject({ ok: true, teamId: alice.teamId })
  })

  it('refuses a replayed answer, another site, another key and an unknown one', async () => {
    const { device } = await withPasskey()
    const first = beginPasskeyLogin()
    const answer = device.sign(first.options.challenge)
    expect((await verifyPasskeyLogin({ challengeId: first.challengeId, credential: answer })).ok).toBe(true)
    expect((await verifyPasskeyLogin({ challengeId: first.challengeId, credential: answer })).ok).toBe(false)

    const phished = beginPasskeyLogin()
    expect((await verifyPasskeyLogin({ challengeId: phished.challengeId, credential: device.sign(phished.options.challenge, 'https://infra.example.com.evil.test') })).ok).toBe(false)

    const forged = beginPasskeyLogin()
    const other = new Authenticator().sign(forged.options.challenge)
    const id = device.id.toString('base64url')
    expect((await verifyPasskeyLogin({ challengeId: forged.challengeId, credential: { ...other, id, rawId: id } })).ok).toBe(false)

    const unknown = beginPasskeyLogin()
    expect((await verifyPasskeyLogin({ challengeId: unknown.challengeId, credential: new Authenticator().sign(unknown.options.challenge) })).ok).toBe(false)
  })

  it('lets nobody finish or remove what someone else started', async () => {
    const { alice } = await withPasskey()
    const mallory = signUp('mallory@example.com')
    const start = beginPasskeyRegistration(alice.session)
    expect((await finishPasskeyRegistration(mallory.session, { challengeId: start.challengeId, credential: new Authenticator().register(start.options.challenge) })).ok).toBe(false)
    const [passkey] = listPasskeys(alice.user.id)
    expect(removePasskey(mallory.session, passkey!.id)).toBe(false)
    expect(removePasskey(alice.session, passkey!.id)).toBe(true)
  })
})
