/**
 * What the ported Forge SDK tests stand on: PHPUnit's assertions and the
 * SDK's own FakesHttpRequests trait, in TypeScript. The tests themselves are
 * generated (sdk-port.generated.test.ts); this file is written by hand.
 */
import { expect } from 'bun:test'
import * as F from '../../packages/sdk/src/forge'
import { php } from '../../packages/sdk/src/forge/php'

export { php }

interface Expected { method: string, uri: string, options: any, response: Response }

/** PHP has one empty array; JSON gives `[]` or `{}`. Treat them as the same thing. */
function normal(value: any, loose = false): any {
  if (value === undefined)
    return null
  if (value === null || typeof value !== 'object')
    return loose && value !== null ? String(typeof value === 'boolean' ? Number(value) : value) : value
  if (value instanceof F.Resource || value instanceof F.CursorPaginator)
    return value
  if (Array.isArray(value))
    return value.map(entry => normal(entry, loose))
  const keys = Object.keys(value)
  return keys.length ? Object.fromEntries(keys.map(key => [key, normal(value[key], loose)])) : []
}

/** PHP's parse_str: `page[size]=5` becomes { page: { size: '5' } }. */
function parseQuery(search: string): Record<string, any> {
  const query: Record<string, any> = {}
  for (const [name, value] of new URLSearchParams(search)) {
    const path = name.replace(/\]/g, '').split('[')
    let at = query
    path.slice(0, -1).forEach(part => at = at[part] ??= {})
    at[path.at(-1)!] = value
  }
  return query
}

export class SdkTestCase {
  private readonly queue: Expected[] = []
  private exception: (new (...args: any[]) => Error) | null = null

  /** A `fetch` that answers from the queue and checks each request on the way. */
  fakeHttpClient(): F.ForgeFetch {
    return async (url, init) => {
      const next = this.queue.shift()
      if (!next)
        throw new Error(`unexpected request: ${init.method} ${url}`)
      const parsed = new URL(url)
      const options: Record<string, any> = {}
      if (init.body)
        options.json = JSON.parse(init.body)
      if (parsed.search)
        options.query = parseQuery(parsed.search)
      expect(init.method).toBe(next.method)
      expect(parsed.pathname.slice(new URL(F.DEFAULT_BASE_URL).pathname.length)).toBe(next.uri)
      expect(normal(options, true)).toEqual(normal(next.options, true))
      return next.response
    }
  }

  expectRequest(method: string, uri: string, options: any, response: Response): void {
    this.queue.push({ method, uri, options, response })
  }

  response(status = 200, headers: Record<string, any> = {}, body: string | null = null): Response {
    return new Response(status === 204 || status === 304 ? null : body ?? '', {
      status,
      headers: Object.fromEntries(Object.entries(headers ?? {}).map(([name, value]) => [name, String(value)])),
    })
  }

  expectException(cls: new (...args: any[]) => Error): void {
    this.exception = cls
  }

  async run(body: () => Promise<void>): Promise<void> {
    try {
      await body()
    }
    catch (error) {
      if (this.exception && error instanceof this.exception)
        return
      throw error
    }
    if (this.exception)
      throw new Error(`expected ${this.exception.name} to be thrown`)
  }

  makePaginator(items: any[] = [], nextCursor: string | null = null, perPage: number | null = null, forge: F.Forge | null = null, uri = 'orgs/org-123/servers', cls: F.ResourceClass<any> = F.Server, organizationSlug: string | null = 'org-123'): F.CursorPaginator {
    return new F.CursorPaginator(items, nextCursor, perPage, forge ?? new F.Forge('123', this.fakeHttpClient()), uri, cls, organizationSlug)
  }

  assertSame(expected: any, actual: any): void {
    expect(normal(actual)).toEqual(normal(expected))
  }

  assertEquals(expected: any, actual: any): void {
    expect(normal(actual, true)).toEqual(normal(expected, true))
  }

  assertCount(count: number, value: any): void {
    expect(php.count(value)).toBe(count)
  }

  assertInstanceOf(cls: any, value: any): void {
    expect(value).toBeInstanceOf(cls)
  }

  assertContainsOnlyInstancesOf(cls: any, values: any): void {
    for (const value of php.values(typeof values?.items === 'function' ? values.items() : values))
      expect(value).toBeInstanceOf(cls)
  }

  assertTrue(value: any): void {
    expect(value).toBe(true)
  }

  assertFalse(value: any): void {
    expect(value).toBe(false)
  }

  assertNull(value: any): void {
    expect(value ?? null).toBeNull()
  }

  assertNotEmpty(value: any): void {
    expect(php.empty(value)).toBe(false)
  }

  assertIsArray(value: any): void {
    expect(php.isArray(value)).toBe(true)
  }

  assertIsString(value: any): void {
    expect(value).toBeString()
  }

  assertStringContainsString(needle: string, haystack: string): void {
    expect(haystack).toContain(needle)
  }

  assertStringStartsWith(prefix: string, value: string): void {
    expect(value).toStartWith(prefix)
  }

  assertArrayNotHasKey(key: string, value: any): void {
    expect(php.keyExists(key, value)).toBe(false)
  }

  fail(message = 'fail() was called'): never {
    throw new Error(message)
  }
}
