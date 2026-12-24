/**
 * Every operation in the Forge contract, called for real.
 *
 * `api()` refuses a request that is not a contract operation and fails on a
 * response whose status, envelope, resource type or attribute types differ
 * from what Forge documents. The last test then checks that nothing was left
 * out: all 279 operations must have been called successfully.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { forgeOperations } from '../../app/Services/Compat/Forge/contract'
import { handleFor, patchRecord } from '../../app/Services/Compat/Forge/store'
import { encryptSecretJson } from '../../app/Support/crypto'
import { insertStoredAccount, upsertTeamMember, upsertTeamSubscription } from '../../app/Support/state-store'
import { api, bootForgeApi, covered, forge, org, shutdownForgeApi, TEAM } from './harness'

let memberId = 0
let credentialId = 0

beforeAll(async () => {
  await bootForgeApi('contract')
  upsertTeamSubscription({ teamId: TEAM, plan: 'scale', seatsLimit: 50 })
  upsertTeamMember({ id: 'tm-contract', teamId: TEAM, userId: 'user-contract', email: 'teammate@infrahq.test', role: 'operator', joinedAt: new Date().toISOString() })
  memberId = handleFor(TEAM, 'user', 'user-contract').id
  insertStoredAccount({
    id: 'acct-contract',
    teamId: TEAM,
    provider: 'hetzner',
    label: 'Hetzner production',
    region: 'fsn1',
    allowWriteActions: true,
    encryptedCreds: encryptSecretJson({ token: 'not-a-real-token' }),
    status: 'connected',
    createdAt: new Date().toISOString(),
  })
})

afterAll(shutdownForgeApi)

const id = (response: { data: any }): number => Number(response.data.id)

describe('Forge contract: account and organization', () => {
  it('identifies the caller and their organization', async () => {
    const user = await api('GET', '/user')
    const me = await api('GET', '/me')
    expect(me.data.id).toBe(user.data.id)
    const orgs = await api('GET', '/orgs')
    expect(orgs.data).toHaveLength(1)
    const organization = await api('GET', org())
    expect(organization.data.attributes.slug).toBe(orgs.data[0].attributes.slug)
  })

  it('lists permissions and predefined roles', async () => {
    const permissions = await api('GET', '/permissions?page[size]=200')
    expect(permissions.data.length).toBeGreaterThan(50)
    await api('GET', `/permissions/${permissions.data[0].id}`)
    const roles = await api('GET', '/predefined-roles?include=permissions')
    expect(roles.data.map((role: any) => role.attributes.name)).toEqual(['Owner', 'Admin', 'Operator', 'Viewer'])
    expect(roles.json.included.length).toBeGreaterThan(0)
    await api('GET', `/predefined-roles/${roles.data[0].id}`)
  })

  it('manages custom roles', async () => {
    const role = await api('POST', org('/roles'), { name: 'Deployer', permissions: ['server:view', 'site:manage-deploys'] })
    await api('GET', org('/roles'))
    const shown = await api('GET', org(`/roles/${id(role)}?include=permissions`))
    expect(shown.data.relationships.permissions.data).toHaveLength(2)
    await api('PUT', org(`/roles/${id(role)}`), { name: 'Deployer', permissions: ['server:view'] })
    const permissions = await api('GET', org(`/roles/${id(role)}/permissions`))
    expect(permissions.data.map((permission: any) => permission.attributes.name)).toEqual(['server:view'])
    await api('DELETE', org(`/roles/${id(role)}`))
  })

  it('manages teams, members and invitations', async () => {
    const roles = await api('GET', '/predefined-roles')
    const viewer = Number(roles.data[3].id)
    const operator = Number(roles.data[2].id)

    const team = await api('POST', org('/teams'), { name: 'Platform', users: [{ id: memberId, role: { id: viewer } }] })
    const teamId = id(team)
    await api('GET', org('/teams'))
    await api('GET', org(`/teams/${teamId}`))
    await api('PUT', org(`/teams/${teamId}`), { name: 'Platform team' })

    const members = await api('GET', org(`/teams/${teamId}/members`))
    expect(members.data).toHaveLength(1)
    expect(members.data[0].attributes.email).toBe('teammate@infrahq.test')
    await api('GET', org(`/teams/${teamId}/members/${memberId}`))
    const promoted = await api('PUT', org(`/teams/${teamId}/members/${memberId}`), { role_id: operator })
    expect(promoted.data.relationships.role.data.id).toBe(String(operator))

    const invite = await api('POST', org(`/teams/${teamId}/invites`), { role_id: viewer, email: 'new-hire@infrahq.test' })
    expect(invite.data.links.accept).toContain('/register?invite=')
    await api('GET', org(`/teams/${teamId}/invites?include=team,role`))
    await api('GET', org(`/teams/${teamId}/invites/${id(invite)}`))
    await api('DELETE', org(`/teams/${teamId}/invites/${id(invite)}`))

    await api('DELETE', org(`/teams/${teamId}/members/${memberId}`))
    expect((await api('GET', org(`/teams/${teamId}/members`))).data).toHaveLength(0)
    await api('DELETE', org(`/teams/${teamId}`))
  })
})

describe('Forge contract: catalog and credentials', () => {
  it('describes providers, regions and sizes', async () => {
    const providers = await api('GET', '/providers')
    expect(providers.data.map((provider: any) => provider.attributes.slug)).toContain('hetzner')
    await api('GET', '/providers/hetzner')
    const sizes = await api('GET', '/providers/hetzner/sizes')
    await api('GET', `/providers/hetzner/sizes/${sizes.data[0].attributes.code}`)
    const regions = await api('GET', '/providers/hetzner/regions')
    const region = regions.data[0].attributes.code
    await api('GET', `/providers/hetzner/regions/${region}`)
    await api('GET', `/providers/hetzner/regions/${region}/sizes`)
    await api('GET', `/providers/hetzner/regions/${region}/sizes/${sizes.data[0].attributes.code}`)
  })

  it('reads server credentials and their networks', async () => {
    const credentials = await api('GET', org('/server-credentials'))
    expect(credentials.data[0].attributes).toMatchObject({ name: 'Hetzner production', provider: 'hetzner', in_use: false })
    credentialId = id({ data: credentials.data[0] })
    await api('GET', org(`/server-credentials/${credentialId}`))
    const vpc = await api('POST', org(`/server-credentials/${credentialId}/regions/fsn1/vpcs`), { name: 'private' })
    const listed = await api('GET', org(`/server-credentials/${credentialId}/regions/fsn1/vpcs`))
    expect(listed.data).toHaveLength(1)
    await api('GET', org(`/server-credentials/${credentialId}/regions/fsn1/vpcs/${id(vpc)}`))
  })

  it('manages storage providers', async () => {
    const storage = await api('POST', org('/storage-providers'), { name: 'Backups', provider: 's3', region: 'eu-central-1', bucket: 'backups', access_key: 'AKIAEXAMPLE', secret_key: 'secret' })
    expect(JSON.stringify(storage.json)).not.toContain('AKIAEXAMPLE')
    await api('GET', org('/storage-providers'))
    await api('GET', org(`/storage-providers/${id(storage)}`))
    const updated = await api('PUT', org(`/storage-providers/${id(storage)}`), { name: 'Backups EU', provider: 's3', bucket: 'backups-eu' })
    expect(updated.data.attributes.bucket).toBe('backups-eu')
    await api('DELETE', org(`/storage-providers/${id(storage)}`))
  })
})

describe('Forge contract: servers', () => {
  let server = 0
  let other = 0
  const S = (path = ''): string => org(`/servers/${server}${path}`)

  it('creates, lists, shows and updates servers', async () => {
    const created = await api('POST', org('/servers'), {
      name: 'contract-web',
      provider: 'hetzner',
      credential_id: credentialId,
      type: 'app',
      ubuntu_version: '24.04',
      php_version: 'php84',
      database_type: 'mysql84',
      tags: ['production', 'web'],
      hetzner: { region_id: 'nbg1', size_id: 'cpx31' },
    })
    server = id(created)
    expect(created.data.attributes).toMatchObject({ name: 'contract-web', provider: 'hetzner', region: 'nbg1', size: 'cpx31', php_version: 'php84', is_ready: true })
    other = id(await api('POST', org('/servers'), { name: 'contract-db', provider: 'custom', type: 'database', ubuntu_version: '24.04', custom: { ip_address: '203.0.113.20' } }))

    const listed = await api('GET', org('/servers?include=tags'))
    expect(listed.data.map((entry: any) => entry.attributes.name)).toEqual(expect.arrayContaining(['contract-web', 'contract-db']))
    const shown = await api('GET', S('?include=tags,phpVersions'))
    expect(shown.json.included.filter((entry: any) => entry.type === 'tags').map((tag: any) => tag.attributes.name)).toEqual(['production', 'web'])
    const updated = await api('PUT', S(), { name: 'contract-web-1', timezone: 'Europe/Berlin', tags: ['production'] })
    expect(updated.data.attributes).toMatchObject({ name: 'contract-web-1', timezone: 'Europe/Berlin' })
  })

  it('runs server and service actions', async () => {
    await api('POST', S('/actions'), { action: 'reboot' })
    await api('POST', S('/services/nginx/actions'), { action: 'reboot' })
    await api('POST', S('/services/postgres/actions'), { action: 'stop' })
    await api('POST', S('/services/redis/actions'), { action: 'reboot' })
    await api('POST', S('/services/mysql/actions'), { action: 'reboot' })
    await api('POST', S('/services/php/actions'), { action: 'reload', version: 'php84' })
    await api('POST', S('/services/supervisor/actions'), { action: 'reboot' })
  })

  it('records events for what was done', async () => {
    const everything = await api('GET', org('/events'))
    expect(everything.data.length).toBeGreaterThan(0)
    const events = await api('GET', S('/events'))
    expect(events.data[0].attributes.description).toBe('Restarting Supervisor.')
    await api('GET', S(`/events/${events.data[0].id}`))
    const output = await api('GET', S(`/events/${events.data[0].id}/output`))
    expect(output.data.attributes.output).toContain('Restarting Supervisor.')
  })

  it('manages the network, the server key and logs', async () => {
    await api('PUT', S('/network'), { servers: [other] })
    const network = await api('GET', S('/network'))
    expect(network.data.map((entry: any) => entry.id)).toEqual([String(other)])

    const key = await api('GET', S('/key'))
    expect(key.data.attributes.public_key).toStartWith('ssh-ed25519 ')
    expect(key.data.attributes.fingerprint).toStartWith('SHA256:')
    const rotated = await api('PUT', S('/key'))
    expect(rotated.data.attributes.public_key).not.toBe(key.data.attributes.public_key)

    await api('GET', S('/logs/nginx-error'))
    await api('DELETE', S('/logs/nginx-error'))
  })

  it('manages SSH keys, firewall rules, monitors and nginx templates', async () => {
    const key = await api('POST', S('/ssh-keys'), { name: 'laptop', key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGbM2hGZ5Q8oFf0nq9Ww0y5m8cPp4E0b0H1kQ5j1d9Xz laptop' })
    expect(key.text).toBe('')
    const keys = await api('GET', S('/ssh-keys'))
    await api('GET', S(`/ssh-keys/${keys.data[0].id}`))
    await api('DELETE', S(`/ssh-keys/${keys.data[0].id}`))

    await api('POST', S('/firewall-rules'), { name: 'Postgres', port: '5432', type: 'allow' })
    const rules = await api('GET', S('/firewall-rules'))
    await api('GET', S(`/firewall-rules/${rules.data[0].id}`))
    await api('DELETE', S(`/firewall-rules/${rules.data[0].id}`))

    const monitor = await api('POST', S('/monitors'), { type: 'disk', operator: 'gte', threshold: 90, minutes: 5, notify: 'ops@infrahq.test' })
    await api('GET', S('/monitors'))
    await api('GET', S(`/monitors/${id(monitor)}`))
    await api('DELETE', S(`/monitors/${id(monitor)}`))

    const template = await api('POST', S('/nginx/templates'), { name: 'Proxy', content: 'server { listen 80; }' })
    await api('GET', S('/nginx/templates'))
    await api('GET', S(`/nginx/templates/${id(template)}`))
    const edited = await api('PUT', S(`/nginx/templates/${id(template)}`), { name: 'Proxy', content: 'server { listen 8080; }' })
    expect(edited.data.attributes.content).toContain('8080')
    await api('DELETE', S(`/nginx/templates/${id(template)}`))
  })

  it('manages PHP', async () => {
    await api('POST', S('/php/versions'), { version: 'php83' })
    const versions = await api('GET', S('/php/versions'))
    expect(versions.data.map((version: any) => version.attributes.version)).toEqual(['8.4', '8.3'])
    const php83 = versions.data[1].id
    await api('GET', S(`/php/versions/${php83}`))
    await api('PUT', S(`/php/versions/${php83}`))

    expect((await api('GET', S('/php/cli-version'))).data.attributes.version).toBe('8.4')
    await api('PUT', S('/php/cli-version'), { php_version: '8.3' })
    expect((await api('GET', S('/php/cli-version'))).data.attributes.version).toBe('8.3')
    await api('GET', S('/php/site-version'))
    await api('PUT', S('/php/site-version'), { php_version: '8.4' })
    await api('PUT', S('/php/cli-version'), { php_version: '8.4' })

    for (const config of ['fpm', 'cli', 'pool']) {
      await api('PUT', S(`/php/versions/${php83}/configs/${config}`), { config: '; custom' })
      expect((await api('GET', S(`/php/versions/${php83}/configs/${config}`))).data.attributes.configuration).toBe('; custom')
    }

    await api('PUT', S('/php/max-upload-size'), { max_upload_size: 256 })
    expect((await api('GET', S('/php/max-upload-size'))).data.attributes.max_upload_size).toBe(256)
    await api('PUT', S('/php/max-execution-time'), { max_execution_time: 120 })
    expect((await api('GET', S('/php/max-execution-time'))).data.attributes.max_execution_time).toBe(120)

    await api('POST', S('/php/opcache'))
    expect((await api('GET', S('/php/opcache'))).data.attributes.opcache_enabled).toBe(true)
    await api('DELETE', S('/php/opcache'))
    await api('DELETE', S(`/php/versions/${php83}`))
  })

  it('manages databases, users and backups', async () => {
    const database = await api('POST', S('/database/schemas'), { name: 'app', user: 'app', password: 'secret-password' })
    expect(database.data.attributes.status).toBe('installed')
    await api('GET', S('/database/schemas'))
    await api('GET', S(`/database/schemas/${id(database)}`))
    await api('POST', S('/database/schemas/synchronizations'))
    await api('PUT', S('/database/password'), { password: 'new-root-password' })

    const user = await api('POST', S('/database/users'), { name: 'reporting', password: 'secret-password', database_ids: [id(database)], read_only: true })
    const users = await api('GET', S('/database/users'))
    expect(users.data.map((entry: any) => entry.attributes.name)).toEqual(['app', 'reporting'])
    await api('GET', S(`/database/users/${id(user)}`))
    await api('PUT', S(`/database/users/${id(user)}`), { database_ids: [] })

    const storage = await api('POST', org('/storage-providers'), { name: 'Server backups', provider: 's3', bucket: 'server-backups' })
    const backup = { storage_provider_id: id(storage), name: 'Nightly', frequency: 'daily', time: '02:30', database_ids: [id(database)], retention: 2 }
    await api('POST', S('/database/backups'), backup)
    const configs = await api('GET', S('/database/backups'))
    const config = configs.data[0].id
    expect(configs.data[0].attributes).toMatchObject({ displayable_schedule: 'Daily at 02:30', cron_schedule: '30 2 * * *', retention: 2 })
    await api('GET', S(`/database/backups/${config}`))
    await api('PUT', S(`/database/backups/${config}`), { ...backup, frequency: 'weekly', day: '1' })

    for (let run = 0; run < 3; run++)
      await api('POST', S(`/database/backups/${config}/instances`))
    const instances = await api('GET', S(`/database/backups/${config}/instances`))
    expect(instances.data).toHaveLength(2)
    await api('GET', S(`/database/backups/${config}/instances/${instances.data[0].id}`))
    // This server is not linked, so no backup was taken. One that was can be restored.
    patchRecord(Number(instances.data[0].id), { data: { objects: [{ database: 'app', databaseId: id(database), key: 'app.sql.gz', size: 1 }] } })
    await api('POST', S(`/database/backups/${config}/instances/${instances.data[0].id}/restores`), { database_id: id(database) })
    await api('DELETE', S(`/database/backups/${config}/instances/${instances.data[0].id}`))
    await api('DELETE', S(`/database/backups/${config}`))
    await api('DELETE', S(`/database/users/${id(user)}`))
    await api('DELETE', S(`/database/schemas/${id(database)}`))
  })

  it('manages background processes and scheduled jobs', async () => {
    const process = await api('POST', S('/background-processes'), { name: 'queue', command: 'php artisan queue:work', user: 'forge', processes: 2 })
    expect(process.data.attributes).toMatchObject({ command: 'php artisan queue:work', processes: 2, status: 'running' })
    await api('GET', S('/background-processes'))
    await api('GET', S(`/background-processes/${id(process)}`))
    await api('PUT', S(`/background-processes/${id(process)}`), { name: 'queue-default' })
    await api('GET', S(`/background-processes/${id(process)}/log`))
    await api('POST', S(`/background-processes/${id(process)}/actions`), { action: 'stop' })
    expect((await api('GET', S(`/background-processes/${id(process)}`))).data.attributes.status).toBe('stopped')
    await api('DELETE', S(`/background-processes/${id(process)}`))

    // A user name the server could not be given is refused at once, not when the job is installed.
    const refused = await forge('POST', S('/scheduled-jobs'), { command: 'true', user: 'forge;id', frequency: 'nightly' })
    expect(refused.status).toBe(422)
    expect(refused.json.errors.user[0]).toContain('must be a Linux user name')
    const job = await api('POST', S('/scheduled-jobs'), { name: 'prune', command: 'php artisan model:prune', user: 'forge', frequency: 'nightly' })
    expect(job.data.attributes).toMatchObject({ frequency: 'nightly', cron: '0 0 * * *' })
    expect(job.data.attributes.next_run_time).toMatch(/T00:00:00Z$/)
    await api('GET', S('/scheduled-jobs'))
    await api('GET', S(`/scheduled-jobs/${id(job)}`))
    await api('GET', S(`/scheduled-jobs/${id(job)}/output`))
    await api('DELETE', S(`/scheduled-jobs/${id(job)}`))
  })

  it('runs recipes on servers', async () => {
    const recipe = await api('POST', org('/recipes'), { name: 'Uptime', user: 'root', script: 'uptime' })
    await api('GET', org('/recipes'))
    await api('GET', org(`/recipes/${id(recipe)}`))
    await api('PUT', org(`/recipes/${id(recipe)}`), { script: 'uptime -p' })
    await api('POST', org(`/recipes/${id(recipe)}/runs`), { servers: [server] })
    const runs = await api('GET', org(`/recipes/${id(recipe)}/runs`))
    expect(runs.data[0].attributes).toMatchObject({ server_id: server, status: 'finished' })
    await api('GET', org(`/recipes/${id(recipe)}/runs/${runs.data[0].id}`))

    const builtin = await api('GET', '/forge-recipes')
    await api('GET', `/forge-recipes/${builtin.data[0].id}`)
    await api('POST', `/forge-recipes/${builtin.data[0].id}/runs`, { servers: [server] })

    const team = id(await api('POST', org('/teams'), { name: 'Sharing' }))
    expect(id(await api('POST', org(`/teams/${team}/recipes`), { recipe_id: id(recipe) }))).toBe(id(recipe))
    expect((await api('GET', org(`/teams/${team}/recipes`))).data).toHaveLength(1)
    await api('DELETE', org(`/teams/${team}/recipes/${id(recipe)}`))

    await api('POST', org(`/teams/${team}/servers`), { server_id: server })
    expect((await api('GET', org(`/teams/${team}/servers`))).data).toHaveLength(1)
    await api('DELETE', org(`/teams/${team}/servers/${server}`))

    await api('POST', org(`/teams/${team}/server-credentials`), { credential_id: credentialId })
    expect((await api('GET', org(`/teams/${team}/server-credentials`))).data).toHaveLength(1)
    await api('DELETE', org(`/teams/${team}/server-credentials/${credentialId}`))
    await api('DELETE', org(`/recipes/${id(recipe)}`))
  })

  it('archives and removes servers', async () => {
    await api('POST', org('/servers/archives'), { server_id: other })
    expect((await api('GET', org('/servers/archives'))).data.map((entry: any) => entry.id)).toEqual([String(other)])
    expect((await api('GET', org('/servers'))).data.map((entry: any) => entry.id)).not.toContain(String(other))
    await api('DELETE', org(`/servers/archives/${other}`))
    await api('DELETE', org(`/servers/${other}`))
  })

  describe('sites', () => {
    let site = 0
    const T = (path = ''): string => S(`/sites/${site}${path}`)

    it('creates, lists, shows and updates sites', async () => {
      const created = await api('POST', S('/sites'), { type: 'laravel', name: 'app.example.com', php_version: 'php84', tags: ['production'] })
      site = id(created)
      expect(created.data.attributes).toMatchObject({ name: 'app.example.com', url: 'http://app.example.com', app_type: 'Laravel', https: false })

      const upstream = id(await api('POST', org('/servers'), { name: 'contract-upstream', provider: 'hetzner', type: 'web', ubuntu_version: '24.04' }))
      const balancer = await api('POST', S('/sites/balancer'), { domain: 'lb.example.com', balancing: [{ server_id: upstream, port: 80, weight: 1 }] })
      await api('GET', S(`/sites/${id(balancer)}/load-balancing-nodes`))
      await api('PUT', S(`/sites/${id(balancer)}/load-balancing-nodes`), { balancer_method: 'least_conn', balancing: [{ server_id: upstream, weight: 5 }] })
      expect((await api('GET', S(`/sites/${id(balancer)}/load-balancing-nodes`))).data[0].attributes).toMatchObject({ server_id: upstream, weight: 5 })

      await api('GET', '/sites')
      await api('GET', org('/sites'))
      const listed = await api('GET', S('/sites?include=server,tags'))
      expect(listed.data.map((entry: any) => entry.attributes.name)).toEqual(['app.example.com', 'lb.example.com'])
      expect((await api('GET', org(`/sites/${site}`))).data.id).toBe(String(site))
      await api('PUT', T(), { directory: '/public', deployment_retention: 6 })
      await api('DELETE', S(`/sites/${id(balancer)}`))
      await api('DELETE', org(`/servers/${upstream}`))
    })

    it('manages the repository, environment, nginx and health check', async () => {
      const git = await api('PUT', T('/git'), { source_control_provider: 'github', repository: 'hqorgs/app', branch: 'main' })
      expect(git.data.attributes.repository).toMatchObject({ provider: 'github', url: 'hqorgs/app', branch: 'main', status: 'installed' })

      const env = '# comments survive\nAPP_NAME="InfraHQ"\nAPP_ENV=production\n'
      await api('PUT', T('/environment'), { environment: env })
      expect((await api('GET', T('/environment'))).data.attributes.content).toBe(env)

      expect((await api('GET', T('/nginx'))).data.attributes.content).toContain('server_name app.example.com;')
      await api('PUT', T('/nginx'), { config: 'server { }' })
      expect((await api('GET', T('/nginx'))).data.attributes.content).toBe('server { }')

      await api('PUT', T('/healthcheck'), { healthcheck_endpoint: '/up' })
      expect((await api('GET', T('/healthcheck'))).data.attributes.healthcheck_endpoint).toBe('/up')

      for (const log of ['nginx-access', 'nginx-error', 'application']) {
        await api('GET', T(`/logs/${log}`))
        await api('DELETE', T(`/logs/${log}`))
      }
    })

    it('manages domains and certificates', async () => {
      const domains = await api('GET', T('/domains'))
      expect(domains.data[0].attributes).toMatchObject({ name: 'app.example.com', type: 'primary', status: 'enabled' })
      const alias = await api('POST', T('/domains'), { name: 'www.app.example.com', allow_wildcard_subdomains: false, www_redirect_type: 'none' })
      const domain = id(alias)
      await api('GET', T(`/domains/${domain}`))
      await api('PATCH', T(`/domains/${domain}`), { www_redirect_type: 'to-www' })
      const dns = await api('GET', T(`/domains/${domain}/configurations`))
      expect(dns.data[0].attributes.type).toBe('A')
      await api('POST', T(`/domains/${domain}/actions`), { action: 'disable' })
      await api('POST', T(`/domains/${domain}/actions`), { action: 'enable' })
      await api('PUT', T(`/domains/${domain}/nginx`), { config: 'server { }' })
      await api('GET', T(`/domains/${domain}/nginx`))

      const certificate = await api('POST', T(`/domains/${domain}/certificates`), { type: 'letsencrypt', enable: true })
      expect(certificate.data.attributes).toMatchObject({ type: 'letsencrypt', active: true, status: 'installed' })
      expect((await api('GET', org(`/sites/${site}`))).data.attributes.https).toBe(true)
      await api('GET', T(`/domains/${domain}/certificate`))
      await api('GET', T(`/domains/${domain}/certificates`))
      await api('GET', T(`/domains/${domain}/certificates/active`))
      await api('GET', T(`/domains/${domain}/certificates/${id(certificate)}`))
      expect((await api('GET', T('/certificates'))).data).toHaveLength(1)
      await api('POST', T(`/domains/${domain}/certificates/${id(certificate)}/actions`), { action: 'disable' })
      expect((await api('GET', org(`/sites/${site}`))).data.attributes.https).toBe(false)
      await api('DELETE', T(`/domains/${domain}/certificates/${id(certificate)}`))
      await api('DELETE', T(`/domains/${domain}`))
    })

    it('manages package credentials and heartbeats', async () => {
      await api('POST', T('/composer/credentials'), { repository: 'repo.packagist.com', username: 'token', password: 'composer-secret' })
      expect((await api('GET', T('/composer/credentials'))).data[0].attributes).toMatchObject({ repository: 'repo.packagist.com', password: 'composer-secret' })
      await api('GET', T('/composer/credentials/repo.packagist.com'))
      await api('PUT', T('/composer/credentials/repo.packagist.com'), { repository: 'repo.packagist.com', username: 'token', password: 'rotated' })
      await api('DELETE', T('/composer/credentials/repo.packagist.com'))

      await api('POST', T('/npm/credentials'), { registry: 'npm.pkg.github.com', token: 'npm-secret', scopes: ['@hqorgs'] })
      await api('GET', T('/npm/credentials'))
      await api('GET', T('/npm/credentials/npm.pkg.github.com'))
      await api('PUT', T('/npm/credentials/npm.pkg.github.com'), { registry: 'npm.pkg.github.com', token: 'rotated' })
      await api('DELETE', T('/npm/credentials/npm.pkg.github.com'))

      const heartbeat = await api('POST', T('/heartbeats'), { name: 'Nightly import', grace_period: 5, frequency: 1440 })
      expect(heartbeat.data.attributes.status).toBe('pending')
      await api('GET', T('/heartbeats'))
      await api('GET', T(`/heartbeats/${id(heartbeat)}`))
      await api('PUT', T(`/heartbeats/${id(heartbeat)}`), { name: 'Nightly import', grace_period: 10, frequency: 60 })
      await api('DELETE', T(`/heartbeats/${id(heartbeat)}`))
    })

    it('runs commands', async () => {
      const queued = await api('POST', T('/commands'), { command: 'php artisan migrate --force' })
      expect(queued.text).toBe('')
      const commands = await api('GET', T('/commands'))
      expect(commands.data[0].attributes).toMatchObject({ command: 'php artisan migrate --force', status: 'failed', exit_code: null })
      await api('GET', T(`/commands/${commands.data[0].id}`))
      expect((await api('GET', T(`/commands/${commands.data[0].id}/output`))).data.attributes.output).toContain('Nothing was run')
      await api('DELETE', T(`/commands/${commands.data[0].id}`))
    })

    it('deploys', async () => {
      const webhook = await api('POST', T('/webhooks'), { url: 'https://hooks.example.com/deployed' })
      expect(webhook.text).toBe('')
      const webhooks = await api('GET', T('/webhooks'))
      await api('GET', T(`/webhooks/${webhooks.data[0].id}`))
      await api('DELETE', T(`/webhooks/${webhooks.data[0].id}`))

      expect((await api('GET', T('/deployments/status'))).data.attributes.status).toBeNull()
      const deployment = await api('POST', T('/deployments'))
      expect(deployment.data.attributes).toMatchObject({ status: 'finished', type: 'manual' })
      expect(deployment.data.attributes.commit.branch).toBe('main')
      await api('POST', T('/deployments'))

      const latest = await api('GET', T('/deployments?sort=-created_at&page[size]=1'))
      expect(latest.data).toHaveLength(1)
      expect(Number(latest.data[0].id)).toBeGreaterThan(id(deployment))
      expect(latest.json.meta.next_cursor).toBeString()
      await api('GET', S('/deployments'))
      await api('GET', T(`/deployments/${id(deployment)}`))
      expect((await api('GET', T(`/deployments/${id(deployment)}/log`))).data.attributes.output).toContain('Would check out hqorgs/app at main')
      expect((await api('GET', T('/deployments/status'))).data.attributes.status).toBe('finished')
      await api('DELETE', T('/deployments/status'))

      expect((await api('GET', T('/deployments/script'))).data.attributes.content).toContain('/srv/app-example-com/releases')
      const script = await api('PUT', T('/deployments/script'), { content: 'git pull && composer install', auto_source: false })
      expect(script.data.attributes).toEqual({ content: 'git pull && composer install', auto_source: false })

      const hook = await api('GET', T('/deployments/deploy-hook'))
      expect(hook.data.attributes.url).toContain('/api/hooks/deploy/hook_')
      const rotated = await api('PUT', T('/deployments/deploy-hook'))
      expect(rotated.data.attributes.url).not.toBe(hook.data.attributes.url)

      await api('POST', T('/deployments/push-to-deploy'))
      expect((await api('GET', org(`/sites/${site}`))).data.attributes.quick_deploy).toBe(true)
      await api('DELETE', T('/deployments/push-to-deploy'))

      expect((await api('GET', T('/deploy-key'))).data.attributes.key).toBeNull()
      expect((await api('POST', T('/deploy-key'))).data.attributes.key).toStartWith('ssh-ed25519 ')
      await api('DELETE', T('/deploy-key'))
    })

    it('manages the Laravel integrations', async () => {
      await api('POST', T('/integrations/horizon'))
      const horizon = await api('GET', T('/integrations/horizon'))
      expect(horizon.data.attributes).toEqual({ enabled: true, horizon_installed: true })
      const processes = await api('GET', S('/background-processes'))
      expect(processes.data.map((process: any) => process.id)).toContain(horizon.data.relationships.backgroundProcess.data.id)
      await api('DELETE', T('/integrations/horizon'))
      expect((await api('GET', S('/background-processes'))).data).toHaveLength(0)

      await api('POST', T('/integrations/octane'), { port: '8000', server: 'frankenphp' })
      expect((await api('GET', T('/integrations/octane'))).data.attributes).toMatchObject({ enabled: true, port: 8000 })
      await api('DELETE', T('/integrations/octane'))

      await api('POST', T('/integrations/reverb'), { host: 'ws.example.com', port: '8080', connections: 1000 })
      expect((await api('GET', T('/integrations/reverb'))).data.attributes).toMatchObject({ enabled: true, host: 'ws.example.com', port: 8080, connections: 1000 })
      await api('DELETE', T('/integrations/reverb'))

      await api('POST', T('/integrations/inertia'))
      await api('GET', T('/integrations/inertia'))
      await api('POST', T('/integrations/pulse'))
      await api('GET', T('/integrations/pulse'))
      await api('DELETE', T('/integrations/pulse'))

      await api('POST', T('/integrations/laravel-maintenance'), { status: 503 })
      expect((await api('GET', T('/integrations/laravel-maintenance'))).data.attributes.enabled).toBe(true)
      expect((await api('GET', org(`/sites/${site}`))).data.attributes.maintenance_mode.enabled).toBe(true)
      await api('DELETE', T('/integrations/laravel-maintenance'))

      await api('POST', T('/integrations/laravel-scheduler'))
      const scheduler = await api('GET', T('/integrations/laravel-scheduler'))
      expect(scheduler.data.attributes.enabled).toBe(true)
      const jobs = await api('GET', T('/scheduled-jobs'))
      expect(jobs.data.map((job: any) => job.id)).toEqual([scheduler.data.relationships.job.data.id])
      await api('DELETE', T('/integrations/laravel-scheduler'))
    })

    it('manages site jobs, redirects and security rules', async () => {
      const job = await api('POST', T('/scheduled-jobs'), { command: 'php artisan inspire', user: 'forge', frequency: 'custom', cron: '*/5 * * * *' })
      await api('GET', T('/scheduled-jobs'))
      await api('GET', T(`/scheduled-jobs/${id(job)}`))
      await api('GET', T(`/scheduled-jobs/${id(job)}/output`))
      await api('DELETE', T(`/scheduled-jobs/${id(job)}`))

      await api('POST', T('/redirect-rules'), { from: '/old', to: '/new', type: 'permanent' })
      await api('POST', T('/redirect-rules'), { from: '/blog', to: 'https://blog.example.com', type: 'redirect' })
      const rules = await api('GET', T('/redirect-rules'))
      await api('GET', T(`/redirect-rules/${rules.data[0].id}`))
      await api('PUT', T('/redirect-rules/reorder'), { redirects: [Number(rules.data[1].id), Number(rules.data[0].id)] })
      expect((await api('GET', T('/redirect-rules'))).data.map((rule: any) => rule.attributes.from)).toEqual(['/blog', '/old'])
      const csv = await api('GET', T('/redirect-rules/export'))
      expect(csv.text).toBe('from,to,type\n/blog,https://blog.example.com,redirect\n/old,/new,permanent\n')
      const imported = await api('POST', T('/redirect-rules/import'), { file: 'from,to,type\n/a,/b,redirect\n/old,/x,redirect\nnope,/y,redirect\n', mode: 'append' })
      expect(imported.json.imported).toBe(1)
      expect(imported.json.duplicates).toHaveLength(1)
      expect(imported.json.invalid).toHaveLength(1)
      await api('DELETE', T(`/redirect-rules/${rules.data[0].id}`))

      const rule = await api('POST', T('/security-rules'), { name: 'Staging', path: '/admin', credentials: [{ username: 'staff', password: 'letmein' }] })
      expect(JSON.stringify(rule.json)).not.toContain('letmein')
      await api('GET', T('/security-rules'))
      await api('GET', T(`/security-rules/${id(rule)}`))
      await api('PUT', T(`/security-rules/${id(rule)}`), { name: 'Staging', credentials: [{ username: 'staff' }] })
      await api('DELETE', T(`/security-rules/${id(rule)}`))
    })

    it('removes the site and then the server', async () => {
      await api('DELETE', T())
      await api('DELETE', S())
    })
  })
})

describe('Forge contract: coverage', () => {
  it('called every operation in the contract', () => {
    const missing = forgeOperations.map(op => `${op.m} ${op.p}`).filter(key => !covered.has(key))
    expect(missing).toEqual([])
    expect(covered.size).toBe(279)
  })
})
