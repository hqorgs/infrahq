/**
 * Linked servers: what InfraHQ does on a machine it can reach over SSH.
 *
 * ssh itself is replaced here by a recorder, so these run anywhere and show
 * which script each API call sends, in what order, and how the answer is
 * turned into statuses. `scripts/forge-real.ts` is the other half: the same
 * calls against a real Ubuntu machine, checked on the machine.
 */
import type { RemoteResult, RemoteTarget } from '../../app/Services/Compat/Forge/remote'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { act, addressClass, Captured, QUEUE_LIMIT, recoverInterrupted, remoteSettled, setRemoteRunner } from '../../app/Services/Compat/Forge/remote'
import { serverById } from '../../app/Services/Compat/Forge/context'
import * as scripts from '../../app/Services/Compat/Forge/remote-scripts'
import { getRecordById, insertRecord, patchRecord } from '../../app/Services/Compat/Forge/store'
import { bootForgeApi, forge, makeServer, org, shutdownForgeApi, TEAM } from './harness'

interface Run { target: RemoteTarget, script: string }

const runs: Run[] = []
/** Decides how a script goes; the default is success with a line of output. */
let answer: (script: string, target: RemoteTarget) => Partial<RemoteResult> | Promise<Partial<RemoteResult>> = () => ({})

/** Says something as the script that is running now, before it has finished. */
let say: (soFar: string) => void = () => {}

function record(): void {
  setRemoteRunner(async (target, script, _timeoutMs, onOutput) => {
    runs.push({ target, script })
    say = soFar => onOutput?.(soFar)
    const given = await answer(script, target)
    return { ok: true, exitCode: 0, output: 'done on the server', durationMs: 1, hostKey: '[203.0.113.9]:22 ssh-ed25519 AAAAhostkey\n', ...given }
  })
}

/** Waits for work that was queued to get as far as `reached` says. */
async function until(reached: () => boolean): Promise<void> {
  for (let tries = 0; !reached() && tries < 500; tries++)
    await Bun.sleep(1)
  expect(reached()).toBe(true)
}

/** Scripts carry file contents and SQL as base64; this reads them back. */
function decoded(script: string): string {
  return script.replace(/printf %s '([A-Za-z0-9+/=]+)' \| base64 -d/g, (_, blob: string) => `<<${Buffer.from(blob, 'base64').toString()}>>`)
}

let address = 0
/** A custom server at an address InfraHQ may reach, linked and provisioned. */
async function linkedServer(custom: Record<string, unknown> = {}): Promise<{ id: number, base: string, publicKey: string }> {
  const created = await forge('POST', org('/servers'), {
    name: `linked-${++address}`,
    provider: 'custom',
    type: 'app',
    ubuntu_version: '24.04',
    custom: { ip_address: `198.18.0.${address}`, ...custom },
  })
  expect(created.status).toBe(202)
  await remoteSettled()
  return { id: Number(created.data.id), base: org(`/servers/${created.data.id}`), publicKey: created.data.attributes.local_public_key }
}

/** Keys, firewall rules and commands are created without a body in reply, so they are found by name. */
async function named(path: string, name: string): Promise<any> {
  const listed = await forge('GET', `${path}?page[size]=200`)
  return listed.data.find((entry: any) => entry.attributes.name === name || entry.attributes.command === name)
}

/** A site, read where the API serves one. */
/** Redirect rules are created without a body in reply, so they are found by where they send from. */
async function redirectFrom(path: string, from: string): Promise<any> {
  const listed = await forge('GET', `${path}/redirect-rules?page[size]=200`)
  return listed.data.find((entry: any) => entry.attributes.from === from)
}

async function siteAttributes(path: string): Promise<any> {
  return (await forge('GET', org(`/sites/${path.split('/').pop()}`))).data.attributes
}

async function linkedSite(base: string, body: Record<string, unknown> = {}): Promise<string> {
  const created = await forge('POST', `${base}/sites`, { type: 'static-html', name: `site-${++address}.example.com`, ...body })
  expect(created.status).toBe(202)
  await remoteSettled()
  return `${base}/sites/${created.data.id}`
}

