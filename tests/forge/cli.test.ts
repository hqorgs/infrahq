/**
 * The CLI end to end: real commands, the real client, and the real API
 * behind it, with only the terminal and SSH stood in for. Plus the pieces
 * the ported Forge CLI tests do not reach.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { application, authenticatedClient, CliAbort, commands, ConfigRepository, localFiles, parseArguments, parseSignature, PhpVersion, RemoteRepository, systemClock, TerminalIO } from '../../packages/forge-cli/src/index'
import { shellPath, shellWord } from '../../packages/forge-cli/src/remote'
import * as F from '../../packages/sdk/src/forge'
import { DEFAULT_BASE_URL, Forge } from '../../packages/sdk/src/forge'
import { CliTestCase } from './cli-port.harness'
import { BASE, bootForgeApi, forge as send, ORG, shutdownForgeApi, TOKEN } from './harness'

/** The 34 commands of laravel/forge-cli 2.x, with their aliases. */
const FORGE_CLI_COMMANDS: Record<string, string[]> = {
  'background-process:list': ['daemon:list'],
  'background-process:logs': ['daemon:logs'],
  'background-process:restart': ['daemon:restart'],
  'background-process:status': ['daemon:status'],
  'command': [],
  'database:logs': [],
  'database:restart': [],
  'database:shell': [],
  'database:status': [],
  'deploy': [],
  'deploy:logs': [],
  'env:pull': [],
  'env:push': [],
  'login': [],
  'logout': [],
  'nginx:logs': [],
  'nginx:restart': [],
  'nginx:status': [],
  'open': [],
  'organization:current': ['org:current'],
  'organization:list': ['org:list'],
  'organization:switch': ['org:switch'],
  'php:logs': [],
  'php:restart': [],
  'php:status': [],
  'server:current': ['current'],
  'server:list': [],
  'server:switch': ['switch'],
  'site:list': [],
  'site:logs': [],
  'ssh': [],
  'ssh:configure': [],
  'ssh:test': [],
  'tinker': [],
}

describe('forge CLI surface', () => {
  it('has every Forge CLI command and alias', () => {
    expect(application.all().map(command => command.name)).toEqual(Object.keys(FORGE_CLI_COMMANDS).sort())
    for (const [name, aliases] of Object.entries(FORGE_CLI_COMMANDS)) {
      expect(application.find(name)!.aliases ?? []).toEqual(aliases)
      for (const alias of aliases)
        expect(application.find(alias)).toBe(application.find(name)!)
    }
  })

  it('keeps the deploy defaults', () => {
    // Ported by hand from DeployCommandTest, which reads them out of Laravel's container.
    const deploy = application.find('deploy')!
    expect(deploy.options.find(option => option.name === 'interval')!.fallback).toBe('5')
    expect(deploy.options.find(option => option.name === 'timeout')!.fallback).toBe('900')
  })

  it('parses signatures the way Laravel does', () => {
    const parsed = parseSignature({ signature: 'site:logs {site? : The site name} {--f|follow : Follow} {--lines=10 : Lines} {type=error}', description: '', handle: async () => {} })
    expect(parsed.name).toBe('site:logs')
    expect(parsed.arguments).toEqual([
      { name: 'site', optional: true, fallback: null, description: 'The site name' },
      { name: 'type', optional: true, fallback: 'error', description: '' },
    ])
    expect(parsed.options).toEqual([
      { name: 'follow', short: 'f', takesValue: false, fallback: null, description: 'Follow' },
      { name: 'lines', short: null, takesValue: true, fallback: '10', description: 'Lines' },
    ])
    expect(parseArguments(parsed, ['example.com', '-f', '--lines', '20'])).toEqual({ 'site': 'example.com', '--follow': true, '--lines': '20' })
    expect(parseArguments(parsed, ['--lines=5', 'example.com', 'access'])).toEqual({ 'site': 'example.com', 'type': 'access', '--lines': '5' })
    expect(() => parseArguments(parsed, ['--nope'])).toThrow('The "--nope" option does not exist.')
    expect(() => parseArguments(parsed, ['a', 'b', 'c'])).toThrow('Too many arguments')
  })

  it('names PHP versions as Forge does', () => {
    // Ported from the Forge CLI's PhpVersionTest.
    for (const [given, release] of [['php56', '5.6'], ['php74', '7.4'], ['php80', '8.0'], ['php84', '8.4'], ['PHP 8.3', '8.3'], ['8.5', '8.5']] as const) {
      const version = PhpVersion.of(given)
      expect(version.release()).toBe(release)
      expect(version.binary()).toBe(`php${release}`)
      expect(version.forgeKey()).toBe(`php${release.replace('.', '')}`)
      expect(version.serviceName()).toBe(`php${release}-fpm`)
    }
  })

  it('reports an unknown command and a failure with exit code 1', async () => {
    const t = new CliTestCase()
    await t.run(async () => {
      expect(await application.run(['nope'], t.context())).toBe(1)
      expect(t.io.lines).toContain('Command "nope" is not defined.')
      t.config.forget('organization')
      expect(await application.run(['server:list'], t.context())).toBe(1)
      expect(t.io.lines).toContain('You have not selected an organization. Use the \'organization:switch\' command.')
      expect(await application.run(['list'], t.context())).toBe(0)
      expect(t.io.lines.join('\n')).toContain('deploy:logs')
    })
  })
})

