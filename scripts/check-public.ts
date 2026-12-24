import { strict as assert } from 'node:assert'
import { join } from 'node:path'
import { site } from '../resources/data/site'

const dir = join(import.meta.dir, '../storage/framework/runtime/public-release')
const entry = await import(join(dir, 'serve-public.ts'))
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: entry.servePublic })
try {
  for (const path of ['/', '/pricing', '/pricing/', '/site.css', '/map.svg', '/spend.svg', '/telemetry.svg', '/sankey.svg', '/favicon.svg', '/og-image.svg', '/robots.txt', '/install.sh']) {
    const res = await fetch(new URL(path, server.url))
    assert.equal(res.status, 200, path)
    const body = await res.text()
    assert(body.length > 0)
    if (res.headers.get('content-type')?.includes('text/html')) {
      assert(body.includes(site.name))
      assert(body.includes('buddy hq:connect'))
      assert(body.includes('https://hqorgs.com/?infrahq=pro#bundle'))
      assert(!body.includes('style="'), `${path} must not use inline styles under strict CSP`)
    }
  }
  const plans = await (await fetch(new URL('/api/plans', server.url))).json()
  assert.equal(plans.product, site.name)
  assert.equal(plans.preview, true)
  assert.equal(plans.currency, 'usd')
  assert(plans.plans.some((plan: { monthlyCents: number }) => plan.monthlyCents === 0))
  assert(plans.plans.some((plan: { monthlyCents: number }) => plan.monthlyCents > 0))
  for (const path of ['/dashboard', '/api/projects', '/api/users', '/.env', '/serve-public.ts'])
    assert.equal((await fetch(new URL(path, server.url))).status, 404, path)
}
finally {
  server.stop(true)
}
