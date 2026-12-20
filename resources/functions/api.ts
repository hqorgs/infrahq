/**
 * `fetch` for the dashboard's calls to its own API.
 *
 * The router guards every POST, PUT, PATCH and DELETE with a double-submit
 * check: it plants a readable `X-CSRF-Token` cookie and refuses an unsafe
 * request that does not repeat it in a header. A plain `fetch` never repeats
 * it, so those requests answered 403 "CSRF token mismatch". This repeats it
 * for same-origin requests only, the way stx's `useFetch` does, so the token
 * never leaves for another host and the routes keep their CSRF protection.
 */

const CSRF_COOKIE = 'X-CSRF-Token'
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

let priming: Promise<unknown> | null = null

function csrfCookie(): string {
  const cookies: string = (globalThis as { document?: { cookie?: string } }).document?.cookie ?? ''
  for (const part of cookies.split(';')) {
    const eq = part.indexOf('=')
    if (eq > 0 && part.slice(0, eq).trim() === CSRF_COOKIE)
      return decodeURIComponent(part.slice(eq + 1).trim())
  }
  return ''
}

function isSameOrigin(url: string): boolean {
  return url.startsWith('/') && !url.startsWith('//')
}

export async function apiFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? 'GET').toUpperCase()
  if (SAFE_METHODS.has(method) || !isSameOrigin(url))
    return fetch(url, init)

  // The router plants the cookie on any JSON answer, so a page that has not
  // made one yet asks for the cheapest before its first write.
  if (!csrfCookie()) {
    priming ??= fetch('/api/health', { credentials: 'same-origin' }).catch(() => null).finally(() => { priming = null })
    await priming
  }

  const token = csrfCookie()
  if (!token)
    return fetch(url, { credentials: 'same-origin', ...init })

  const headers = new Headers(init.headers)
  if (!headers.has(CSRF_COOKIE))
    headers.set(CSRF_COOKIE, token)
  return fetch(url, { credentials: 'same-origin', ...init, headers })
}