describe('forge CLI settings', () => {
  const home = mkdtempSync(join(tmpdir(), 'forge-cli-config-'))
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  it('keeps settings in a private file', () => {
    // Ported from the Forge CLI's ConfigRepositoryTest, plus the file mode.
    const config = new ConfigRepository(join(home, 'nested', 'config.json'))
    expect(config.all()).toEqual({})
    expect(config.get('token')).toBeNull()
    expect(config.get('token', 'fallback')).toBe('fallback')
    config.set('token', 'abc').set('server', 4)
    expect(config.all()).toEqual({ token: 'abc', server: 4 })
    expect(statSync(config.path).mode & 0o777).toBe(0o600)
    expect(readFileSync(config.path, 'utf8')).toBe('{\n    "token": "abc",\n    "server": 4\n}')
    config.forget('server')
    expect(config.get('server')).toBeNull()
    config.flush()
    expect(existsSync(config.path)).toBe(false)
  })

  it('asks for a login before calling the API', async () => {
    // Ported from the Forge CLI's ForgeRepositoryTest.
    const config = new ConfigRepository(join(home, 'anonymous.json'))
    const client = authenticatedClient(new Forge(), config, {})
    expect(client.user!()).rejects.toThrow('Please authenticate using the \'login\' command before proceeding.')
  })

  it('reads FORGE_API_TOKEN and FORGE_API_BASE like the Forge CLI', async () => {
    const config = new ConfigRepository(join(home, 'env.json'))
    const seen: Array<{ url: string, authorization: string }> = []
    const forge = new Forge(null, async (url, init) => {
      seen.push({ url, authorization: init.headers.Authorization! })
      return new Response('{"data":{"id":"1","type":"users","attributes":{"email":"a@b.test"}}}')
    })
    await authenticatedClient(forge, config, { FORGE_API_TOKEN: 'from-env', FORGE_API_BASE: 'https://infra.example.com/api/forge' }).user!()
    config.set('token', 'from-config').set('base', 'https://saved.example.com/api/forge/')
    await authenticatedClient(forge, config, { FORGE_API_TOKEN: 'from-env' }).user!()
    expect(seen).toEqual([
      { url: 'https://infra.example.com/api/forge/user', authorization: 'Bearer from-env' },
      { url: 'https://saved.example.com/api/forge/user', authorization: 'Bearer from-config' },
    ])
  })
})

