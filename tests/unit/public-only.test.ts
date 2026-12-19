import { expect, it } from 'bun:test'
import { servePublic } from '../../scripts/serve-public'

it('never publishes the workspace or deployment files on the public host', () => {
  for (const path of ['/app', '/dashboard', '/api', '/api/projects', '/.env', '/serve-public.ts', '/%2e%2e/.env']) {
    expect(servePublic(new Request('https://example.org' + path)).status).toBe(404)
  }
  expect(servePublic(new Request('https://example.org/', { method: 'POST' })).status).toBe(405)
})
