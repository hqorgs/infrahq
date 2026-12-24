import { createHmac } from 'node:crypto'

/** The six digit code of RFC 6238 for one 30 second step. */
export function computeTotpCode(secretBytes: Buffer, stepOffset = 0, nowMs = Date.now()): string {
  const counter = Math.floor(nowMs / 30_000) + stepOffset
  const buf = Buffer.alloc(8)
  buf.writeBigUInt64BE(BigInt(counter))
  const hmac = createHmac('sha1', secretBytes).update(buf).digest()
  const offset = hmac[hmac.length - 1]! & 0x0F
  return String((hmac.readUInt32BE(offset) & 0x7FFFFFFF) % 1_000_000).padStart(6, '0')
}
