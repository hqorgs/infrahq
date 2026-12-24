import type { DnsLookupFn, FetchLike } from '../../app/Support/crypto'
import { afterEach, describe, expect, test } from 'bun:test'
import { safeExternalFetch } from '../../app/Support/crypto'

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

const resolvesTo = (...answers: string[]): DnsLookupFn => async () => [{ address: answers.length > 1 ? answers.shift()! : answers[0]!, family: 4 }] as any

describe('requests to an address someone else chose', () => {
  test('go to the address that was checked, whatever the name answers next', async () => {
    const seen: Array<{ url: string, host: string | null, serverName: string }> = []
    globalThis.fetch = (async (url: string, init: any) => {
      seen.push({ url, host: new Headers(init.headers).get('host'), serverName: init.tls?.serverName })
      return new Response('ok')
    }) as unknown as typeof fetch
    await safeExternalFetch('https://hooks.example.com/in?x=1', {}, { lookupFn: resolvesTo('93.184.216.34', '169.254.169.254') })
    expect(seen).toEqual([{ url: 'https://93.184.216.34/in?x=1', host: 'hooks.example.com', serverName: 'hooks.example.com' }])
  })

  test('are refused when the name leads to a private address, also after a redirect', async () => {
    globalThis.fetch = (async () => new Response(null, { status: 302, headers: { location: 'https://inside.example.com/' } })) as unknown as typeof fetch
    expect(safeExternalFetch('https://a.example.com/', {}, { lookupFn: resolvesTo('10.0.0.1') })).rejects.toThrow('private')
    expect(safeExternalFetch('https://a.example.com/', {}, { lookupFn: resolvesTo('93.184.216.34', '127.0.0.1') })).rejects.toThrow('private')
  })

  test('do not carry credentials to another host', async () => {
    const sent: Array<string | null> = []
    const fetchImpl: FetchLike = async (url, init) => {
      sent.push(new Headers(init?.headers).get('authorization'))
      const next = ['https://a.example.com/two', 'https://b.example.com/'][sent.length - 1]
      return next ? new Response(null, { status: 302, headers: { location: next } }) : new Response(String(url))
    }
    await safeExternalFetch('https://a.example.com/one', { headers: { authorization: 'Bearer s' } }, { fetchImpl, skipDnsInCustomFetch: true })
    expect(sent).toEqual(['Bearer s', 'Bearer s', null])
  })
})