describe('scripts for a linked server', () => {
  it('never splices a caller\'s value into a script as code', () => {
    const site = { domain: 'a.test', user: 'forge', webDirectory: '/public', php: null }
    expect(() => scripts.siteRoot({ domain: 'a.test; rm -rf /', user: 'forge' })).toThrow('Refusing to run')
    expect(() => scripts.siteRoot({ domain: 'a.test', user: 'forge$(id)' })).toThrow('Refusing to run')
    expect(() => scripts.nginxConfig({ ...site, webDirectory: '/../../etc' })).toThrow('not a path below the site')
    expect(() => scripts.nginxConfig({ ...site, php: '8.4; reboot' })).toThrow('Refusing to run')
    expect(() => scripts.addFirewallRule({ type: 'allow', port: '80; reboot', ipAddress: null })).toThrow('Refusing to run')
    expect(() => scripts.addFirewallRule({ type: 'allow', port: '80', ipAddress: '1.2.3.4 && reboot' })).toThrow('Refusing to run')
    expect(() => scripts.addSshKey('forge', 'ssh-ed25519 AAAA$(reboot) me')).toThrow('Refusing to run')
    expect(() => scripts.addJob({ id: 1, name: 'x', user: 'forge', schedule: '* * * * *\n* * * * * root reboot', command: 'true' })).toThrow('Refusing to run')
    expect(() => scripts.addJob({ id: 1, name: 'x', user: 'forge', schedule: '* * * * *', command: 'true\n* * * * * root reboot' })).toThrow('one line')
    // A sixth word in the schedule is the user cron runs the job as.
    expect(() => scripts.addJob({ id: 1, name: 'x', user: 'forge', schedule: '* * * * * root touch', command: '/x' })).toThrow('is not five cron fields')
    expect(scripts.addJob({ id: 1, name: 'x', user: 'forge', schedule: '@reboot', command: 'true' })).toContain('base64 -d')
    expect(() => scripts.addDaemon({ id: 1, user: 'forge', command: 'a\n[program:evil]', directory: null, processes: 1, startsecs: 1, stopwaitsecs: 5, stopsignal: null })).toThrow('one command')
    expect(() => scripts.createDatabase('shop; DROP DATABASE prod')).toThrow('Refusing to run')
    expect(() => scripts.createDatabaseUser('app"; DROP ROLE postgres; --', 'x', [], false)).toThrow('Refusing to run')
    expect(() => scripts.installPhp('8.4 && reboot')).toThrow('Refusing to run')
    expect(() => scripts.service('nginx', 'destroy')).toThrow('no such service action')
    expect(() => scripts.repositoryUrl('github', 'a/b; reboot')).toThrow('Refusing to run')
    expect(() => scripts.installRepository(site, 'https://github.com/a/b.git', 'main; reboot')).toThrow('Refusing to run')
  })

  it('quotes what it cannot check', () => {
    expect(scripts.q('it\'s $HOME `id`')).toBe('\'it\'\\\'\'s $HOME `id`\'')
    // File contents travel encoded, so nothing in them is read by the shell.
    const env = scripts.writeEnvironment({ domain: 'a.test', user: 'forge' }, 'KEY="$(reboot)"\n')
    expect(env).not.toContain('reboot')
    expect(decoded(env)).toContain('<<KEY="$(reboot)"\n>> > \'/home/forge/a.test/.env\'')
    expect(env).toContain('chmod 600 \'/home/forge/a.test/.env\'')
  })

  it('escapes a password for the engine it is given to', () => {
    const user = decoded(scripts.createDatabaseUser('app', 'a\'b\\c', ['shop'], false))
    // MySQL reads a backslash as an escape; Postgres takes it as written.
    expect(user).toContain('CREATE USER IF NOT EXISTS \'app\'@\'%\' IDENTIFIED BY \'a\'\'b\\\\c\';')
    expect(user).toContain('ALTER ROLE "app" WITH LOGIN PASSWORD \'a\'\'b\\c\';')
    expect(user).toContain('<<GRANT ALL ON SCHEMA public TO "app";>> | sudo -u postgres psql -q -v ON_ERROR_STOP=1 -d shop')
    const readOnly = decoded(scripts.createDatabaseUser('ro', 'x', ['shop'], true))
    expect(readOnly).toContain('GRANT SELECT ON `shop`.* TO \'ro\'@\'%\';')
    expect(readOnly).toContain('GRANT SELECT ON ALL TABLES IN SCHEMA public TO "ro";')
    expect(readOnly).not.toContain('ALL PRIVILEGES')
  })

  it('writes cron and supervisor files in their own syntax', () => {
    const job = decoded(scripts.addJob({ id: 7, name: 'Backup', user: 'forge', schedule: '0 3 * * *', command: 'tar czf backup-$(date +%F).tgz .' }))
    // cron reads a bare % as a newline.
    expect(job).toContain('<<# Backup\n0 3 * * * forge tar czf backup-$(date +\\%F).tgz . > /home/forge/.forge/scheduled-7.log 2>&1\n>> > \'/etc/cron.d/forge-job-7\'')
    const daemon = decoded(scripts.addDaemon({ id: 9, user: 'forge', command: 'php artisan queue:work --name=%h', directory: '/home/forge/a.test', processes: 3, startsecs: 1, stopwaitsecs: 15, stopsignal: 'TERM' }))
    expect(daemon).toContain('[program:daemon-9]\ncommand=php artisan queue:work --name=%%h\ndirectory=/home/forge/a.test\nuser=forge\nnumprocs=3\n')
    expect(daemon).toContain('stdout_logfile=/home/forge/.forge/daemon-9.log')
    expect(daemon).toContain('supervisorctl status \'daemon-9:*\' | grep -q RUNNING')
  })

  it('gives a static site and a PHP site the configuration each needs', () => {
    const plain = scripts.nginxConfig({ domain: 'a.test', user: 'forge', webDirectory: '/', php: null })
    expect(plain).toContain('root /home/forge/a.test;')
    expect(plain).toContain('try_files $uri $uri/ =404;')
    expect(plain).not.toContain('fastcgi')
    const php = scripts.nginxConfig({ domain: 'b.test', user: 'shop', webDirectory: '/public', php: '8.4' })
    expect(php).toContain('root /home/shop/b.test/public;')
    expect(php).toContain('try_files $uri $uri/ /index.php?$query_string;')
    expect(php).toContain('fastcgi_pass unix:/var/run/php/php8.4-fpm.sock;')
  })

  it('writes one configuration for every name, certificate, redirect and protected path a site has', () => {
    const site = { domain: 'a.test', user: 'forge', webDirectory: '/public', php: '8.4' }
    const tls = { certificate: '/etc/nginx/ssl/a.test/7/server.crt', key: '/etc/nginx/ssl/a.test/7/server.key' }
    const config = scripts.nginxConfig(site, {
      domains: [{ name: 'a.test', www: 'from-www', tls }, { name: 'b.test' }, { name: 'c.test', www: 'to-www', wildcard: true }],
      redirects: [{ from: '/old', to: '/new', type: 'permanent' }, { from: '^/blog/(.*)$', to: 'https://blog.a.test/$1', type: 'redirect' }],
      protect: [{ name: 'Staff only', path: '/admin', file: '/etc/nginx/forge-auth/a.test/3' }],
    })
    // The names without a certificate share a server; www.c.test is the one served for c.test.
    expect(config).toContain('    listen 80;\n    listen [::]:80;\n    server_name b.test www.c.test *.c.test;\n    root /home/forge/a.test/public;')
    // The name with a certificate is served over HTTPS, and plain HTTP sends there.
    expect(config).toContain('    server_name a.test www.a.test;\n    location ^~ /.well-known/acme-challenge/ { root /home/forge/a.test/public; default_type text/plain; }\n    location / { return 301 https://a.test$request_uri; }')
    expect(config).toContain('    listen 443 ssl http2;\n    listen [::]:443 ssl http2;\n    ssl_certificate /etc/nginx/ssl/a.test/7/server.crt;\n    ssl_certificate_key /etc/nginx/ssl/a.test/7/server.key;\n    ssl_protocols TLSv1.2 TLSv1.3;\n    server_name a.test;')
    expect(config).toContain('    server_name www.a.test;\n    return 301 https://a.test$request_uri;')
    expect(config).toContain('    rewrite ^/old /new permanent;\n    rewrite ^/blog/(.*)$ https://blog.a.test/$1 redirect;')
    expect(config).toContain('    location /admin {\n        auth_basic "Staff only";\n        auth_basic_user_file /etc/nginx/forge-auth/a.test/3;\n        try_files $uri $uri/ /index.php?$query_string;\n    }')
    // Logs keep the name the site was made with.
    expect(config).toContain('access_log /var/log/nginx/a.test-access.log;')
    // Every server opened is closed.
    expect(config.match(/^server \{$/gm)!.length).toBe(config.match(/^\}$/gm)!.length)

    const whole = scripts.nginxConfig(site, { protect: [{ name: 'x"; evil', path: null, file: '/etc/nginx/forge-auth/a.test/4' }] })
    expect(whole).toContain('    auth_basic "Restricted";\n    auth_basic_user_file /etc/nginx/forge-auth/a.test/4;\n    location ^~ /.well-known/acme-challenge/ { auth_basic off; }')

    expect(() => scripts.nginxConfig(site, { redirects: [{ from: '/a', to: '/b; } server { listen 81', type: 'redirect' }] })).toThrow('Refusing to run')
    expect(() => scripts.nginxConfig(site, { redirects: [{ from: '/a {', to: '/b', type: 'redirect' }] })).toThrow('Refusing to run')
    expect(() => scripts.nginxConfig(site, { protect: [{ path: '/admin { }', file: '/etc/nginx/forge-auth/a.test/3' }] })).toThrow('Refusing to run')
    expect(() => scripts.nginxConfig(site, { domains: [{ name: 'a.test', tls: { certificate: '/etc/x; include /etc/shadow', key: '/k' } }] })).toThrow('Refusing to run')
    expect(() => scripts.nginxConfig(site, { domains: [{ name: 'a.test evil.test' }] })).toThrow('Refusing to run')
  })

  it('hashes passwords on the server and checks a key against its certificate', () => {
    const files = scripts.passwordFiles('a.test', [{ file: '/etc/nginx/forge-auth/a.test/3', credentials: [{ username: 'ada', password: 's3cret\'"$(id)' }] }])
    expect(files).not.toContain('s3cret')
    expect(files).toContain(`printf '%s:%s\\n' 'ada' "$(printf %s '${Buffer.from('s3cret\'"$(id)').toString('base64')}' | base64 -d | openssl passwd -6 -stdin)" >> /etc/nginx/forge-auth/a.test/3.next`)
    // Files of rules that no longer exist are removed.
    expect(files).toContain('find /etc/nginx/forge-auth/a.test -maxdepth 1 -type f ! -name \'3\' -delete')
    expect(() => scripts.passwordFiles('a.test', [{ file: '/etc/passwd', credentials: [] }])).toThrow('not one of this site\'s')
    expect(() => scripts.passwordFiles('a.test', [{ file: '/etc/nginx/forge-auth/a.test/3', credentials: [{ username: 'a:b', password: 'x' }] }])).toThrow('Refusing to run')

    const install = scripts.installCertificate('a.test', 7, '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----', '-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----')
    expect(install).not.toContain('MIIE')
    expect(install).toContain('chmod 600 \'/etc/nginx/ssl/a.test/7/server.key\'')
    expect(install).toContain('if [ "$of_certificate" != "$of_key" ]; then\n  rm -rf /etc/nginx/ssl/a.test/7\n  echo "The key is not the key of this certificate."\n  exit 1')
    const obtain = scripts.letsEncrypt({ domain: 'a.test', user: 'forge', webDirectory: '/public', php: null }, ['a.test', 'www.a.test'], { keyType: 'rsa' })
    expect(obtain).toContain('certbot certonly --webroot -w \'/home/forge/a.test/public\' --cert-name a.test -d a.test -d www.a.test')
    expect(obtain).toContain('--key-type rsa')
    expect(() => scripts.letsEncrypt({ domain: 'a.test', user: 'forge', webDirectory: '/', php: null }, ['a.test; reboot'])).toThrow('Refusing to run')
  })

  it('refuses a firewall rule that would deny SSH to everyone', () => {
    expect(scripts.addFirewallRule({ type: 'deny', port: '22', ipAddress: null })).toContain('Refusing to deny SSH on port $port to everyone.')
    // Denying one address, or allowing anything, needs no such check.
    expect(scripts.addFirewallRule({ type: 'deny', port: '22', ipAddress: '1.2.3.4' })).not.toContain('Refusing')
    expect(scripts.addFirewallRule({ type: 'allow', port: '8080:8090', ipAddress: '10.0.0.0/8' })).toContain('ufw allow proto tcp from 10.0.0.0/8 to any port 8080:8090')
  })

  it('puts the old nginx configuration back when the new one is refused', () => {
    const script = scripts.updateNginx('a.test', 'server {}')
    expect(script.indexOf('cp -p /etc/nginx/sites-available/a.test /etc/nginx/sites-available/a.test.previous')).toBeLessThan(script.indexOf('nginx -t'))
    expect(script).toContain('mv /etc/nginx/sites-available/a.test.previous /etc/nginx/sites-available/a.test')
    expect(script.indexOf('exit 1')).toBeLessThan(script.indexOf('systemctl reload nginx'))
  })

  it('leaves a site readable by nginx after its repository is installed', () => {
    const script = decoded(scripts.installRepository({ domain: 'a.test', user: 'forge' }, 'https://github.com/a/b.git', 'main'))
    // The clone is made in a private temporary directory, whose mode must not become the site's.
    expect(script.indexOf('mode=$(stat -c %a .)')).toBeLessThan(script.indexOf('cp -a "$clone"/. .'))
    expect(script.indexOf('cp -a "$clone"/. .')).toBeLessThan(script.indexOf('chmod "$mode" .'))
    expect(script).toContain('! -name .env')
  })

  it('names a repository the way git clone takes it', () => {
    expect(scripts.repositoryUrl('github', 'laravel/laravel')).toBe('https://github.com/laravel/laravel.git')
    expect(scripts.repositoryUrl('gitlab', 'group/sub/app.git')).toBe('https://gitlab.com/group/sub/app.git')
    expect(scripts.repositoryUrl('custom', 'git@git.example.com:team/app.git')).toBe('git@git.example.com:team/app.git')
  })

  it('knows which addresses it may contact', () => {
    expect(addressClass('8.8.8.8')).toBe('public')
    for (const reserved of ['198.51.100.7', '203.0.113.9', '192.0.2.1', '0.0.0.0', '224.0.0.1', 'not-an-address'])
      expect(addressClass(reserved)).toBe('reserved')
    for (const inside of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1'])
      expect(addressClass(inside)).toBe('private')
  })
})

describe('linked servers', () => {
  beforeAll(async () => {
    await bootForgeApi('remote')
  })
  afterAll(async () => {
    await remoteSettled()
    setRemoteRunner(null)
    shutdownForgeApi()
  })
  beforeEach(async () => {
    await remoteSettled()
    runs.length = 0
    answer = () => ({})
    record()
  })

  it('reaches a custom server, prepares it, and only then calls it ready', async () => {
    const created = await forge('POST', org('/servers'), {
      name: 'box',
      provider: 'custom',
      type: 'app',
      ubuntu_version: '24.04',
      custom: { ip_address: '198.18.1.1', ssh_port: 2222, ssh_user: 'ubuntu' },
    })
    expect(created.status).toBe(202)
    expect(created.data.attributes).toMatchObject({ is_ready: false, connection_status: 'pending' })
    const publicKey: string = created.data.attributes.local_public_key
    expect(publicKey).toStartWith('ssh-ed25519 ')

    await remoteSettled()
    // A server of this type gets a PHP version too; that comes third.
    expect(runs.map(run => /echo connected|Provisioned|Installing PHP/.exec(run.script)?.[0])).toEqual(['echo connected', 'Provisioned', 'Installing PHP'])
    expect(runs[0]!.target).toMatchObject({ host: '198.18.1.1', port: 2222, user: 'ubuntu', hostKey: '' })
    expect(runs[0]!.target.privateKey).toContain('PRIVATE KEY')
    expect(runs[1]!.script).toContain(`key='${publicKey}'`)
    // The host key seen on the first connection is the one later ones must match.
    expect(runs[1]!.target.hostKey).toContain('AAAAhostkey')

    const base = org(`/servers/${created.data.id}`)
    expect((await forge('GET', base)).data.attributes).toMatchObject({ is_ready: true, connection_status: 'connected' })
    const events = await forge('GET', `${base}/events`)
    const event = events.data.find((entry: any) => entry.attributes.description === 'Provisioning server box.')
    expect((await forge('GET', `${base}/events/${event.id}/output`)).data.attributes.output).toStartWith('done on the server\nFinished at ')
  })

  it('installs PHP and the database on a custom server, after provisioning', async () => {
    const created = await forge('POST', org('/servers'), {
      name: 'stack',
      provider: 'custom',
      type: 'app',
      ubuntu_version: '24.04',
      php_version: 'php84',
      database_type: 'postgres17',
      custom: { ip_address: '198.18.1.2' },
    })
    const base = org(`/servers/${created.data.id}`)
    expect((await forge('GET', `${base}/php/versions`)).data[0].attributes.status).toBe('installing')
    await remoteSettled()
    expect(runs.map(run => /Installing PHP|apt-get install -y -qq php|postgresql|Provisioned|echo connected/.exec(run.script)?.[0])).toEqual(['echo connected', 'Provisioned', 'Installing PHP', 'postgresql'])
    expect((await forge('GET', `${base}/php/versions`)).data[0].attributes.status).toBe('installed')
  })

  it('reports a server it cannot reach, and tries again when it is saved', async () => {
    answer = () => ({ ok: false, exitCode: 255, output: 'root@198.18.1.3: Permission denied (publickey).' })
    const created = await forge('POST', org('/servers'), { name: 'locked', provider: 'custom', type: 'app', ubuntu_version: '24.04', custom: { ip_address: '198.18.1.3' } })
    const base = org(`/servers/${created.data.id}`)
    await remoteSettled()
    expect((await forge('GET', base)).data.attributes).toMatchObject({ is_ready: false, connection_status: 'disconnected' })
    const events = await forge('GET', `${base}/events`)
    expect((await forge('GET', `${base}/events/${events.data[0].id}/output`)).data.attributes.output).toContain('Permission denied (publickey).')

    // Nothing is sent to a server that was never reached.
    runs.length = 0
    await forge('POST', `${base}/ssh-keys`, { name: 'me', key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGjGYdS6S3Zc0c3ZqOKUVdVCS3X3OF1ueTnY7RpxxGtU me@laptop', user: 'forge' })
    await remoteSettled()
    expect(runs).toEqual([])
    expect((await named(`${base}/ssh-keys`, 'me')).attributes.status).toBe('failed')

    answer = () => ({})
    expect((await forge('PUT', base, { name: 'locked' })).status).toBeLessThan(300)
    await remoteSettled()
    expect((await forge('GET', base)).data.attributes).toMatchObject({ is_ready: true, connection_status: 'connected' })
  })

  it('leaves every other server exactly as it was: a record, with nothing contacted', async () => {
    const hetzner = await makeServer()
    const reserved = await forge('POST', org('/servers'), { name: 'docs', provider: 'custom', type: 'app', ubuntu_version: '24.04', custom: { ip_address: '203.0.113.9' } })
    // A private address is reached only where INFRAHQ_FORGE_PRIVATE_HOSTS=1 says so.
    const inside = await forge('POST', org('/servers'), { name: 'inside', provider: 'custom', type: 'app', ubuntu_version: '24.04', custom: { ip_address: '10.0.0.5' } })
    for (const id of [hetzner, reserved.data.id, inside.data.id]) {
      const base = org(`/servers/${id}`)
      expect((await forge('GET', base)).data.attributes.is_ready).toBe(true)
      await forge('POST', `${base}/ssh-keys`, { name: 'me', key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGjGYdS6S3Zc0c3ZqOKUVdVCS3X3OF1ueTnY7RpxxGtU me@laptop', user: 'forge' })
      expect((await named(`${base}/ssh-keys`, 'me')).attributes.status).toBe('installed')
      const site = await forge('POST', `${base}/sites`, { type: 'static-html', name: `plain-${id}.example.com` })
      expect((await forge('POST', `${base}/sites/${site.data.id}/deployments`)).status).toBe(202)
    }
    await remoteSettled()
    expect(runs).toEqual([])
  })

  it('shows a key as installing until the server has it, and failed if it never did', async () => {
    const { base } = await linkedServer()
    runs.length = 0
    const key = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGjGYdS6S3Zc0c3ZqOKUVdVCS3X3OF1ueTnY7RpxxGtU me@laptop'
    let held = (): void => {}
    answer = () => new Promise(resolve => void (held = () => resolve({})))
    expect((await forge('POST', `${base}/ssh-keys`, { name: 'laptop', key, user: 'forge' })).status).toBe(202)
    const added = await named(`${base}/ssh-keys`, 'laptop')
    expect(added.attributes.status).toBe('installing')
    held()
    await remoteSettled()
    expect(runs[0]!.script).toContain(`printf '%s\\n' '${key}' >> "$file.next"`)
    expect((await forge('GET', `${base}/ssh-keys/${added.id}`)).data.attributes.status).toBe('installed')

    answer = () => ({ ok: false, exitCode: 1, output: 'There is no user deploy on this server.' })
    await forge('POST', `${base}/ssh-keys`, { name: 'other', key: key.replace('GtU', 'GtV'), user: 'deploy' })
    await remoteSettled()
    expect((await named(`${base}/ssh-keys`, 'other')).attributes.status).toBe('failed')

    answer = () => ({})
    runs.length = 0
    expect((await forge('DELETE', `${base}/ssh-keys/${added.id}`)).status).toBeLessThan(300)
    await remoteSettled()
    expect(runs[0]!.script).toContain('echo "Key removed for forge."')
  })

  it('runs one task at a time on a server, in the order they were asked for', async () => {
    const { base } = await linkedServer()
    runs.length = 0
    let running = 0
    let overlapped = false
    answer = async () => {
      overlapped ||= ++running > 1
      await Bun.sleep(15)
      running--
      return {}
    }
    await Promise.all([8001, 8002, 8003, 8004].map(port => forge('POST', `${base}/firewall-rules`, { name: `Port ${port}`, port: String(port), type: 'allow' })))
    await remoteSettled()
    expect(overlapped).toBe(false)
    expect(runs.map(run => /port (\d+)/.exec(run.script)?.[1])).toEqual(['8001', '8002', '8003', '8004'])
  })

  it('creates a site on the server and shows the configuration nginx was given', async () => {
    const { base } = await linkedServer()
    runs.length = 0
    const created = await forge('POST', `${base}/sites`, { type: 'php', name: 'shop.example.com', php_version: 'php84' })
    const path = `${base}/sites/${created.data.id}`
    await remoteSettled()
    const config = (await forge('GET', `${path}/nginx`)).data.attributes.content
    expect(config).toContain('root /home/forge/shop.example.com/public;')
    expect(config).toContain('php8.4-fpm.sock')
    expect(decoded(runs[0]!.script)).toContain(`<<${config}>> > '/etc/nginx/sites-available/shop.example.com'`)

    // nginx refuses an edit: the API goes back to showing what is installed.
    answer = () => ({ ok: false, exitCode: 1, output: 'nginx: [emerg] unexpected "}"' })
    expect((await forge('PUT', `${path}/nginx`, { config: 'server { broken' })).status).toBeLessThan(300)
    await remoteSettled()
    expect((await forge('GET', `${path}/nginx`)).data.attributes.content).toBe(config)

    answer = () => ({})
    runs.length = 0
    expect((await forge('DELETE', path)).status).toBeLessThan(300)
    await remoteSettled()
    expect(runs[0]!.script).toContain('rm -rf -- \'/home/forge/shop.example.com\'')
  })

  it('runs a deployment on the server and reports how it really went', async () => {
    const { base } = await linkedServer()
    const path = await linkedSite(base)
    await forge('PUT', `${path}/deployments/script`, { content: 'npm ci\nnpm run build' })
    runs.length = 0

    let held = (): void => {}
    answer = () => new Promise(resolve => void (held = () => resolve({ output: 'added 120 packages\nbuilt in 4s\nFORGE_DEPLOYED_COMMIT=0123456789abcdef0123456789abcdef01234567\nFORGE_DEPLOYED_AUTHOR=Ada\nFORGE_DEPLOYED_MESSAGE=fix: the cart total' })))
    const started = await forge('POST', `${path}/deployments`)
    expect(started.status).toBe(202)
    expect(started.data.attributes.status).toBe('deploying')
    // Nothing is claimed about the commit until the server has said.
    expect(started.data.attributes.commit).toMatchObject({ hash: null, message: null })
    expect((await siteAttributes(path)).deployment_status).toBe('deploying')
    held()
    await remoteSettled()

    expect(decoded(runs[0]!.script)).toContain('set -e\nnpm ci\nnpm run build\n')
    expect(decoded(runs[0]!.script)).toContain(`export FORGE_DEPLOYMENT_ID='${started.data.id}'`)
    const finished = await forge('GET', `${path}/deployments/${started.data.id}`)
    expect(finished.data.attributes.status).toBe('finished')
    expect(finished.data.attributes.commit).toMatchObject({ hash: '0123456789abcdef0123456789abcdef01234567', author: 'Ada', message: 'fix: the cart total' })
    expect((await forge('GET', `${path}/deployments/${started.data.id}/log`)).data.attributes.output).toBe('added 120 packages\nbuilt in 4s')
    expect((await siteAttributes(path)).deployment_status).toBeNull()

    answer = () => ({ ok: false, exitCode: 2, output: 'npm ERR! missing script: build' })
    const failing = await forge('POST', `${path}/deployments`)
    await remoteSettled()
    expect((await forge('GET', `${path}/deployments/${failing.data.id}`)).data.attributes.status).toBe('failed')
    expect((await forge('GET', `${path}/deployments/${failing.data.id}/log`)).data.attributes.output).toBe('npm ERR! missing script: build')
    // Idle again, so the next deploy is not turned away as "already deploying".
    expect((await siteAttributes(path)).deployment_status).toBeNull()
  })

  it('runs a site command and keeps its output and exit code', async () => {
    const { base } = await linkedServer()
    const path = await linkedSite(base)
    runs.length = 0
    answer = () => ({ ok: false, exitCode: 127, output: 'bash: artisan: command not found' })
    // Not on the allowlist an unlinked server is held to, and accepted here.
    expect((await forge('POST', `${path}/commands`, { command: 'artisan migrate --force' })).status).toBe(202)
    await remoteSettled()
    expect(decoded(runs[0]!.script)).toContain('<<artisan migrate --force\n>>')
    const ran = await named(`${path}/commands`, 'artisan migrate --force')
    expect(ran.attributes.status).toBe('failed')
    expect((await forge('GET', `${path}/commands/${ran.id}/output`)).data.attributes.output).toBe('bash: artisan: command not found')
  })

  it('reads logs off the server when asked, and falls back when it cannot', async () => {
    const { base } = await linkedServer()
    runs.length = 0
    answer = () => ({ output: '2026/12/19 [error] upstream timed out' })
    expect((await forge('GET', `${base}/logs/nginx-error`)).data.attributes.content).toBe('2026/12/19 [error] upstream timed out')
    expect(runs[0]!.script).toContain('tail -n 500 \'/var/log/nginx/error.log\'')
    answer = () => ({ ok: false, exitCode: 255, output: 'Connection timed out' })
    expect((await forge('GET', `${base}/logs/nginx-error`)).data.attributes.content).toBe('')
  })

  it('uses a database password on the server and keeps it nowhere', async () => {
    const { base } = await linkedServer()
    runs.length = 0
    const password = 'S3cret-never-stored'
    const created = await forge('POST', `${base}/database/schemas`, { name: 'shop', user: 'shop_app', password })
    expect(created.status).toBe(202)
    await remoteSettled()
    expect(decoded(runs[0]!.script)).toContain(`ALTER ROLE "shop_app" WITH LOGIN PASSWORD '${password}';`)
    // On the wire it is encoded, so it does not show in a process list on the server either.
    expect(runs[0]!.script).not.toContain(password)
    const events = await forge('GET', `${base}/events`)
    for (const event of events.data)
      expect(JSON.stringify((await forge('GET', `${base}/events/${event.id}/output`)).data)).not.toContain(password)
    expect(JSON.stringify((await forge('GET', `${base}/database/users`)).data)).not.toContain(password)
  })

  it('authorises a new server key with the old one before switching to it', async () => {
    const { base, publicKey } = await linkedServer()
    runs.length = 0
    const renewed = await forge('PUT', `${base}/key`)
    const next: string = renewed.data.attributes.public_key
    expect(next).not.toBe(publicKey)
    await remoteSettled()
    expect(runs[0]!.script).toContain(next)
    const used = runs[0]!.target.privateKey
    // The next task connects with the new key.
    await forge('POST', `${base}/firewall-rules`, { name: 'After', port: '9000', type: 'allow' })
    await remoteSettled()
    expect(runs[1]!.target.privateKey).not.toBe(used)
    expect((await forge('GET', `${base}/key`)).data.attributes.public_key).toBe(next)

    // If the server never took the new key, the old one stays in use.
    answer = () => ({ ok: false, exitCode: 255, output: 'Connection reset' })
    const lost = await forge('PUT', `${base}/key`)
    await remoteSettled()
    expect((await forge('GET', `${base}/key`)).data.attributes.public_key).toBe(next)
    expect(lost.data.attributes.public_key).not.toBe(next)
  })

  it('keeps what a script printed within bounds: its beginning and its end', () => {
    const kept = new Captured()
    kept.add('cloning the repository\n')
    for (let block = 0; block < 60; block++)
      kept.add(`${'x'.repeat(16 * 1024)}\n`)
    kept.add('the build failed on line 9')
    const text = kept.text()
    expect(text.length).toBeLessThan(260 * 1024)
    expect(text.startsWith('cloning the repository\n')).toBe(true)
    expect(text.endsWith('the build failed on line 9')).toBe(true)
    expect(text).toMatch(/\n\[\d+ characters left out\]\n/)
    const short = new Captured()
    short.add('all of it')
    expect(short.text()).toBe('all of it')
  })

  it('shows what a deployment has printed while it is still running', async () => {
    const { base } = await linkedServer()
    const path = await linkedSite(base)
    runs.length = 0
    let held = (): void => {}
    answer = () => new Promise(resolve => void (held = () => resolve({ output: 'npm ci\nadded 120 packages\nFORGE_DEPLOYED_COMMIT=0123456789abcdef0123456789abcdef01234567' })))
    const started = await forge('POST', `${path}/deployments`)
    await until(() => runs.length === 1)
    say('npm ci')
    expect((await forge('GET', `${path}/deployments/${started.data.id}/log`)).data.attributes.output).toBe('npm ci')
    expect((await forge('GET', `${path}/deployments/${started.data.id}`)).data.attributes.status).toBe('deploying')
    held()
    await remoteSettled()
    expect((await forge('GET', `${path}/deployments/${started.data.id}/log`)).data.attributes.output).toBe('npm ci\nadded 120 packages')
  })

  it('reads a log while the server is busy with something else', async () => {
    const { base } = await linkedServer()
    const path = await linkedSite(base)
    runs.length = 0
    let held = (): void => {}
    answer = script => script.includes('tail -n')
      ? { output: 'GET / 200' }
      : new Promise(resolve => void (held = () => resolve({})))
    await forge('POST', `${path}/commands`, { command: 'sleep 600' })
    await until(() => runs.length === 1)
    // Not behind the command, which has ten minutes to go.
    expect((await forge('GET', `${base}/logs/nginx-access`)).data.attributes.content).toBe('GET / 200')
    held()
    await remoteSettled()
  })

  it('stops a deployment that is cancelled, whether it is running or still waiting', async () => {
    const { base } = await linkedServer()
    const path = await linkedSite(base)
    runs.length = 0
    let held = (): void => {}
    answer = script => script.includes('kill -TERM')
      ? {}
      : new Promise(resolve => void (held = () => resolve({ ok: false, exitCode: 143, output: 'npm ci' })))
    const running = await forge('POST', `${path}/deployments`)
    await until(() => runs.length === 1)
    expect((await forge('DELETE', `${path}/deployments/status`)).status).toBeLessThan(300)
    // The script's whole process group is ended on the server.
    expect(runs[1]!.script).toContain('kill -TERM -- "-$group"')
    held()
    await remoteSettled()
    expect((await forge('GET', `${path}/deployments/${running.data.id}`)).data.attributes.status).toBe('cancelled')
    expect((await siteAttributes(path)).deployment_status).toBeNull()

    runs.length = 0
    await forge('POST', `${path}/commands`, { command: 'sleep 600' })
    await until(() => runs.length === 1)
    const waiting = await forge('POST', `${path}/deployments`)
    await forge('DELETE', `${path}/deployments/status`)
    held()
    await remoteSettled()
    // It never started: only the command and the two cancellations reached the server.
    expect(runs.some(run => run.script.includes('FORGE_DEPLOYMENT_ID'))).toBe(false)
    expect((await forge('GET', `${path}/deployments/${waiting.data.id}`)).data.attributes.status).toBe('cancelled')
  })

  it('closes off the work a restart interrupted, and only that', async () => {
    const { id, base } = await linkedServer()
    const path = await linkedSite(base)
    const siteId = Number(path.split('/').pop())
    // What a process that died in the middle of a command leaves behind.
    const command = insertRecord({ teamId: TEAM, kind: 'command', serverId: id, siteId, name: 'php artisan migrate', status: 'running', data: { output: '' } })
    const event = insertRecord({
      teamId: TEAM,
      kind: 'event',
      serverId: id,
      siteId,
      name: 'Running command.',
      status: 'running',
      data: { output: 'Migrating: create_orders', unfinished: { records: [{ id: command.id, status: 'failed' }] } },
    })
    expect(recoverInterrupted(true)).toBe(1)
    expect(getRecordById(command.id)!.status).toBe('failed')
    const closed = getRecordById(event.id)!
    expect(closed.status).toBeNull()
    expect(closed.data.unfinished).toBeUndefined()
    expect(closed.data.output).toBe('Migrating: create_orders\nInterrupted: InfraHQ restarted while this was running. Whether it finished on the server is not known.')
    expect(recoverInterrupted(true)).toBe(0)

    // Work this process has in hand is not touched.
    let held = (): void => {}
    answer = () => new Promise(resolve => void (held = () => resolve({ output: 'ok' })))
    await forge('POST', `${path}/commands`, { command: 'php artisan about' })
    await until(() => runs.length > 0 && decoded(runs.at(-1)!.script).includes('artisan about'))
    expect(recoverInterrupted(true)).toBe(0)
    held()
    await remoteSettled()
    expect((await named(`${path}/commands`, 'php artisan about')).attributes.status).toBe('finished')

    // A server that was still being connected to says so, and can be tried again.
    patchRecord(id, { data: { link: 'pending' } })
    expect(recoverInterrupted(true)).toBe(1)
    expect(getRecordById(id)!.data.link).toBe('failed')
    expect(getRecordById(id)!.data.link_error).toContain('restarted while it was connecting')
    answer = () => ({})
    expect((await forge('PUT', base, { name: `relinked-${id}` })).status).toBeLessThan(300)
    await remoteSettled()
    expect(getRecordById(id)!.data.link).toBe('connected')
  })

  it('settles what a task tracked even when recording its result fails', async () => {
    const { id } = await linkedServer()
    const server = serverById(TEAM, id)
    const command = insertRecord({ teamId: TEAM, kind: 'command', serverId: id, siteId: 0, name: 'true', status: 'running', data: { output: '' } })
    answer = () => ({ output: 'done' })
    const call = { org: { teamId: TEAM }, ctx: { actorEmail: 'ops@example.com' } } as unknown as Parameters<typeof act>[0]
    const event = act(call, server, 'Running true.', {
      script: () => 'true',
      unfinished: { records: [{ id: command.id, status: 'failed' }] },
      done: () => {
        throw new Error('the database is locked')
      },
    })
    await remoteSettled()
    // Not left reading `running` for ever.
    expect(getRecordById(command.id)!.status).toBe('failed')
    expect(getRecordById(event)!.status).toBeNull()
    expect(getRecordById(event)!.data.output).toContain('InfraHQ could not record the result: the database is locked')
  })

  it('turns away changes to a server that already has a long line waiting', async () => {
    const { base } = await linkedServer()
    let held = (): void => {}
    answer = () => new Promise(resolve => void (held = () => resolve({})))
    for (let rule = 0; rule < QUEUE_LIMIT; rule++)
      expect((await forge('POST', `${base}/firewall-rules`, { name: `Rule ${rule}`, port: String(20000 + rule), type: 'allow' })).status).toBe(202)
    const refused = await forge('POST', `${base}/firewall-rules`, { name: 'One more', port: '30000', type: 'allow' })
    expect(refused.status).toBe(429)
    // Reading is not a change.
    expect((await forge('GET', `${base}/firewall-rules`)).status).toBe(200)
    answer = () => ({})
    held()
    await remoteSettled()
    expect((await forge('POST', `${base}/firewall-rules`, { name: 'One more', port: '30000', type: 'allow' })).status).toBe(202)
    await remoteSettled()
  })

  it('serves a site under every name it has, and keeps its directory when another becomes primary', async () => {
    const { base } = await linkedServer()
    const path = await linkedSite(base, { name: 'shop.example.com' })
    runs.length = 0
    const alias = await forge('POST', `${path}/domains`, { name: 'shop.example.org', www_redirect_type: 'from-www', allow_wildcard_subdomains: false })
    expect(alias.status).toBeLessThan(300)
    await remoteSettled()
    expect(decoded(runs[0]!.script)).toContain('server_name shop.example.com shop.example.org;')
    expect(decoded(runs[0]!.script)).toContain('server_name www.shop.example.org;\n    return 301 $scheme://shop.example.org$request_uri;')
    expect((await forge('GET', `${path}/nginx`)).data.attributes.content).toContain('server_name shop.example.com shop.example.org;')

    runs.length = 0
    expect((await forge('POST', `${path}/domains/${alias.data.id}/actions`, { action: 'mark-as-primary' })).status).toBeLessThan(300)
    await remoteSettled()
    // Still the same directory and the same file: only the site's name changed.
    expect(runs[0]!.script).toContain('/etc/nginx/sites-available/shop.example.com')
    expect(decoded(runs[0]!.script)).toContain('root /home/forge/shop.example.com;')
    runs.length = 0
    await forge('POST', `${path}/deployments`)
    await remoteSettled()
    expect(runs[0]!.script).toContain('/home/forge/shop.example.com')

    runs.length = 0
    expect((await forge('DELETE', `${path}/domains/${(await named(`${path}/domains`, 'shop.example.com')).id}`)).status).toBeLessThan(300)
    await remoteSettled()
    expect(decoded(runs[0]!.script)).toContain('server_name shop.example.org;')
    expect(decoded(runs[0]!.script)).not.toContain('server_name shop.example.com')
  })

  it('puts redirect rules and password protection into the site\'s configuration', async () => {
    const { base } = await linkedServer()
    const path = await linkedSite(base)
    runs.length = 0
    let held = (): void => {}
    answer = () => new Promise(resolve => void (held = () => resolve({})))
    expect((await forge('POST', `${path}/redirect-rules`, { from: '/old', to: '/new', type: 'permanent' })).status).toBe(202)
    const rule = await redirectFrom(path, '/old')
    expect(rule.attributes.status).toBe('installing')
    held()
    await remoteSettled()
    expect(decoded(runs[0]!.script)).toContain('rewrite ^/old /new permanent;')
    expect((await forge('GET', `${path}/redirect-rules/${rule.id}`)).data.attributes.status).toBe('installed')

    // A rule nginx will not take fails, and the site keeps the configuration that works.
    const before = (await forge('GET', `${path}/nginx`)).data.attributes.content
    answer = () => ({ ok: false, exitCode: 1, output: 'nginx refused the configuration; the previous one is still in place.' })
    await forge('POST', `${path}/redirect-rules`, { from: '/(unclosed', to: '/x', type: 'redirect' })
    await remoteSettled()
    const bad = await redirectFrom(path, '/(unclosed')
    expect(bad.attributes.status).toBe('failed')
    expect((await forge('GET', `${path}/nginx`)).data.attributes.content).toBe(before)
    answer = () => ({})
    await forge('DELETE', `${path}/redirect-rules/${bad.id}`)
    await remoteSettled()

    runs.length = 0
    const guarded = await forge('POST', `${path}/security-rules`, { name: 'Staff', path: '/admin', credentials: [{ username: 'ada', password: 'correct horse' }] })
    expect(guarded.status).toBeLessThan(300)
    await remoteSettled()
    const sent = decoded(runs[0]!.script)
    expect(runs[0]!.script).not.toContain('correct horse')
    expect(sent).toMatch(/auth_basic_user_file \/etc\/nginx\/forge-auth\/site-\d+\.example\.com\/\d+;/)
    expect(sent).toContain('location /admin {\n        auth_basic "Staff";')
    expect(sent).toContain('rewrite ^/old /new permanent;')
    expect(runs[0]!.script).toContain('openssl passwd -6 -stdin')

    runs.length = 0
    await forge('DELETE', `${path}/security-rules/${guarded.data.id}`)
    await remoteSettled()
    expect(decoded(runs[0]!.script)).not.toContain('auth_basic')
  })

  it('installs a certificate, serves the site over HTTPS, and never names one the server does not have', async () => {
    const { base } = await linkedServer()
    const path = await linkedSite(base, { name: 'secure.example.com' })
    const domain = await named(`${path}/domains`, 'secure.example.com')
    const certificates = `${path}/domains/${domain.id}/certificates`
    const pem = '-----BEGIN CERTIFICATE-----\nMIIBszCCAVmgAwIBAgIU\n-----END CERTIFICATE-----'
    const key = '-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49\n-----END PRIVATE KEY-----'

    // The key is not this certificate's: it fails, and nginx is never told about it.
    runs.length = 0
    answer = script => script.includes('server.crt') && script.includes('of_key=')
      ? { ok: false, exitCode: 1, output: 'The key is not the key of this certificate.' }
      : {}
    const wrong = await forge('POST', certificates, { type: 'existing', existing: { certificate: pem, key }, enable: true })
    expect(wrong.status).toBeLessThan(300)
    expect(wrong.data.attributes.status).toBe('installing')
    await remoteSettled()
    expect((await forge('GET', `${certificates}/${wrong.data.id}`)).data.attributes.status).toBe('failed')
    expect(runs).toHaveLength(2)
    expect(decoded(runs[1]!.script)).not.toContain('listen 443')

    runs.length = 0
    answer = script => script.includes('of_key=') ? { output: 'FORGE_CERTIFICATE_EXPIRES=Mar  1 12:00:00 2027 GMT\nCertificate installed for secure.example.com.' } : {}
    const good = await forge('POST', certificates, { type: 'existing', existing: { certificate: pem, key }, enable: true })
    await remoteSettled()
    const installed = (await forge('GET', `${certificates}/${good.data.id}`)).data.attributes
    expect(installed).toMatchObject({ status: 'installed', active: true })
    expect(runs[0]!.script).not.toContain('MIGHAgEAMBMGByqGSM49')
    const served = decoded(runs.at(-1)!.script)
    expect(served).toContain(`ssl_certificate /etc/nginx/ssl/secure.example.com/${good.data.id}/server.crt;`)
    expect(served).toContain('location / { return 301 https://secure.example.com$request_uri; }')

    // Deactivated: back to plain HTTP. Removed: its files go after nginx has let go of them.
    runs.length = 0
    await forge('POST', `${certificates}/${good.data.id}/actions`, { action: 'disable' })
    await remoteSettled()
    expect(decoded(runs[0]!.script)).not.toContain('listen 443')
    runs.length = 0
    await forge('DELETE', `${certificates}/${good.data.id}`)
    await remoteSettled()
    expect(runs.map(run => run.script.includes('sites-available') ? 'nginx' : run.script.includes(`rm -rf /etc/nginx/ssl/secure.example.com/${good.data.id}`) ? 'files' : '?')).toEqual(['nginx', 'files'])

    runs.length = 0
    const managed = await forge('POST', certificates, { type: 'letsencrypt', letsencrypt: { verification_method: 'http-01', key_type: 'ecdsa' }, enable: true })
    await remoteSettled()
    expect(runs[0]!.script).toContain('certbot certonly --webroot -w \'/home/forge/secure.example.com\' --cert-name secure.example.com -d secure.example.com')
    expect(decoded(runs[1]!.script)).toContain('ssl_certificate /etc/letsencrypt/live/secure.example.com/fullchain.pem;')
    expect((await forge('GET', `${certificates}/${managed.data.id}`)).data.attributes.status).toBe('installed')
  })

  it('leaves a configuration someone edited by hand alone, and says so', async () => {
    const { base } = await linkedServer()
    const path = await linkedSite(base)
    await forge('PUT', `${path}/nginx`, { config: 'server { listen 80; server_name mine.test; }' })
    await remoteSettled()
    runs.length = 0
    answer = script => script.includes('edited by hand') ? { ok: false, exitCode: 1, output: 'left as it is' } : {}
    await forge('POST', `${path}/redirect-rules`, { from: '/a', to: '/b', type: 'redirect' })
    await remoteSettled()
    expect(runs[0]!.script).toContain('was edited by hand, so it was left as it is')
    expect((await redirectFrom(path, '/a')).attributes.status).toBe('failed')
    expect((await forge('GET', `${path}/nginx`)).data.attributes.content).toBe('server { listen 80; server_name mine.test; }')
  })
})