describe('forge CLI against the InfraHQ API', () => {
  let t: CliTestCase
  let workdir: string
  let serverId = 0
  let siteId = 0
  let processId = 0

  /** Run a command line as a user would type it, against the live API. */
  const forge = async (line: string, prepare: (io: CliTestCase['io']) => void = () => {}): Promise<{ code: number, io: CliTestCase['io'] }> => {
    const io = new (t.io.constructor as new () => CliTestCase['io'])()
    prepare(io)
    const client = new Forge(null, async (url, init) => {
      const response = await send(init.method, url.slice(BASE.length), init.body ? JSON.parse(init.body) : undefined, init.headers)
      return new Response(response.status === 204 ? null : response.text, { status: response.status, headers: response.headers })
    })
    const code = await application.run(line.split(' '), {
      ...t.context(),
      io,
      forge: authenticatedClient(client, t.config, { FORGE_API_BASE: BASE }),
      files: localFiles,
      time: systemClock,
      cwd: () => workdir,
    })
    return { code, io }
  }

  beforeAll(async () => {
    await bootForgeApi('cli')
    t = new CliTestCase()
    t.config.flush()
    workdir = mkdtempSync(join(tmpdir(), 'forge-cli-work-'))
    const created = await send('POST', `/orgs/${ORG}/servers`, { name: 'cli-web', provider: 'hetzner', type: 'app', ubuntu_version: '24.04', php_version: 'php84', database_type: 'mysql84' })
    serverId = Number(created.data.id)
    siteId = Number((await send('POST', `/orgs/${ORG}/servers/${serverId}/sites`, { type: 'laravel', name: 'cli.example.com', php_version: 'php84' })).data.id)
    const process = await send('POST', `/orgs/${ORG}/servers/${serverId}/background-processes`, { name: 'queue', command: 'php artisan queue:work', user: 'forge', processes: 1 })
    expect(process.status).toBe(202)
    processId = Number(process.data.id)
  })

  afterAll(async () => {
    rmSync(workdir, { recursive: true, force: true })
    await t.run(async () => {})
    shutdownForgeApi()
  })

  it('logs in and picks the only organization', async () => {
    const { code, io } = await forge(`login --token ${TOKEN}`)
    expect(code).toBe(0)
    expect(io.infos).toEqual(['Authenticated successfully as forge-tests@infrahq.test'])
    expect(t.config.get('organization')).toBe(ORG)
    expect((await forge('organization:current')).io.infos[0]).toContain(`(${ORG}) organization context.`)
    expect((await forge('org:list')).io.tables[0]!.headers).toEqual(['Name', 'Slug'])
  })

  it('rejects a bad token with what the server said', async () => {
    const token = t.config.get('token')
    t.config.set('token', 'ihq_not-a-token')
    const { code, io } = await forge('server:list')
    t.config.set('token', token)
    expect(code).toBe(1)
    // Laravel's CLI says it in these words.
    expect(io.lines).toEqual(['Your API Token is invalid.'])
  })

  it('switches server and lists what is on it', async () => {
    expect((await forge('server:current')).io.lines).toEqual(['You have not selected a server. Use the \'server:switch\' command.'])
    const switched = await forge('server:switch cli-web')
    expect(switched.io.infos).toEqual(['Current server context changed successfully to cli-web'])
    expect(t.config.get('server')).toBe(serverId)
    expect((await forge('current')).io.infos).toEqual(['You are currently within the cli-web server context.'])

    const servers = (await forge('server:list')).io.tables[0]!
    expect(servers.headers).toEqual(['ID', 'Name', 'IP Address'])
    expect(servers.rows.map(row => row[1])).toContain('cli-web')
    expect((await forge('site:list')).io.tables[0]).toEqual({ headers: ['ID', 'Name', 'PHP'], rows: [[String(siteId), 'cli.example.com', 'php84']] })
    expect((await forge('daemon:list')).io.tables[0]!.rows[0]!.slice(1)).toEqual(['php artisan queue:work', 'Running'])
  })

  it('pushes and pulls the environment file', async () => {
    const file = join(workdir, '.env.production')
    writeFileSync(file, 'APP_ENV=production\nAPP_DEBUG=false\n')
    const pushed = await forge(`env:push cli.example.com ${file}`)
    expect(pushed.io.infos).toEqual(['Environment variables uploaded successfully to cli.example.com', 'You may need to deploy the site for the new variables to take effect.'])

    const pulled = await forge('env:pull cli.example.com')
    expect(pulled.io.infos).toEqual([`Environment variables written to .env.forge.${siteId}`])
    expect(readFileSync(join(workdir, `.env.forge.${siteId}`), 'utf8')).toBe('APP_ENV=production\nAPP_DEBUG=false\n')
  })

  it('deploys, shows the log and runs a command', async () => {
    const deployed = await forge('deploy cli.example.com --interval 0')
    expect(deployed.io.lines.filter(line => !line.startsWith('  ▕ ') && line !== '')).toEqual([deployed.io.infos[0]!])
    expect(deployed.code).toBe(0)
    expect(deployed.io.infos[0]).toMatch(/^Site deployed successfully\. \(\d+s\)$/)
    expect(deployed.io.tables[0]!.rows[0]![1]).toBe('https://cli.example.com')
    expect(deployed.io.lines.some(line => line.startsWith('  ▕ '))).toBe(true)

    const logs = await forge('deploy:logs cli.example.com')
    expect(logs.code).toBe(0)
    expect(logs.io.lines.filter(line => line.startsWith('  ▕ ')).length).toBeGreaterThan(0)

    // Nobody connected this server, and the CLI is told so rather than given a made-up success.
    const ran = await forge('command cli.example.com --command=uptime')
    expect(ran.code).toBe(1)
    expect(ran.io.infos).toEqual([])
    expect(ran.io.lines.some(line => line.includes('Nothing was run'))).toBe(true)
  })

  it('restarts services and background processes', async () => {
    const nginx = await forge('nginx:restart', io => io.prompts.push({ kind: 'confirm', label: 'The sites may become unavailable while the Nginx service restarts. Continue?', answer: 'yes' }))
    expect(nginx.io.infos).toEqual(['Nginx restart initiated successfully.'])
    const php = await forge('php:restart 8.4', io => io.prompts.push({ kind: 'confirm', label: 'The sites may become unavailable while the PHP 8.4 service restarts. Continue?', answer: 'yes' }))
    expect(php.io.infos).toEqual(['PHP 8.4 restart initiated successfully.'])
    const database = await forge('database:restart', io => io.prompts.push({ kind: 'confirm', label: 'The database may become unavailable while the MySQL service restarts. Continue?', answer: 'no' }))
    expect(database.io.infos).toEqual([])

    const restarted = await forge('daemon:restart', io => io.prompts.push({ kind: 'search', label: 'Which background process would you like to restart', search: 'queue', answers: { [processId]: 'php artisan queue:work' }, answer: processId }))
    expect(restarted.io.infos).toEqual(['Background process restart initiated successfully.'])
    expect((await forge(`daemon:status ${processId}`)).io.infos).toEqual(['The background process is running.'])
    const events = await send('GET', `/orgs/${ORG}/servers/${serverId}/events`)
    expect(events.data.map((event: any) => event.attributes.description)).toEqual(expect.arrayContaining(['Restarting Nginx.', 'Restarting PHP 8.4.']))
  })

  it('logs out, and remembers which InfraHQ it was', async () => {
    const base = t.config.get('base')
    expect((await forge('logout')).io.infos).toEqual(['Logged out successfully'])
    expect([t.config.get('token'), t.config.get('organization'), t.config.get('server')]).toEqual([null, null, null])
    // Logging in again sends the next token to the same address, not to a default one.
    expect(t.config.get('base')).toBe(base)
    expect((await forge('organization:list')).io.lines).toEqual(['Please authenticate using the \'login\' command before proceeding.'])
  })

  it('declares all 34 commands', () => {
    expect(commands).toHaveLength(34)
  })
})

