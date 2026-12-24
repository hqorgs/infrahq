/** What every route file needs to read a request and answer it. */
import type { AuthContext, InfraPermission } from './team-permissions'
import { authorizeRequest } from './team-permissions'

export function readBody(request: any): Record<string, any> {
  if (typeof request?.all === 'function')
    return request.all() as Record<string, any>
  if (request?.jsonBody && typeof request.jsonBody === 'object')
    return request.jsonBody as Record<string, any>
  return {}
}

/** The body as it was sent, which is what a signature was made over. */
export async function readRawBody(request: any): Promise<string> {
  if (typeof request?.rawBody === 'string')
    return request.rawBody
  if (typeof request?.text === 'function') {
    try {
      return await request.text()
    }
    catch {
      // The body was read before; what was parsed from it is all that is left.
    }
  }
  return JSON.stringify(readBody(request))
}

export function readParam(request: any, key: string): string {
  return decodeURIComponent(String(request?.param?.(key) || request?.params?.[key] || ''))
}

export function jsonStatus(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  })
}

/** Who is asking, or the answer to send when they may not. */
export function guard(request: any, permission: InfraPermission): { denied: Response, ctx: null } | { denied: null, ctx: AuthContext } {
  const auth = authorizeRequest(request, permission)
  return auth.ok
    ? { denied: null, ctx: auth.ctx }
    : { denied: jsonStatus({ ok: false, error: auth.error }, auth.status), ctx: null }
}

/** Tells the browser to ask for the authenticator code and try again. */
export function stepUpNeeded(): Response {
  return jsonStatus({ ok: false, stepUpRequired: true, error: 'Confirm it is you with your authenticator code first.' }, 403)
}
