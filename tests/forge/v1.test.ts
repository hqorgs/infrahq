/**
 * The Forge API as it was before organizations, at /api/forge/v1. Every
 * route is called through the real router, and the same records are read
 * back through the current API to show the two are one store.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { forgeV1Routes } from '../../app/Services/Compat/Forge/v1'
import { bootForgeApi, forge, org, shutdownForgeApi } from './harness'

const called = new Set<string>()

/** Call a v1 route and note which one it was, so the last test can say none was missed. */
async function v1(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const match = forgeV1Routes().find((route) => {
    const pattern = new RegExp(`^${route.p.replace(/\{\w+\}/g, '[^/]+')}$`)
    return route.m === method && pattern.test(path)
  })
  if (match)
    called.add(`${match.m} ${match.p}`)
  return forge(method, `/v1${path}`, body, { accept: 'application/json', ...headers })
}

describe('forge API v1', () => {
  let server = 0
  let site = 0

  beforeAll(async () => {
    await bootForgeApi('v1')
  })
  afterAll(() => shutdownForgeApi())

  it('describes itself and turns away a bad token', async () => {
    const index = await v1('GET', '')
    expect(index.status).toBe(200)
    expect(index.json.version).toBe('v1')
    expect(index.json.endpoints).toContain('GET /servers/{server}/sites')
    expect(index.headers.get('x-infrahq-compat')).toBe('laravel-forge')

    const refused = await v1('GET', '/servers', undefined, { authorization: 'Bearer ihq_not-a-token' })
    expect(refused.status).toBe(401)
    expect(refused.json.message).toBe('Unauthenticated.')

    const user = await v1('GET', '/user')
    expect(user.status).toBe(200)
    expect(Object.keys(user.json)).toEqual(['user'])
    expect(typeof user.json.user.email).toBe('string')
  })

  it('creates, lists, shows, updates and reboots a server', async () => {
    // Region and size at the top level, and an engine name from the old list.
    const created = await v1('POST', '/servers', { name: 'v1-web', provider: 'hetzner', region: 'nbg1', size: 'cax11', php_version: 'php83', database_type: 'mysql8' })
    expect(created.status).toBe(200)
    server = created.json.server.id
    expect(typeof server).toBe('number')
    expect(created.json.server).toMatchObject({ name: 'v1-web', region: 'nbg1', size: 'cax11', php_version: 'php83', database_type: 'mysql84', revoked: false, network: [] })

    const listed = await v1('GET', '/servers')
    expect(listed.json.servers.map((row: any) => row.id)).toContain(server)
    expect((await v1('GET', `/servers/${server}`)).json.server.name).toBe('v1-web')

    // One store: the current API shows the same server under the same id.
    const current = await forge('GET', org(`/servers/${server}`))
    expect(current.data.attributes.name).toBe('v1-web')

    expect((await v1('PUT', `/servers/${server}`, { name: 'v1-web-2' })).json.server.name).toBe('v1-web-2')
    for (const action of ['reboot', 'nginx/reboot', 'nginx/stop', 'mysql/reboot', 'mysql/stop', 'postgres/reboot', 'postgres/stop', 'php/reboot'])
      expect((await v1('POST', `/servers/${server}/${action}`)).status).toBe(200)

    const invalid = await v1('POST', '/servers', { provider: 'hetzner' })
    expect(invalid.status).toBe(422)
    expect(invalid.json.errors.name).toBeArray()
    expect((await v1('GET', '/servers/999999')).status).toBe(404)
  })

  it('creates a site and manages its files and deployments', async () => {
    const created = await v1('POST', `/servers/${server}/sites`, { domain: 'v1.example.com', project_type: 'php', directory: '/public' })
    expect(created.status).toBe(200)
    site = created.json.site.id
    expect(created.json.site).toMatchObject({ name: 'v1.example.com', server_id: server, project_type: 'php', directory: '/public' })
    expect((await v1('GET', `/servers/${server}/sites`)).json.sites.map((row: any) => row.id)).toEqual([site])
    expect((await v1('GET', `/servers/${server}/sites/${site}`)).json.site.name).toBe('v1.example.com')
    expect((await v1('PUT', `/servers/${server}/sites/${site}`, { php_version: 'php84' })).json.site.php_version).toBe('php84')

    expect((await v1('PUT', `/servers/${server}/sites/${site}/env`, { content: 'APP_ENV=production\n' })).status).toBe(200)
    const env = await v1('GET', `/servers/${server}/sites/${site}/env`)
    expect(env.headers.get('content-type')).toContain('text/plain')
    expect(env.text).toBe('APP_ENV=production\n')
    expect((await forge('GET', org(`/servers/${server}/sites/${site}/environment`))).data.attributes.content).toBe('APP_ENV=production\n')

    expect((await v1('PUT', `/servers/${server}/sites/${site}/deployment/script`, { content: 'cd $FORGE_SITE_PATH\ngit pull' })).status).toBe(200)
    expect((await v1('GET', `/servers/${server}/sites/${site}/deployment/script`)).text).toBe('cd $FORGE_SITE_PATH\ngit pull')

    const nginx = await v1('GET', `/servers/${server}/sites/${site}/nginx`)
    expect(nginx.text).toContain('server')
    expect((await v1('PUT', `/servers/${server}/sites/${site}/nginx`, { content: `${nginx.text}\n# edited` })).status).toBe(200)
    expect((await v1('GET', `/servers/${server}/sites/${site}/nginx`)).text).toEndWith('# edited')

    // Quick deploy needs a repository, as it does in the current API.
    expect((await v1('POST', `/servers/${server}/sites/${site}/deployment`)).status).toBe(409)
    const installed = await v1('POST', `/servers/${server}/sites/${site}/git`, { provider: 'github', repository: 'acme/shop', branch: 'main' })
    expect(installed.json.site).toMatchObject({ repository: 'acme/shop', repository_provider: 'github', repository_branch: 'main' })
    expect((await v1('POST', `/servers/${server}/sites/${site}/deployment`)).status).toBe(200)
    expect((await v1('DELETE', `/servers/${server}/sites/${site}/deployment`)).status).toBe(200)

    expect((await v1('GET', `/servers/${server}/sites/${site}/deployment/log`)).text).toBe('')
    const deployed = await v1('POST', `/servers/${server}/sites/${site}/deployment/deploy`)
    expect(deployed.status).toBe(200)
    expect(deployed.json.site.id).toBe(site)
    const history = await v1('GET', `/servers/${server}/sites/${site}/deployment-history`)
    expect(history.json.deployments).toHaveLength(1)
    const deployment = history.json.deployments[0]
    expect(deployment).toMatchObject({ server_id: server, site_id: site })
    expect((await v1('GET', `/servers/${server}/sites/${site}/deployment-history/${deployment.id}`)).json.deployment.id).toBe(deployment.id)
    const output = await v1('GET', `/servers/${server}/sites/${site}/deployment-history/${deployment.id}/output`)
    expect(output.json.output.length).toBeGreaterThan(0)
    expect((await v1('GET', `/servers/${server}/sites/${site}/deployment/log`)).text).toBe(output.json.output)
  })

  it('manages what runs on a server', async () => {
    const ran = (await v1('POST', `/servers/${server}/sites/${site}/commands`, { command: 'php artisan about' })).json.command
    expect(ran.command).toBe('php artisan about')
    expect((await v1('GET', `/servers/${server}/sites/${site}/commands`)).json.commands.map((row: any) => row.id)).toEqual([ran.id])
    const shown = await v1('GET', `/servers/${server}/sites/${site}/commands/${ran.id}`)
    expect(shown.json.command.id).toBe(ran.id)
    expect(typeof shown.json.output).toBe('string')
    expect((await v1('GET', `/servers/${server}/events`)).json.events.length).toBeGreaterThan(0)
    const php = await v1('GET', `/servers/${server}/php`)
    expect(php.json.map((row: any) => row.version)).toContain('8.3')

    const daemon = (await v1('POST', `/servers/${server}/daemons`, { command: 'php artisan queue:work --tries=3', directory: '/home/forge/v1.example.com' })).json.daemon
    expect(daemon).toMatchObject({ command: 'php artisan queue:work --tries=3', user: 'forge', processes: 1 })
    expect((await v1('GET', `/servers/${server}/daemons`)).json.daemons.map((row: any) => row.id)).toEqual([daemon.id])
    expect((await v1('GET', `/servers/${server}/daemons/${daemon.id}`)).json.daemon.id).toBe(daemon.id)
    expect((await v1('POST', `/servers/${server}/daemons/${daemon.id}/restart`)).status).toBe(200)
    expect((await forge('GET', org(`/servers/${server}/background-processes/${daemon.id}`))).data.attributes.command).toBe(daemon.command)
    expect((await v1('DELETE', `/servers/${server}/daemons/${daemon.id}`)).status).toBe(200)
    expect((await v1('GET', `/servers/${server}/daemons`)).json.daemons).toEqual([])

    const job = (await v1('POST', `/servers/${server}/jobs`, { command: 'php artisan schedule:run', minute: '*/5', hour: '*' })).json.job
    expect(job).toMatchObject({ command: 'php artisan schedule:run', user: 'forge', frequency: 'custom', cron: '*/5 * * * *' })
    expect((await v1('GET', `/servers/${server}/jobs`)).json.jobs.map((row: any) => row.id)).toContain(job.id)
    expect((await v1('GET', `/servers/${server}/jobs/${job.id}`)).json.job.id).toBe(job.id)
    expect((await v1('DELETE', `/servers/${server}/jobs/${job.id}`)).status).toBe(200)
  })

  it('manages access to a server', async () => {
    const before = (await v1('GET', `/servers/${server}/firewall-rules`)).json.rules.length
    const rule = (await v1('POST', `/servers/${server}/firewall-rules`, { name: 'Postgres', port: 5432 })).json.rule
    expect(rule).toMatchObject({ name: 'Postgres', port: '5432', type: 'allow' })
    expect((await v1('GET', `/servers/${server}/firewall-rules`)).json.rules).toHaveLength(before + 1)
    expect((await v1('GET', `/servers/${server}/firewall-rules/${rule.id}`)).json.rule.id).toBe(rule.id)
    expect((await v1('DELETE', `/servers/${server}/firewall-rules/${rule.id}`)).status).toBe(200)

    const key = (await v1('POST', `/servers/${server}/keys`, { name: 'laptop', key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGv1 test@v1', username: 'forge' })).json.key
    expect(key).toMatchObject({ name: 'laptop', username: 'forge' })
    expect((await v1('GET', `/servers/${server}/keys`)).json.keys.map((row: any) => row.id)).toContain(key.id)
    expect((await v1('GET', `/servers/${server}/keys/${key.id}`)).json.key.name).toBe('laptop')
    expect((await v1('DELETE', `/servers/${server}/keys/${key.id}`)).status).toBe(200)

    const monitor = (await v1('POST', `/servers/${server}/monitors`, { type: 'disk', operator: 'lte', threshold: 20, minutes: 5, notify: 'ops@example.com' })).json.monitor
    expect(monitor).toMatchObject({ type: 'disk', operator: 'lte', threshold: 20 })
    expect((await v1('GET', `/servers/${server}/monitors`)).json.monitors.map((row: any) => row.id)).toEqual([monitor.id])
    expect((await v1('GET', `/servers/${server}/monitors/${monitor.id}`)).json.monitor.id).toBe(monitor.id)
    expect((await v1('DELETE', `/servers/${server}/monitors/${monitor.id}`)).status).toBe(200)
  })

  it('manages databases and their backups', async () => {
    const database = (await v1('POST', `/servers/${server}/databases`, { name: 'shop' })).json.database
    expect(database.name).toBe('shop')
    expect((await v1('GET', `/servers/${server}/databases`)).json.databases.map((row: any) => row.name)).toContain('shop')
    expect((await v1('GET', `/servers/${server}/databases/${database.id}`)).json.database.id).toBe(database.id)

    const user = (await v1('POST', `/servers/${server}/database-users`, { name: 'reporting', password: 'correct-horse-battery', databases: [database.id] })).json.user
    expect(user.name).toBe('reporting')
    expect((await v1('GET', `/servers/${server}/database-users`)).json.users.map((row: any) => row.name)).toContain('reporting')
    expect((await v1('GET', `/servers/${server}/database-users/${user.id}`)).json.user.id).toBe(user.id)
    expect((await v1('DELETE', `/servers/${server}/database-users/${user.id}`)).status).toBe(200)

    const storage = await forge('GET', org('/storage-providers'))
    const made = await v1('POST', `/servers/${server}/backup-configs`, { storage_provider_id: Number(storage.data?.[0]?.id ?? 0), frequency: { type: 'daily', time: '02:00' }, databases: [database.id], retention: 7 })
    if (storage.data?.length) {
      expect(made.status).toBe(200)
      const backup = made.json.backup
      expect((await v1('GET', `/servers/${server}/backup-configs`)).json.backups.map((row: any) => row.id)).toContain(backup.id)
      expect((await v1('GET', `/servers/${server}/backup-configs/${backup.id}`)).json.backup.id).toBe(backup.id)
      expect((await v1('POST', `/servers/${server}/backup-configs/${backup.id}`)).status).toBe(200)
      expect((await v1('DELETE', `/servers/${server}/backup-configs/${backup.id}`)).status).toBe(200)
    }
    else {
      // No backup storage connected: the current API's own refusal comes through.
      expect(made.status).toBe(422)
      expect((await v1('GET', `/servers/${server}/backup-configs`)).json.backups).toEqual([])
      for (const [method, suffix] of [['GET', ''], ['POST', ''], ['DELETE', '']] as const)
        expect((await v1(method, `/servers/${server}/backup-configs/999999${suffix}`)).status).toBe(404)
    }
    expect((await v1('DELETE', `/servers/${server}/databases/${database.id}`)).status).toBe(200)
  })

  it('manages recipes', async () => {
    const recipe = (await v1('POST', '/recipes', { name: 'Clear OPcache', script: 'service php8.4-fpm reload' })).json.recipe
    expect(recipe).toMatchObject({ name: 'Clear OPcache', user: 'root' })
    expect((await v1('GET', '/recipes')).json.recipes.map((row: any) => row.id)).toContain(recipe.id)
    expect((await v1('GET', `/recipes/${recipe.id}`)).json.recipe.script).toBe('service php8.4-fpm reload')
    expect((await v1('PUT', `/recipes/${recipe.id}`, { name: 'Reload PHP', user: 'root', script: 'service php8.4-fpm reload' })).json.recipe.name).toBe('Reload PHP')
    expect((await v1('POST', `/recipes/${recipe.id}/run`, { servers: [String(server)] })).status).toBe(200)
    expect((await forge('GET', org(`/recipes/${recipe.id}/runs`))).data).toHaveLength(1)
    expect((await v1('DELETE', `/recipes/${recipe.id}`)).status).toBe(200)
  })

  it('manages what belongs to a site', async () => {
    const base = `/servers/${server}/sites/${site}`
    const redirect = (await v1('POST', `${base}/redirect-rules`, { from: '/old', to: '/new' })).json.redirect_rule
    expect(redirect).toMatchObject({ from: '/old', to: '/new', type: 'redirect' })
    expect((await v1('GET', `${base}/redirect-rules`)).json.redirect_rules.map((row: any) => row.id)).toEqual([redirect.id])
    expect((await v1('GET', `${base}/redirect-rules/${redirect.id}`)).json.redirect_rule.id).toBe(redirect.id)
    expect((await v1('DELETE', `${base}/redirect-rules/${redirect.id}`)).status).toBe(200)

    const webhook = (await v1('POST', `${base}/webhooks`, { url: 'https://hooks.example.com/deployed' })).json.webhook
    expect(webhook.url).toBe('https://hooks.example.com/deployed')
    expect((await v1('GET', `${base}/webhooks`)).json.webhooks.map((row: any) => row.id)).toEqual([webhook.id])
    expect((await v1('GET', `${base}/webhooks/${webhook.id}`)).json.webhook.id).toBe(webhook.id)
    expect((await v1('DELETE', `${base}/webhooks/${webhook.id}`)).status).toBe(200)

    const certificate = await v1('POST', `${base}/certificates/letsencrypt`, { domains: ['v1.example.com'] })
    expect(certificate.status).toBe(200)
    expect(certificate.json.certificate.type).toBe('letsencrypt')
    const installed = await v1('POST', `${base}/certificates`, { key: '-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----', certificate: '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----' })
    expect(installed.status).toBe(200)
    const ids = (await v1('GET', `${base}/certificates`)).json.certificates.map((row: any) => row.id)
    expect(ids).toContain(certificate.json.certificate.id)
    expect((await v1('DELETE', `${base}/certificates/${certificate.json.certificate.id}`)).status).toBe(200)
    expect((await v1('DELETE', `${base}/certificates/999999`)).status).toBe(404)
  })

  it('removes the site and the server', async () => {
    expect((await v1('DELETE', `/servers/${server}/sites/${site}`)).status).toBe(200)
    expect((await v1('DELETE', `/servers/${server}`)).status).toBe(200)
    expect((await forge('GET', org(`/servers/${server}`))).status).toBe(404)
  })

  it('left no v1 route uncalled', () => {
    const every = forgeV1Routes().map(route => `${route.m} ${route.p}`)
    expect(every.filter(route => !called.has(route))).toEqual([])
    expect(every.length).toBeGreaterThanOrEqual(80)
  })
})

// The routes an earlier, separate v1 layer for InfraHQ served. This one replaced
// it, so every one of them has to stay answerable here.
const EARLIER = [
  'GET ', 'GET /user', 'GET /servers', 'POST /servers', 'GET /servers/{}',
  'GET /servers/{}/sites', 'POST /servers/{}/sites',
  'GET /servers/{}/sites/{}/env', 'PUT /servers/{}/sites/{}/env',
  'GET /servers/{}/sites/{}/deployment/script', 'PUT /servers/{}/sites/{}/deployment/script',
  'POST /servers/{}/sites/{}/deployment/deploy', 'GET /servers/{}/sites/{}/deployment-history',
  'GET /servers/{}/sites/{}/nginx',
  'GET /servers/{}/daemons', 'POST /servers/{}/daemons', 'GET /servers/{}/jobs',
  'GET /servers/{}/firewall-rules', 'POST /servers/{}/firewall-rules',
  'GET /servers/{}/keys', 'POST /servers/{}/keys',
  'GET /servers/{}/sites/{}/certificates', 'POST /servers/{}/sites/{}/certificates/letsencrypt',
  'GET /servers/{}/databases', 'POST /servers/{}/databases',
  'GET /servers/{}/backup-configs', 'POST /servers/{}/backup-configs',
  'GET /recipes', 'POST /recipes', 'POST /recipes/{}/run',
  'GET /servers/{}/sites/{}/redirect-rules', 'POST /servers/{}/sites/{}/redirect-rules',
  'GET /servers/{}/sites/{}/webhooks', 'POST /servers/{}/sites/{}/webhooks',
  'GET /servers/{}/monitors', 'POST /servers/{}/monitors',
]

describe('forge API v1 coverage', () => {
  it('serves every route the earlier v1 layer did', () => {
    const served = new Set(forgeV1Routes().map(route => `${route.m} ${route.p.replace(/\{\w+\}/g, '{}')}`))
    expect(EARLIER).toHaveLength(36)
    expect(EARLIER.filter(route => !served.has(route))).toEqual([])
  })
})
