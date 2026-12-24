import { BlockList, isIP } from 'node:net'
import { clientAddress } from '@stacksjs/router'

/**
 * The address a request came from.
 *
 * A forwarding header counts only when a proxy from `config/security.ts`
 * delivered it. Anyone can send the header, so reading it directly would let a
 * caller pick their own address.
 */
export function requestIp(request: any): string {
  const real = typeof request?.headers?.get === 'function' && typeof request.url === 'string'
  // Only code in this process can hand over anything but a real request.
  return clientAddress(real ? request : new Request('http://localhost', { headers: request?.headers ?? {} })) ?? ''
}

function family(address: string): 'ipv4' | 'ipv6' {
  return isIP(address) === 6 ? 'ipv6' : 'ipv4'
}

export function isValidCidr(entry: string): boolean {
  const [address = '', prefix, ...rest] = entry.trim().split('/')
  const version = isIP(address)
  if (!version || rest.length)
    return false
  return prefix === undefined || (/^\d{1,3}$/.test(prefix) && Number(prefix) <= (version === 6 ? 128 : 32))
}

/** Whether an address is one of these addresses or inside one of these ranges. An unreadable entry matches nothing. */
export function ipInRanges(ip: string, ranges: readonly string[]): boolean {
  const address = ip.trim().replace(/^::ffff:(?=\d+\.)/i, '')
  if (!isIP(address))
    return false
  const list = new BlockList()
  for (const range of ranges) {
    if (!isValidCidr(range))
      continue
    const [base = '', prefix] = range.trim().split('/')
    if (prefix === undefined)
      list.addAddress(base, family(base))
    else
      list.addSubnet(base, Number(prefix), family(base))
  }
  return list.check(address, family(address))
}
