/**
 * Times the Forge-compatible API's hot paths, in process and through the
 * real router, so a change to the engine can be measured before and after.
 *
 *   bun scripts/forge-bench.ts [requests per case, default 2000]
 *
 * The rate limiter is off unless BENCH_RATE_LIMIT gives a per-minute limit,
 * which shows what the limiter itself costs on each request.
 */
import infrahqConfig from '../config/infrahq'
import { bootForgeApi, forge, makeServer, makeSite, org, shutdownForgeApi } from '../tests/forge/harness'

const rounds = Number(process.argv[2]) || 2000

await bootForgeApi('bench')
if (process.env.BENCH_RATE_LIMIT)
  (infrahqConfig.forge as { rateLimitPerMinute: number }).rateLimitPerMinute = Number(process.env.BENCH_RATE_LIMIT)
const serverId = await makeServer('bench-web')
for (let index = 0; index < 60; index++)
  await makeServer(`bench-${String(index).padStart(3, '0')}`)
const siteId = await makeSite(serverId, 'bench.example.com')
for (let index = 0; index < 40; index++)
  await makeSite(serverId, `bench-${index}.example.com`)
for (let index = 0; index < 30; index++)
  await forge('POST', org(`/servers/${serverId}/sites/${siteId}/deployments`))

/** A write that leaves nothing behind, so the table is the same size on every round. */
const ruleRoundTrip = async (): Promise<void> => {
  await forge('POST', org(`/servers/${serverId}/firewall-rules`), { name: 'bench', port: '8080', type: 'allow' })
  const rules = await forge('GET', org(`/servers/${serverId}/firewall-rules?filter[name]=bench`))
  await forge('DELETE', org(`/servers/${serverId}/firewall-rules/${rules.data[0].id}`))
}

const cases: Array<[string, string | (() => Promise<void>), string?, unknown?]> = [
  ['one server', 'GET', org(`/servers/${serverId}`)],
  ['30 servers', 'GET', org('/servers')],
  ['30 servers + tags', 'GET', org('/servers?include=tags')],
  ['servers by name, sorted', 'GET', org('/servers?filter[name]=bench-0&sort=-name&page[size]=10')],
  ['30 sites of a server', 'GET', org(`/servers/${serverId}/sites`)],
  ['latest deployment', 'GET', org(`/servers/${serverId}/sites/${siteId}/deployments?sort=-created_at&page[size]=1`)],
  ['30 events', 'GET', org(`/servers/${serverId}/events`)],
  ['missing server (404)', 'GET', org('/servers/999999')],
  ['invalid create (422)', 'POST', org('/servers'), { name: 'x' }],
  ['rule: add, find, remove', ruleRoundTrip],
]

console.log(`${'case'.padEnd(28)}${'req/s'.padStart(9)}${'mean'.padStart(10)}${'p99'.padStart(10)}`)
for (const [name, method, path, body] of cases) {
  const once = typeof method === 'function' ? method : () => forge(method, path!, body)
  for (let warm = 0; warm < 200; warm++)
    await once()
  const times = new Float64Array(rounds)
  const started = performance.now()
  for (let index = 0; index < rounds; index++) {
    const before = performance.now()
    await once()
    times[index] = performance.now() - before
  }
  const total = performance.now() - started
  times.sort()
  console.log(`${name.padEnd(28)}${Math.round(rounds / total * 1000).toString().padStart(9)}${`${(total / rounds).toFixed(3)}ms`.padStart(10)}${`${times[Math.floor(rounds * 0.99)]!.toFixed(3)}ms`.padStart(10)}`)
}
shutdownForgeApi()
