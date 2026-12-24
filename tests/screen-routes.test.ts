import { beforeAll, describe, expect, it } from 'bun:test'
import { route } from '@stacksjs/router'
import { Glob } from 'bun'
import registry from '../app/Routes'

/** Calls whose method is part of what is asked, and what they send when none is named. */
const CALLS: Record<string, string> = { fetch: 'GET', apiFetch: 'GET', infraFetch: 'GET', apiAction: 'POST', apiDo: 'POST' }
const known: Array<{ method: string, pattern: RegExp }> = []

beforeAll(async () => {
  for (const [name, entry] of Object.entries(registry) as Array<[string, string | { path: string, prefix?: string }]>) {
    // The framework mounts `api` under /api whether or not its entry says so.
    const { path, prefix = name } = typeof entry === 'string' ? { path: entry } : entry
    await route.group({ prefix: prefix && !prefix.startsWith('/') ? `/${prefix}` : prefix }, async () => {
      await import(`../routes/${path}`)
    })
  }
  for (const { method, path } of route.routes as Array<{ method: string, path: string }>)
    known.push({ method, pattern: new RegExp(`^${path.replace(/(.)\/$/, '$1').replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{[^}]+\}/g, '[^/]+')}$`) })
})

/** The text of a call from its opening bracket to the one that closes it. */
function callText(source: string, open: number): string {
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '(')
      depth++
    else if (source[i] === ')' && --depth === 0)
      return source.slice(open, i)
  }
  return source.slice(open)
}

const concrete = (url: string) => url.replace(/\$\{(?:[^{}]|\{[^}]*\})*\}/g, 'x').replace(/[?#].*$/, '')

describe('the addresses screens call', () => {
  it('all exist, with the method that is used', async () => {
    const missing: string[] = []
    const files = [...new Glob('resources/{views,native,functions,components}/**/*.{stx,ts}').scanSync('.')].sort()
    for (const file of files) {
      const source = await Bun.file(file).text()
      const line = (index: number) => source.slice(0, index).split('\n').length
      for (const match of source.matchAll(/\b(fetch|apiFetch|infraFetch|apiAction|apiDo)\(\s*(?:\w+(?:\(\))?,\s*)?(?:'(\/api\/[^']+)'|`(\/api\/[^`]+)`)/g)) {
        const url = concrete(match[2] ?? match[3]!)
        // The desktop app answers these itself (app/Desktop/Agent.ts).
        if (url.startsWith('/api/desktop/'))
          continue
        const text = callText(source, match.index + match[1]!.length)
        const method = /method:\s*'(\w+)'/.exec(text)?.[1] ?? CALLS[match[1]!]!
        if (!known.some(r => r.method === method && r.pattern.test(url)))
          missing.push(`${file}:${line(match.index)} ${method} ${url}`)
      }
      for (const match of source.matchAll(/\bhref="(\/api\/[^"{]+)"/g)) {
        const url = concrete(match[1]!)
        if (!known.some(r => r.method === 'GET' && r.pattern.test(url)))
          missing.push(`${file}:${line(match.index)} link ${url}`)
      }
    }
    expect(known.length).toBeGreaterThan(300)
    expect([...new Set(missing)]).toEqual([])
  })
})
