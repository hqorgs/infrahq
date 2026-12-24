import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { apiAction, apiFetch, safeNextPage } from '../resources/functions/api'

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

describe('apiAction', () => {
  const answers = (...replies: Array<() => Response>) => {
    let i = 0
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      return replies[Math.min(i++, replies.length - 1)]!()
    }) as unknown as typeof fetch
  }

  it('never takes a refusal for a success', async () => {
    answers(() => Response.json({ ok: false, error: 'Not allowed' }))
    expect(await apiAction('/api/x')).toMatchObject({ ok: false, error: 'Not allowed' })
    answers(() => Response.json({ message: 'Name is taken' }, { status: 422 }))
    expect(await apiAction('/api/x')).toMatchObject({ ok: false, status: 422, error: 'Name is taken' })
    answers(() => new Response('<h1>Bad gateway</h1>', { status: 502 }))
    expect(await apiAction('/api/x')).toMatchObject({ ok: false, error: expect.stringContaining('502') })
    answers(() => { throw new TypeError('offline') })
    expect(await apiAction('/api/x')).toMatchObject({ ok: false, status: 0 })
  })

  it('sends JSON and hands back what came', async () => {
    answers(() => Response.json({ ok: true, id: 'srv-1' }))
    expect(await apiAction('/api/servers', { body: { name: 'web' } })).toEqual({ ok: true, status: 200, body: { ok: true, id: 'srv-1' }, error: '' })
    expect(calls[0]!.init).toMatchObject({ method: 'POST', body: '{"name":"web"}' })
    expect(header(0, 'content-type')).toBe('application/json')
  })

  it('asks who is there when the API wants proof, then tries once more', async () => {
    const needed = () => Response.json({ ok: false, stepUpRequired: true, error: 'Confirm it is you' }, { status: 403 })
    answers(needed, () => Response.json({ ok: true }))
    expect(await apiAction('/api/x')).toMatchObject({ ok: false, status: 403 })

    for (const confirmed of [true, false]) {
      const layout = (event: Event) => {
        event.preventDefault()
        ;(event as CustomEvent).detail.resolve(confirmed)
      }
      globalThis.addEventListener('ihq:confirm-identity', layout)
      answers(needed, () => Response.json({ ok: true }))
      calls = []
      expect((await apiAction('/api/x')).ok).toBe(confirmed)
      expect(calls).toHaveLength(confirmed ? 2 : 1)
      globalThis.removeEventListener('ihq:confirm-identity', layout)
    }
  })
})

describe('safeNextPage', () => {
  it('stays on this site', () => {
    expect(safeNextPage('/dashboard/audit?tab=keys#top')).toBe('/dashboard/audit?tab=keys#top')
    for (const next of [null, '', 'https://evil.example', '//evil.example', '/\\\\evil.example', '/\\evil.example', 'javascript:alert(1)', '/auth/login', '/.//evil.example', '/\t/evil.example'])
      expect(safeNextPage(next)).toBe('/dashboard')
  })
})