describe('the ssh command line', () => {
  it('gives ssh arguments ssh accepts', async () => {
    // A stand-in named ssh writes down what it was given and succeeds.
    const dir = mkdtempSync(join(tmpdir(), 'forge-ssh-'))
    const seen = join(dir, 'argv')
    writeFileSync(join(dir, 'ssh'), `#!/bin/sh\nfor argument in "$@"; do printf '%s\\n' "$argument" >> ${seen}; done\nprintf -- '---\\n' >> ${seen}\n`)
    chmodSync(join(dir, 'ssh'), 0o755)
    const path = process.env.PATH
    process.env.PATH = `${dir}:${path}`
    try {
      const remote = new RemoteRepository(join(dir, 'sockets'))
      remote.resolveServerUsing(async () => ({ ipAddress: '198.51.100.7', sshPort: 2222 }))
      remote.resolvePrivateKeyUsing(() => '/keys/id')
      expect((await remote.exec('systemctl is-active --quiet nginx'))[0]).toBe(0)
    }
    finally {
      process.env.PATH = path
    }
    const [probe, command] = readFileSync(seen, 'utf8').split('---\n').map(call => call.split('\n').filter(Boolean))
    rmSync(dir, { recursive: true, force: true })

    // The connection test is Forge's `ssh ... -t forge@host -t exit 0`.
    expect(probe!.slice(-5)).toEqual(['2222', '-t', 'forge@198.51.100.7', '-t', 'exit 0'])
    expect(command!.slice(-3)).toEqual(['-t', 'forge@198.51.100.7', 'systemctl is-active --quiet nginx'])
    expect(probe).toContain('IdentitiesOnly=yes')
    expect(probe![probe!.indexOf('-i') + 1]).toBe('/keys/id')
    // ssh reads an argument that starts with a dash as a row of option
    // letters: "-t exit 0" in one piece is a usage error, not a connection.
    for (const argument of [...probe!, ...command!])
      expect(argument.startsWith('-') && argument.includes(' ')).toBe(false)
  })
})

