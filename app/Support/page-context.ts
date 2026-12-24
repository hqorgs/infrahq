import { type AuthContext, type InfraPermission, resolveAuthContext, roleCan } from './team-permissions'

interface PageRequest {
  cookies: () => Record<string, string>
}

/** The signed-in actor of the page being rendered, or null for a visitor. */
export function resolvePageAuth(cookies: Record<string, string>): AuthContext | null {
  const cookie = Object.entries(cookies).map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('; ')
  return resolveAuthContext({ headers: { cookie } })
}

/**
 * The workspace a dashboard page may show.
 *
 * Pages are rendered on the server, so what they read is sent whether or not
 * the browser may call the API for it. They read it for this team and no other.
 * The `workspace` page middleware has already turned visitors away; a page that
 * forgot to ask for it fails here instead of showing someone's data. `can` is for
 * data only some roles may see, by the same rules the API goes by.
 */
export function pageWorkspace(request: PageRequest | undefined = (globalThis as { requestContext?: PageRequest }).requestContext): AuthContext & { can: (permission: InfraPermission) => boolean } {
  const auth = resolvePageAuth(request?.cookies() ?? {})
  if (!auth)
    throw new Error('This page needs a signed-in workspace.')
  return { ...auth, can: permission => roleCan(auth.role, permission) }
}
