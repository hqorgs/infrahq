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

export interface ApiAnswer {
  ok: boolean
  status: number
  /** Whatever the API sent, or an empty object. */
  body: any
  /** Ready to show, and set whenever `ok` is false. */
  error: string
}

/** Shows a line in the corner of the screen. The dashboard layout listens for it. */
export function showToast(text: string, tone: 'success' | 'error' = 'success'): void {
  globalThis.dispatchEvent(new CustomEvent('ihq:toast', { detail: { text, tone } }))
}

/** Has the layout ask for the authenticator code or password. False when the person closes the question. */
function confirmIdentity(): Promise<boolean> {
  return new Promise((resolve) => {
    const asked = new CustomEvent('ihq:confirm-identity', { detail: { resolve }, cancelable: true })
    // The layout answers by cancelling the event; where it is missing, nobody will.
    if (globalThis.dispatchEvent(asked))
      resolve(false)
  })
}

/**
 * Asks the API to do something and says whether it did.
 *
 * It never throws and never takes a refusal for a success: a lost connection, an
 * error page and an answer with `ok: false` all come back as `ok: false` with a
 * message. When the API wants proof of who is there, it asks for it and tries once more.
 */
export async function apiAction(url: string, options: { method?: string, body?: unknown } = {}): Promise<ApiAnswer> {
  const send = async (): Promise<ApiAnswer> => {
    let res: Response
    try {
      res = await apiFetch(url, {
        method: options.method ?? 'POST',
        headers: { 'accept': 'application/json', ...(options.body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      })
    }
    catch {
      return { ok: false, status: 0, body: {}, error: 'Could not reach InfraHQ. Check your connection and try again.' }
    }
    const body = await res.json().catch(() => null) ?? {}
    const ok = res.ok && body.ok !== false
    const reason = [body.error, body.message, body.error?.message].find(text => typeof text === 'string' && text)
    return { ok, status: res.status, body, error: ok ? '' : reason ?? `InfraHQ answered with an error (${res.status}).` }
  }
  const first = await send()
  return first.body.stepUpRequired === true && await confirmIdentity() ? send() : first
}

/**
 * `apiAction` for a button: shows how it ended and returns what came back, or null when refused.
 * `done` is the line to show, or a function that makes one from the answer.
 */
export async function apiDo(url: string, options: { method?: string, body?: unknown } = {}, done?: string | ((body: any) => string)): Promise<any> {
  const res = await apiAction(url, options)
  if (!res.ok) {
    showToast(res.error, 'error')
    return null
  }
  const text = typeof done === 'function' ? done(res.body) : done
  if (text)
    showToast(text)
  return res.body
}

/** Where to go after signing in: a page of this site, and never another one. */
export function safeNextPage(next: string | null | undefined): string {
  const origin = 'https://here.invalid'
  try {
    const url = new URL(next || '/dashboard', origin)
    return next?.startsWith('/') && url.origin === origin && !url.pathname.startsWith('//') && !url.pathname.startsWith('/auth/') ? url.pathname + url.search + url.hash : '/dashboard'
  }
  catch {
    return '/dashboard'
  }
}
