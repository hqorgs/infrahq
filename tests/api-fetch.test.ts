import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { apiFetch } from '../resources/functions/api'

const TOKEN = 'ab'.repeat(32)
const realFetch = globalThis.fetch
let calls: { url: string, init?: RequestInit }[] = []
let cookie = ''

beforeEach(() => {
  calls = []
  cookie = `theme=dark; X-CSRF-Token=${TOKEN}`
  ;(globalThis as any).document = { get cookie() { return cookie } }
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    if (url === '/api/health')
      cookie = `X-CSRF-Token=${TOKEN}`
    return new Response('{}', { status: 200 })
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
  delete (globalThis as any).document
})

function header(i: number, name: string): string | null {
  return new Headers(calls[i]!.init?.headers).get(name)
}

describe('apiFetch', () => {
  it('repeats the CSRF cookie in a header on a same-origin write', async () => {
    await apiFetch('/api/servers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    expect(header(0, 'x-csrf-token')).toBe(TOKEN)
    expect(header(0, 'content-type')).toBe('application/json')
  })

  it('leaves reads alone', async () => {
    await apiFetch('/api/overview')
    expect(calls[0]!.init?.headers).toBeUndefined()
  })

  it('never sends the token to another host', async () => {
    await apiFetch('https://api.example.com/hook', { method: 'POST' })
    await apiFetch('//evil.example.com/x', { method: 'DELETE' })
    expect(header(0, 'x-csrf-token')).toBeNull()
    expect(header(1, 'x-csrf-token')).toBeNull()
  })

  it('asks for a token first when the page has none yet', async () => {
    cookie = ''
    await apiFetch('/api/teams', { method: 'POST' })
    expect(calls.map(c => c.url)).toEqual(['/api/health', '/api/teams'])
    expect(header(1, 'x-csrf-token')).toBe(TOKEN)
  })

  it('keeps a token the caller set', async () => {
    await apiFetch('/api/teams', { method: 'PUT', headers: { 'X-CSRF-Token': 'mine' } })
    expect(header(0, 'x-csrf-token')).toBe('mine')
  })
})
