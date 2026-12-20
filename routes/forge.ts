/**
 * Laravel Forge compatible API, mounted at /api/forge.
 *
 * Point a Forge client here and it works unchanged:
 *
 *   FORGE_API_BASE=https://infrahq.org/api/forge/ forge server:list
 *
 * The routes are not written out by hand. Each of the operations in the Forge
 * contract (app/Services/Compat/Forge/contract.json) is registered from the
 * contract itself, so the route table cannot fall out of step with it.
 */
import { response, route } from '@stacksjs/router'
import { forgeRoutes, pingHeartbeat } from '../app/Services/Compat/Forge'
import { forgeV1Routes } from '../app/Services/Compat/Forge/v1'

const register = {
  GET: route.get.bind(route),
  POST: route.post.bind(route),
  PUT: route.put.bind(route),
  PATCH: route.patch.bind(route),
  DELETE: route.delete.bind(route),
}

for (const { op, path, handle } of forgeRoutes())
  register[op.m](path, handle)

// The API as it was before organizations, for scripts and clients that still
// speak it: FORGE_API_URL=https://<host>/api/forge/v1
for (const { m, p, handle } of forgeV1Routes())
  register[m](`/v1${p}`, handle)

/**
 * Where a site heartbeat reports in. The URL is the credential (it is the
 * `ping_url` of a heartbeat), so the route takes no token and no session.
 */
function heartbeat(request: any) {
  const token = String(request?.params?.token ?? '')
  return pingHeartbeat(token)
    ? response.json({ ok: true })
    : response.json({ message: 'The resource you are looking for could not be found.' }, 404)
}

route.get('/heartbeats/{token}', heartbeat).rateLimit(120, 'minute')
route.post('/heartbeats/{token}', heartbeat).skipCsrf().rateLimit(120, 'minute')

// Machine-readable OpenAPI 3.1 discovery for /docs/api Playground (#1054)
route.get('/openapi.json', () => {
  const paths: Record<string, Record<string, { summary: string }>> = {}
  for (const { op, path } of forgeRoutes()) {
    const method = op.m.toLowerCase()
    paths[path] ??= {}
    paths[path]![method] = { summary: op.id || `${op.m} ${path}` }
  }
  return response.json({
    openapi: '3.1.0',
    info: { title: 'InfraHQ - Laravel Forge Compatible API (v2 + v1)', version: '2.0.0' },
    servers: [{ url: '/api/forge' }, { url: '/api/forge/v1' }],
    paths,
  })
})
