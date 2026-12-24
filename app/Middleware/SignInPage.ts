import { Middleware } from '@stacksjs/router'

/**
 * Sends people from the framework's own account pages to ours.
 *
 * Those pages come with Stacks and keep accounts in a table of their own, so
 * whoever signed up there could not sign in to a workspace.
 */
export default new Middleware({
  name: 'sign-in-page',
  priority: 1,
  async handle(request: any) {
    const { pathname, search } = new URL(request.url)
    const page = pathname.startsWith('/register') ? '/auth/register' : pathname.startsWith('/forgot-password') ? '/auth/forgot' : '/auth/login'
    throw new Response(null, { status: 302, headers: { 'location': page + search, 'cache-control': 'no-store' } })
  },
})