/** A stand-in for ssh on PATH, which answers by the command it was given and writes down its arguments. */
function fakeSsh(script: string): { dir: string, calls: () => string[][], restore: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'forge-ssh-'))
  const seen = join(dir, 'argv')
  writeFileSync(join(dir, 'ssh'), `#!/bin/sh\nfor argument in "$@"; do printf '%s\\n' "$argument" >> ${seen}; done\nprintf -- '---\\n' >> ${seen}\nlast=""\nfor argument in "$@"; do last="$argument"; done\n${script}\n`)
  chmodSync(join(dir, 'ssh'), 0o755)
  const path = process.env.PATH
  process.env.PATH = `${dir}:${path}`
  return {
    dir,
    calls: () => existsSync(seen) ? readFileSync(seen, 'utf8').split('---\n').filter(Boolean).map(call => call.split('\n').filter(Boolean)) : [],
    restore: () => {
      process.env.PATH = path
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

describe('what this CLI does differently from Laravel\'s, on purpose', () => {
  const password = 'p@ss\'word"1 $(id); rm -rf ~'
  const stored = '/tmp/forge-db.Ab12Cd34'
  const handOver = 'umask 077 && file=$(mktemp /tmp/forge-db.XXXXXXXX) && cat > "$file" && echo "$file"'

  it('hands a database password to the server on standard input, never on a command line', async () => {
    const t = new CliTestCase()
    await t.run(async () => {
      t.client.shouldReceive('server').with('personal', 1).andReturn(new F.Server({ id: 1, name: 'production', databaseType: 'mysql', ipAddress: '203.0.113.5' }))
      t.client.shouldReceive('databases').with('personal', 1).andReturn(t.fakePaginator([new F.Database({ id: 1, name: 'forge-default-database' })]))
      t.remote.shouldReceive('exec').with(handOver, password).andReturn([0, [stored]])
      t.remote.shouldReceive('passthru').with(`MYSQL_PWD="$(cat ${stored})"; rm -f ${stored}; export MYSQL_PWD; exec mysql -u forge forge-default-database`).andReturn(0)
      await t.artisan('database:shell').expectsPromptsInfo('Establishing shell connection to production@forge-default-database database').expectsQuestion('Enter the password for database user forge', password).run()
    })
  })

  it('connects to Postgres over TCP, quotes what needs it, and returns the shell\'s exit code', async () => {
    const t = new CliTestCase()
    await t.run(async () => {
      t.client.shouldReceive('server').with('personal', 1).andReturn(new F.Server({ id: 1, name: 'production', databaseType: 'postgres16', ipAddress: '203.0.113.5' }))
      t.remote.shouldReceive('exec').with(handOver, 'secret').andReturn([0, [stored]])
      t.remote.shouldReceive('passthru').with(`PGPASSWORD="$(cat ${stored})"; rm -f ${stored}; export PGPASSWORD; exec psql -h 127.0.0.1 -U 'shop owner' shop`).andReturn(2)
      await t.artisan('database:shell', { 'database': 'shop', '--user': 'shop owner' }).expectsPromptsInfo('Establishing shell connection to production@shop database').expectsQuestion('Enter the password for database user shop owner', 'secret').assertExitCode(2).run()
    })
  })

  it('stops when the server would not take the password', async () => {
    const t = new CliTestCase()
    await t.run(async () => {
      t.client.shouldReceive('server').with('personal', 1).andReturn(new F.Server({ id: 1, name: 'production', databaseType: 'mysql', ipAddress: '203.0.113.5' }))
      t.remote.shouldReceive('exec').with(handOver, 'secret').andReturn([1, ['mktemp: failed']])
      await t.artisan('database:shell', { database: 'shop' }).expectsPromptsInfo('Establishing shell connection to production@shop database').expectsQuestion('Enter the password for database user forge', 'secret').run()
    }, 'Unable to hand the password to the server.')
  })

  it('asks systemd about postgresql, the name its service has', async () => {
    const t = new CliTestCase()
    await t.run(async () => {
      t.client.shouldReceive('server').with('personal', 1).andReturn(new F.Server({ id: 1, databaseType: 'postgres16' }))
      t.remote.shouldReceive('exec').with('systemctl is-active --quiet postgresql').andReturn([0])
      await t.artisan('database:status').expectsPromptsInfo('The database is up and running').run()
    })
  })

  it('will not start tinker on a site without PHP', async () => {
    const t = new CliTestCase()
    await t.run(async () => {
      t.client.shouldReceive('server').with('personal', 1).andReturn(new F.Server({ id: 1 }))
      t.client.shouldReceive('serverSites').with('personal', 1).andReturn(t.fakePaginator([new F.Site({ id: 2, name: 'static.test' })]))
      t.client.shouldReceive('organizationSite').with('personal', 2).andReturn(new F.Site({ id: 2, name: 'static.test', phpVersion: null, user: 'forge' }))
      await t.artisan('tinker', { site: 2 }).run()
    }, 'This site does not run PHP.')
  })

  it('refuses a login address that is not one', async () => {
    const t = new CliTestCase()
    await t.run(async () => {
      await t.artisan('login', { '--url': 'infra.example.com', '--token': 'abc' }).run()
    }, '"infra.example.com" is not an address. Give it in full, such as https://infra.example.com.')
  })

  it('does not send a Laravel Forge token to a default address', async () => {
    const home = mkdtempSync(join(tmpdir(), 'forge-cli-token-'))
    const seen: Array<[string, string]> = []
    const client = new Forge('', async (url, init) => {
      seen.push([String(url), init.headers.Authorization!])
      return new Response(JSON.stringify({ data: [] }), { headers: { 'content-type': 'application/json' } })
    })
    try {
      const config = new ConfigRepository(join(home, 'config.json'))
      await expect(authenticatedClient(client, config, { FORGE_API_TOKEN: 'forge-token' }).organizations!()).rejects.toThrow('FORGE_API_TOKEN is set but no InfraHQ address is.')
      expect(seen).toEqual([])
      // With an address chosen for it, or with a token meant for InfraHQ, the request goes.
      await authenticatedClient(client, config, { FORGE_API_TOKEN: 'forge-token', FORGE_API_BASE: 'https://infra.example.com/api/forge' }).organizations!()
      await authenticatedClient(client, config, { INFRAHQ_API_TOKEN: 'infrahq-token' }).organizations!()
      expect(seen.map(([url, auth]) => [new URL(url).origin, auth])).toEqual([
        ['https://infra.example.com', 'Bearer forge-token'],
        [new URL(DEFAULT_BASE_URL).origin, 'Bearer infrahq-token'],
      ])
    }
    finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('takes Symfony\'s global options anywhere, and answers with defaults under -n', async () => {
    const out = new PassThrough() as unknown as NodeJS.WriteStream
    const input = Object.assign(new PassThrough(), { isTTY: true }) as unknown as NodeJS.ReadStream
    let written = ''
    ;(out as unknown as PassThrough).on('data', chunk => void (written += String(chunk)))
    const io = new TerminalIO(out, input)
    const t = new CliTestCase()
    const ctx = { ...t.context(), io }
    expect(await application.run(['-q', 'list', '--no-ansi'], ctx)).toBe(0)
    expect(written).toBe('')
    io.configure({ quiet: false })
    // No question is put: the default is the answer, as Laravel's prompts give it.
    io.configure({ interactive: false })
    expect(await io.confirm('Restart nginx?')).toBe(true)
    expect(await io.confirm('Delete it?', false)).toBe(false)
    expect(await io.text('Name', 'forge')).toBe('forge')
    await expect(io.text('Token')).rejects.toThrow('there is no terminal to ask on')
    expect(await application.run(['-n', '--version'], ctx)).toBe(0)
  })

  it('ends with exit code 130 when a question is answered with Control+C', async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true }) as unknown as NodeJS.ReadStream
    const io = new TerminalIO(new PassThrough() as unknown as NodeJS.WriteStream, input)
    const asked = io.text('Which server')
    ;(input as unknown as PassThrough).end()
    const error = await asked.then(() => null, (reason: unknown) => reason)
    expect(error).toBeInstanceOf(CliAbort)
    expect((error as CliAbort).code).toBe(130)
  })

  it('prints log lines as they are, tags and indentation included', () => {
    let written = ''
    const out = new PassThrough() as unknown as NodeJS.WriteStream
    ;(out as unknown as PassThrough).on('data', chunk => void (written += String(chunk)))
    new TerminalIO(out, new PassThrough() as unknown as NodeJS.ReadStream).line('  <error>render() returned </> in App.tsx')
    expect(written).toBe('  <error>render() returned </> in App.tsx\n')
  })

  it('quotes for the remote shell only what needs it', () => {
    expect(shellWord('/home/forge/example.com')).toBe('/home/forge/example.com')
    expect(shellWord('my site')).toBe('\'my site\'')
    expect(shellWord('it\'s; reboot')).toBe('\'it\'\\\'\'s; reboot\'')
    expect(shellPath('/home/forge/example.com/storage/logs/*.log')).toBe('/home/forge/example.com/storage/logs/*.log')
    expect(shellPath('/home/forge/my site/storage/logs/*.log')).toBe('\'/home/forge/my site/storage/logs/\'*.log')
    expect(shellPath('/home/forge/x/$(reboot).log')).toBe('\'/home/forge/x/$(reboot).log\'')
  })
})

describe('the ssh connection, against a stand-in ssh', () => {
  it('follows a log line by line, without a terminal, and drops only the banner', async () => {
    const ssh = fakeSsh(`case "$last" in
  "exit 0") echo "Welcome to the box"; exit 0;;
  ls*) exit 0;;
  tail*) printf 'Welcome to the box\\nfirst li'; sleep 0.3; printf 'ne\\n  indented line\\n'; exit 0;;
esac`)
    const shown: string[] = []
    try {
      const remote = new RemoteRepository(join(ssh.dir, 'sockets'))
      remote.resolveServerUsing(async () => ({ ipAddress: '198.51.100.7', sshPort: 22 }))
      const [code, output] = await remote.tail('/home/forge/my site/storage/logs/*.log', chunk => shown.push(chunk), ['-f'])
      expect(code).toBe(0)
      expect(output).toEqual(['first line', '  indented line'])
      expect(shown.join('\n')).toBe('first line\n  indented line')
      const tail = ssh.calls().at(-1)!
      // ssh gets no terminal, and the path is quoted while its glob is left to the shell.
      expect(tail).toContain('-T')
      expect(tail).not.toContain('-t')
      expect(tail.at(-1)).toBe('tail -n 500 -f "$(ls -1td \'/home/forge/my site/storage/logs/\'*.log 2>/dev/null | head -n1)"')
      // A server seen before has to show the same host key.
      expect(tail).toContain('StrictHostKeyChecking=accept-new')
    }
    finally {
      ssh.restore()
    }
  })

  it('says why it could not connect, and checks the user a key was added for', async () => {
    const ssh = fakeSsh(`case " $* " in
  *LogLevel=ERROR*) echo "deploy@198.51.100.7: Permission denied (publickey)." >&2; exit 255;;
esac
exit 255`)
    try {
      const remote = new RemoteRepository(join(ssh.dir, 'sockets'))
      remote.resolveServerUsing(async () => ({ ipAddress: '198.51.100.7', sshPort: 22 }))
      remote.connectAs('deploy')
      await expect(remote.ensureSshIsConfigured()).rejects.toThrow('Unable to connect to remote server. Maybe run [ssh:configure] to configure an SSH Key?\ndeploy@198.51.100.7: Permission denied (publickey).')
      expect(ssh.calls()[0]).toContain('deploy@198.51.100.7')
    }
    finally {
      ssh.restore()
    }
  })

  it('tests a key over a connection of its own', async () => {
    const ssh = fakeSsh('exit 0')
    try {
      const remote = new RemoteRepository(join(ssh.dir, 'sockets'))
      remote.resolveServerUsing(async () => ({ ipAddress: '198.51.100.7', sshPort: 22 }))
      remote.resolvePrivateKeyUsing(() => '/keys/ci', { share: false })
      await remote.ensureSshIsConfigured()
      expect(ssh.calls()[0]).toContain('ControlPath=none')
      expect(ssh.calls()[0]).not.toContain('ControlMaster=auto')
    }
    finally {
      ssh.restore()
    }
  })

  it('says so when there is no ssh at all', async () => {
    const path = process.env.PATH
    process.env.PATH = mkdtempSync(join(tmpdir(), 'forge-no-ssh-'))
    try {
      const remote = new RemoteRepository(join(tmpdir(), 'unused'))
      remote.resolveServerUsing(async () => ({ ipAddress: '198.51.100.7', sshPort: 22 }))
      await expect(remote.ensureSshIsConfigured()).rejects.toThrow('ssh is not installed on this machine.')
    }
    finally {
      rmSync(process.env.PATH!, { recursive: true, force: true })
      process.env.PATH = path
    }
  })
})

