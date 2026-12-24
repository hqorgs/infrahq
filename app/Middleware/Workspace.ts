import { Middleware } from '@stacksjs/router'
import { readRequestHeader, resolveAuthContext } from '../Support/team-permissions'

/** Lets a page render only for a signed-in workspace member, and sends everyone else to sign in. */
export default new Middleware({
  name: 'workspace',
  priority: 1,
  async handle(request: any) {
    if (resolveAuthContext({ headers: { cookie: readRequestHeader(request, 'cookie') } }))
      return
    const { pathname, search } = new URL(request.url)
    throw new Response(null, {
      status: 302,
      headers: { 'location': `/auth/login?next=${encodeURIComponent(pathname + search)}`, 'cache-control': 'no-store' },
    })
  },
})
