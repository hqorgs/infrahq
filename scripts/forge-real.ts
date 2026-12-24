/**
 * Uses the Forge API and the `forge` binary against a real Ubuntu machine
 * over real SSH, and checks every result on the machine itself rather than
 * in InfraHQ's own records.
 *
 *   FORGE_REAL_HOST=203.0.113.7 bun scripts/forge-real.ts
 *
 * The machine must be a fresh Ubuntu 24.04 this run may change freely: it
 * gains a `forge` user, nginx, supervisor, a firewall, PHP, a database and
 * two sites. Never point it at a server that does anything else.
 *
 *   FORGE_REAL_HOST     its address (default 127.0.0.1)
 *   FORGE_REAL_PORT     its SSH port (default 22)
 *   FORGE_REAL_USER     who InfraHQ connects as: root, or a user with sudo (default root)
 *   FORGE_REAL_ADMIN    how this script reaches the machine as root on its own,
 *                       to authorise InfraHQ's key and to check its work:
 *                       `sudo` when the machine is this one (the default), or
 *                       an ssh command such as `ssh -p 22 root@203.0.113.7`
 *   FORGE_REAL_SKIP     comma-separated parts to leave out: php, database, tls
 *
 * The forge binary is run as npm would install it, `node dist/forge.js`, once
 * `bun scripts/build-packages.ts` has built it; otherwise from its source.
 *
 * `.github/workflows/forge-real.yml` runs this against the runner it is on.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { startStorage } from '../tests/forge/storage'

const ROOT = resolve(import.meta.dir, '..')
const HOST = process.env.FORGE_REAL_HOST || '127.0.0.1'
const PORT = Number(process.env.FORGE_REAL_PORT || 22)
const USER = process.env.FORGE_REAL_USER || 'root'
const ADMIN = (process.env.FORGE_REAL_ADMIN || 'sudo').split(/\s+/).filter(Boolean)
const SKIP = new Set((process.env.FORGE_REAL_SKIP || '').split(',').map(part => part.trim()).filter(Boolean))

// Configuration is read before a script's first line runs, so the settings
// this run needs have to be in the environment the process starts with: the
// script starts itself again with them, and that second process does the work.
if (process.env.FORGE_REAL_RUN !== '1') {
  const again = Bun.spawn([process.execPath, import.meta.path], {
    env: {
      ...process.env,
      FORGE_REAL_RUN: '1',
      INFRAHQ_FORGE_REMOTE: '1',
      // The machine may well be on this network, or be this machine.
      INFRAHQ_FORGE_PRIVATE_HOSTS: '1',
      INFRAHQ_FORGE_RATE_LIMIT: '1000000',
    },
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  })
  process.exit(await again.exited)
}

const tmp = mkdtempSync(join(tmpdir(), 'forge-real-'))
process.env.INFRAHQ_STATE_DB = join(tmp, 'state.sqlite')
process.env.APP_ENV = 'local'
process.env.INFRAHQ_REQUIRE_AUTH = '1'
process.env.APP_KEY ||= 'base64:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='

const failures: string[] = []
function check(what: string, ok: boolean, got?: unknown): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${(typeof got === 'string' ? got : JSON.stringify(got))?.slice(0, 600)}`}`)
  if (!ok)
    failures.push(what)
}
function section(title: string): void {
  console.log(`\n--- ${title}`)
}

/** Run a command on the machine as root, outside InfraHQ. */
async function onBox(command: string): Promise<{ code: number, out: string }> {
  const child = Bun.spawn([...ADMIN, 'bash', '-c', command], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  return { code, out: (out + err).trim() }
}

const { appRouteRegistry, loadRoutes, route } = await import('@stacksjs/router')
await loadRoutes(await appRouteRegistry() as never)
const { generateOpaqueToken, hashApiToken } = await import('../app/Support/crypto')
const { insertApiToken } = await import('../app/Support/state-store')
const { remoteSettled } = await import('../app/Services/Compat/Forge/remote')
const { getRecordById } = await import('../app/Services/Compat/Forge/store')
const token = generateOpaqueToken('ihq')
insertApiToken({ id: 'tok-real', teamId: 'team-default', label: 'real@infrahq.test', tokenHash: hashApiToken(token), role: 'owner', scopes: ['*'], createdAt: new Date().toISOString() })

const http = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (request: Request) => route.handleRequest(request) })
const origin = `http://127.0.0.1:${http.port}`

async function api(method: string, path: string, body?: unknown): Promise<{ status: number, json: any }> {
  const response = await fetch(`${origin}/api/forge${path}`, {
    method,
    headers: { 'Accept': 'application/json', 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let json: any = null
  try {
    json = text ? JSON.parse(text) : null
  }
  catch {
    json = text
  }
  return { status: response.status, json }
}

/** Ask again until `done` says so. Returns the last answer either way. */
async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, seconds: number): Promise<T> {
  const deadline = Date.now() + seconds * 1000
  let value = await read()
  while (!done(value) && Date.now() < deadline) {
    await Bun.sleep(1500)
    value = await read()
  }
  return value
}

/** The newest event on the server whose description starts with `text`. */
async function eventOutput(base: string, text: string): Promise<string> {
  const events = await api('GET', `${base}/events?page[size]=100`)
  const event = (events.json?.data ?? []).find((entry: any) => String(entry.attributes.description).startsWith(text))
  if (!event)
    return `(no event starting "${text}")`
  return (await api('GET', `${base}/events/${event.id}/output`)).json?.data?.attributes?.output ?? ''
}

try {
  const org = (await api('GET', '/orgs')).json.data[0].attributes.slug
  const servers = `/orgs/${org}/servers`

  // -------------------------------------------------------------------------
  section(`Linking ${USER}@${HOST}:${PORT}`)
  const before = await onBox('. /etc/os-release && echo "$PRETTY_NAME $(uname -m)"')
  check('the machine can be reached as root independently', before.code === 0 && before.out.includes('Ubuntu'), before)

  const made = await api('POST', servers, {
    name: 'real-1',
    provider: 'custom',
    type: 'app',
    ubuntu_version: '24.04',
    php_version: SKIP.has('php') ? undefined : 'php84',
    database_type: SKIP.has('database') ? undefined : 'postgres17',
    custom: { ip_address: HOST, ssh_port: PORT, ssh_user: USER },
  })
  check('POST server is accepted', made.status === 202, made)
  const serverId = made.json?.data?.id
  const base = `${servers}/${serverId}`
  const publicKey: string = made.json?.data?.attributes?.local_public_key ?? ''
  check('the response carries the key to authorise', publicKey.startsWith('ssh-ed25519 '), made.json?.data?.attributes)
  check('the server is not ready before its key is authorised', made.json?.data?.attributes?.is_ready === false && made.json?.data?.attributes?.connection_status === 'pending', made.json?.data?.attributes)

  // What the owner of the machine does: let that key in.
  const home = USER === 'root' ? '/root' : `/home/${USER}`
  const authorised = await onBox(`install -d -m 700 -o ${USER} -g ${USER} ${home}/.ssh && printf '%s\\n' '${publicKey}' >> ${home}/.ssh/authorized_keys && chown ${USER}:${USER} ${home}/.ssh/authorized_keys && chmod 600 ${home}/.ssh/authorized_keys`)
  check('authorised the key on the machine', authorised.code === 0, authorised)

  const ready = await until(() => api('GET', base), answer => answer.json?.data?.attributes?.is_ready === true || answer.json?.data?.attributes?.connection_status === 'disconnected', 600)
  check('the server becomes ready', ready.json?.data?.attributes?.is_ready === true, { attributes: ready.json?.data?.attributes, event: await eventOutput(base, 'Provisioning server') })
  if (ready.json?.data?.attributes?.is_ready !== true)
    throw new Error('The server never became ready; nothing else can be checked.')
  console.log((await eventOutput(base, 'Provisioning server')).split('\n').map(line => `    | ${line}`).join('\n'))
  // PHP and the database were queued behind provisioning; everything after
  // this waits its turn behind them, so let them finish first.
  await remoteSettled()

  const provisioned = await onBox('id -u forge && systemctl is-active nginx supervisor cron && ufw status | head -n1 && grep -c worker@real-1 /home/forge/.ssh/authorized_keys && sudo -n -u forge sudo -n true && echo sudo-ok')
  check('on the machine: forge user, nginx, supervisor, cron, firewall on, key installed, passwordless sudo', provisioned.code === 0 && provisioned.out.includes('Status: active') && provisioned.out.includes('sudo-ok'), provisioned)

  // -------------------------------------------------------------------------
  section('SSH keys')
  const keyDir = join(tmp, 'keys')
  await Bun.spawn(['bash', '-c', `mkdir -p ${keyDir} && ssh-keygen -q -t ed25519 -N '' -C laptop@real -f ${keyDir}/id`]).exited
  const laptopKey = readFileSync(join(keyDir, 'id.pub'), 'utf8').trim()
  const key = await api('POST', `${base}/ssh-keys`, { name: 'laptop', key: laptopKey, user: 'forge' })
  check('POST ssh-key', key.status === 202, key)
  const keys = await until(() => api('GET', `${base}/ssh-keys`), answer => answer.json?.data?.[0]?.attributes?.status === 'installed', 60)
  check('the key reads installed once it is', keys.json?.data?.[0]?.attributes?.status === 'installed', keys.json?.data?.[0])
  const keyId = keys.json?.data?.[0]?.id
  const login = Bun.spawn(['ssh', '-i', join(keyDir, 'id'), '-p', String(PORT), '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR', `forge@${HOST}`, 'whoami'], { stdout: 'pipe', stderr: 'pipe' })
  const who = (await new Response(login.stdout).text()).trim()
  check('that key now logs in as forge over ssh', who === 'forge', { who, err: await new Response(login.stderr).text() })

  // -------------------------------------------------------------------------
  section('Firewall')
  const rule = await api('POST', `${base}/firewall-rules`, { name: 'Metrics', port: '9100', type: 'allow', ip_address: '10.9.8.7' })
  check('POST firewall-rule', rule.status === 202, rule)
  const rules = await until(() => api('GET', `${base}/firewall-rules`), answer => (answer.json?.data ?? []).some((entry: any) => entry.attributes.name === 'Metrics' && entry.attributes.status === 'installed'), 60)
  const ruleId = (rules.json?.data ?? []).find((entry: any) => entry.attributes.name === 'Metrics')?.id
  check('on the machine: ufw allows 9100 from 10.9.8.7', (await onBox('ufw status')).out.split('\n').some(line => line.includes('9100') && line.includes('ALLOW') && line.includes('10.9.8.7')), await onBox('ufw status'))
  await api('DELETE', `${base}/firewall-rules/${ruleId}`)
  await remoteSettled()
  check('on the machine: the rule is gone after DELETE', !(await onBox('ufw status')).out.includes('9100'), await onBox('ufw status'))
  const lockout = await api('POST', `${base}/firewall-rules`, { name: 'Lock out', port: String((await onBox('sshd -T | awk \'$1 == "port" { print $2; exit }\'')).out || 22), type: 'deny' })
  await remoteSettled()
  const lockoutRow = (await api('GET', `${base}/firewall-rules`)).json?.data?.find((entry: any) => entry.attributes.name === 'Lock out')
  check('a rule that would deny SSH to everyone is refused and reads failed', lockout.status === 202 && lockoutRow?.attributes?.status === 'failed' && (await onBox('true')).code === 0, { lockoutRow, event: await eventOutput(base, 'Creating firewall rule Lock out') })

  // -------------------------------------------------------------------------
  section('Scheduled jobs and background processes')
  const job = await api('POST', `${base}/scheduled-jobs`, { name: 'Tick', command: 'echo tick-$(date +%s)', user: 'forge', frequency: 'minutely' })
  check('POST scheduled-job', job.status === 202, job)
  const jobId = job.json?.data?.id
  await remoteSettled()
  const cronFile = await onBox(`cat /etc/cron.d/forge-job-${jobId}`)
  check('on the machine: the cron file names the schedule, the user and the command', cronFile.out.includes('* * * * * forge echo tick-$(date +\\%s) > /home/forge/.forge/scheduled-'), cronFile)
  const ticked = await until(() => api('GET', `${base}/scheduled-jobs/${jobId}/output`), answer => /tick-\d+/.test(answer.json?.data?.attributes?.output ?? ''), 100)
  check('cron ran it, and its output is read back through the API', /tick-\d+/.test(ticked.json?.data?.attributes?.output ?? ''), ticked.json)

  const daemon = await api('POST', `${base}/background-processes`, { name: 'ticker', command: 'bash -c "while true; do echo beat-$(date +%s); sleep 1; done"', user: 'forge', processes: 1 })
  check('POST background-process', daemon.status === 202, daemon)
  const daemonId = daemon.json?.data?.id
  await remoteSettled()
  const supervised = await onBox(`supervisorctl status daemon-${daemonId}:*`)
  check('on the machine: supervisor has it RUNNING', supervised.out.includes('RUNNING'), { supervised, event: await eventOutput(base, 'Creating background process') })
  const beat = await until(() => api('GET', `${base}/background-processes/${daemonId}/log`), answer => /beat-\d+/.test(answer.json?.data?.attributes?.content ?? ''), 30)
  check('its log is read back through the API', /beat-\d+/.test(beat.json?.data?.attributes?.content ?? ''), beat.json)
  await api('POST', `${base}/background-processes/${daemonId}/actions`, { action: 'stop' })
  await remoteSettled()
  check('on the machine: stop stops it', (await onBox(`supervisorctl status daemon-${daemonId}:*`)).out.includes('STOPPED'), await onBox(`supervisorctl status daemon-${daemonId}:*`))
  await api('POST', `${base}/background-processes/${daemonId}/actions`, { action: 'restart' })
  await remoteSettled()
  check('on the machine: restart starts it again', (await onBox(`supervisorctl status daemon-${daemonId}:*`)).out.includes('RUNNING'), await onBox(`supervisorctl status daemon-${daemonId}:*`))

  // -------------------------------------------------------------------------
  section('A static site: nginx, environment, repository, deployments, commands')
  const site = await api('POST', `${base}/sites`, { type: 'static-html', name: 'static.real.test' })
  check('POST site', site.status === 202, site)
  const siteId = site.json?.data?.id
  const sitePath = `${base}/sites/${siteId}`
  await remoteSettled()
  const served = await onBox('curl -s -H "Host: static.real.test" http://127.0.0.1/')
  check('on the machine: nginx serves the new site', served.out.includes('This site is ready for its first deployment.'), { served, event: await eventOutput(base, 'Creating site') })

  const config = (await api('GET', `${sitePath}/nginx`)).json?.data?.attributes?.content ?? ''
  check('GET nginx is the configuration on the machine', config.trim() === (await onBox('cat /etc/nginx/sites-available/static.real.test')).out.trim(), config)
  await api('PUT', `${sitePath}/nginx`, { config: config.replace('charset utf-8;', 'charset utf-8;\n    add_header X-Served-By "infrahq-real";') })
  await remoteSettled()
  check('on the machine: an edited configuration is live', (await onBox('curl -sI -H "Host: static.real.test" http://127.0.0.1/')).out.includes('X-Served-By: infrahq-real'), await onBox('curl -sI -H "Host: static.real.test" http://127.0.0.1/'))
  await api('PUT', `${sitePath}/nginx`, { config: 'server { this is not nginx }' })
  await remoteSettled()
  const kept = await onBox('nginx -t 2>&1 | tail -n1; curl -sI -H "Host: static.real.test" http://127.0.0.1/ | grep -c X-Served-By')
  check('a configuration nginx refuses is not installed, and the API shows the one that is', kept.out.includes('successful') && kept.out.trim().endsWith('1') && ((await api('GET', `${sitePath}/nginx`)).json?.data?.attributes?.content ?? '').includes('X-Served-By'), { kept, event: await eventOutput(base, 'Updating nginx configuration') })

  await api('PUT', `${sitePath}/environment`, { environment: 'APP_ENV=production\nSECRET="it\'s $HOME"\n' })
  await remoteSettled()
  const env = await onBox('stat -c "%a %U" /home/forge/static.real.test/.env; cat /home/forge/static.real.test/.env')
  check('on the machine: .env is written exactly, owned by forge, mode 600', env.out === '600 forge\nAPP_ENV=production\nSECRET="it\'s $HOME"', env)

  await api('PUT', `${sitePath}/git`, { source_control_provider: 'github', repository: 'octocat/Hello-World', branch: 'master' })
  await remoteSettled()
  const cloned = await onBox('cd /home/forge/static.real.test && sudo -u forge git rev-parse HEAD && ls && cat .env | head -n1')
  check('on the machine: the repository is cloned and .env survives it', cloned.code === 0 && cloned.out.includes('README') && cloned.out.includes('APP_ENV=production'), { cloned, event: await eventOutput(base, 'Installing repository') })
  const head = cloned.out.split('\n')[0] ?? ''

  await api('PUT', `${sitePath}/deployments/script`, { content: 'cd $FORGE_SITE_PATH\ngit pull origin $FORGE_SITE_BRANCH\necho "deployed by $(whoami) on $FORGE_SITE_BRANCH" > deployed.txt\necho built' })
  const deployment = await api('POST', `${sitePath}/deployments`)
  check('POST deployment answers deploying, and claims no commit yet', deployment.status === 202 && deployment.json?.data?.attributes?.status === 'deploying' && deployment.json?.data?.attributes?.commit?.hash === null, deployment)
  const deploymentId = deployment.json?.data?.id
  const finished = await until(() => api('GET', `${sitePath}/deployments/${deploymentId}`), answer => ['finished', 'failed'].includes(answer.json?.data?.attributes?.status), 180)
  check('the deployment finishes', finished.json?.data?.attributes?.status === 'finished', { deployment: finished.json?.data?.attributes, log: (await api('GET', `${sitePath}/deployments/${deploymentId}/log`)).json })
  check('its commit is the one on the machine, with its real message', finished.json?.data?.attributes?.commit?.hash === head && Boolean(finished.json?.data?.attributes?.commit?.message), { api: finished.json?.data?.attributes?.commit, head })
  const log = (await api('GET', `${sitePath}/deployments/${deploymentId}/log`)).json?.data?.attributes?.output ?? ''
  check('its log is what the script printed', log.includes('built') && !log.includes('FORGE_DEPLOYED_'), log)
  check('on the machine: the script ran as forge in the site directory', (await onBox('curl -s -H "Host: static.real.test" http://127.0.0.1/deployed.txt')).out === 'deployed by forge on master', await onBox('curl -s -H "Host: static.real.test" http://127.0.0.1/deployed.txt'))
  check('the site is idle again afterwards', (await api('GET', `${sitePath}/deployments/status`)).json?.data?.attributes?.status === 'finished' && (await api('GET', `/orgs/${org}/sites/${siteId}`)).json?.data?.attributes?.deployment_status === null, (await api('GET', `/orgs/${org}/sites/${siteId}`)).json?.data?.attributes)

  await api('PUT', `${sitePath}/deployments/script`, { content: 'echo about to fail\nexit 3\necho never' })
  const failing = await api('POST', `${sitePath}/deployments`)
  const failed = await until(() => api('GET', `${sitePath}/deployments/${failing.json?.data?.id}`), answer => ['finished', 'failed'].includes(answer.json?.data?.attributes?.status), 120)
  const failedLog = (await api('GET', `${sitePath}/deployments/${failing.json?.data?.id}/log`)).json?.data?.attributes?.output ?? ''
  check('a deploy script that exits non-zero is a failed deployment, with its output', failed.json?.data?.attributes?.status === 'failed' && failedLog.includes('about to fail') && !failedLog.includes('never'), { status: failed.json?.data?.attributes?.status, failedLog })
  const ran = await api('POST', `${sitePath}/commands`, { command: 'pwd && whoami && ls' })
  check('POST command', ran.status === 202, ran)
  await remoteSettled()
  const commands = (await api('GET', `${sitePath}/commands`)).json?.data ?? []
  const output = (await api('GET', `${sitePath}/commands/${commands[0]?.id}/output`)).json?.data?.attributes?.output ?? ''
  check('the command ran in the site directory as forge', commands[0]?.attributes?.status === 'finished' && output.includes('/home/forge/static.real.test\nforge\n') && output.includes('README'), { command: commands[0]?.attributes, output })
  await api('POST', `${sitePath}/commands`, { command: 'ls /nonexistent-path' })
  await remoteSettled()
  const bad = (await api('GET', `${sitePath}/commands`)).json?.data?.[0]?.attributes
  check('a command that fails reads failed with its exit code', bad?.status === 'failed' && bad?.exit_code === 2, bad)

  await onBox('curl -s -H "Host: static.real.test" http://127.0.0.1/real-marker-request >/dev/null')
  const access = (await api('GET', `${sitePath}/logs/nginx-access`)).json?.data?.attributes?.content ?? ''
  check('the site access log is read live through the API', access.includes('/real-marker-request'), access.slice(-300))

  // -------------------------------------------------------------------------
  section('A site\'s names, redirects, password protection and certificates')
  // A site of its own: static.real.test's nginx file was edited by hand
  // above, and a file edited by hand is never rewritten.
  const named = await api('POST', `${base}/sites`, { type: 'static-html', name: 'names.real.test' })
  const namedPath = `${base}/sites/${named.json?.data?.id}`
  await remoteSettled()
  const curl = (args: string): Promise<{ code: number, out: string }> => onBox(`curl -s -o /dev/null -w '%{http_code} %{redirect_url}' ${args}`)

  const alias = await api('POST', `${namedPath}/domains`, { name: 'alias.real.test', www_redirect_type: 'from-www', allow_wildcard_subdomains: false })
  check('POST domain', alias.status === 202, alias)
  await remoteSettled()
  check('on the machine: the site answers to its new name', (await curl('-H "Host: alias.real.test" http://127.0.0.1/')).out.startsWith('200'), { curl: await curl('-H "Host: alias.real.test" http://127.0.0.1/'), event: await eventOutput(base, 'Adding domain') })
  check('on the machine: www. of that name is sent to it', (await curl('-H "Host: www.alias.real.test" http://127.0.0.1/x')).out === '301 http://alias.real.test/x', await curl('-H "Host: www.alias.real.test" http://127.0.0.1/x'))

  await api('POST', `${namedPath}/redirect-rules`, { from: '/old', to: '/new', type: 'permanent' })
  await remoteSettled()
  check('on the machine: a redirect rule redirects', (await curl('-H "Host: names.real.test" http://127.0.0.1/old')).out === '301 http://names.real.test/new', await curl('-H "Host: names.real.test" http://127.0.0.1/old'))

  await api('POST', `${namedPath}/security-rules`, { name: 'Staff', path: '/admin', credentials: [{ username: 'ada', password: 'correct horse $1' }] })
  await remoteSettled()
  const guarded = [
    await curl('-H "Host: names.real.test" http://127.0.0.1/admin/'),
    await curl('-H "Host: names.real.test" -u \'ada:wrong\' http://127.0.0.1/admin/'),
    await curl('-H "Host: names.real.test" -u \'ada:correct horse $1\' http://127.0.0.1/admin/'),
    await curl('-H "Host: names.real.test" http://127.0.0.1/'),
  ].map(result => result.out.slice(0, 3))
  // 404 with the password: past the check, and there is no /admin to serve.
  check('on the machine: /admin asks for the password, takes the right one, and the rest of the site does not ask', JSON.stringify(guarded) === '["401","401","404","200"]', { guarded, event: await eventOutput(base, 'Adding security rule') })

  if (!SKIP.has('tls')) {
    const domains = (await api('GET', `${namedPath}/domains`)).json?.data ?? []
    const primary = domains.find((entry: any) => entry.attributes.name === 'names.real.test')
    const certificates = `${namedPath}/domains/${primary?.id}/certificates`
    const certDir = join(tmp, 'tls')
    await Bun.spawn(['bash', '-c', `mkdir -p ${certDir} && cd ${certDir} && openssl req -x509 -newkey rsa:2048 -nodes -keyout site.key -out site.crt -days 30 -subj /CN=names.real.test -addext subjectAltName=DNS:names.real.test 2>/dev/null && openssl genrsa -out other.key 2048 2>/dev/null`]).exited
    const pem = readFileSync(join(certDir, 'site.crt'), 'utf8')

    const wrong = await api('POST', certificates, { type: 'existing', existing: { certificate: pem, key: readFileSync(join(certDir, 'other.key'), 'utf8') }, enable: true })
    await remoteSettled()
    const wrongState = (await api('GET', `${certificates}/${wrong.json?.data?.id}`)).json?.data?.attributes
    check('a certificate with someone else\'s key reads failed, and nginx is left valid without it', wrongState?.status === 'failed' && (await onBox('nginx -t 2>&1 | tail -n1')).out.includes('successful') && !(await onBox('cat /etc/nginx/sites-available/names.real.test')).out.includes('listen 443'), { wrongState, event: await eventOutput(base, 'Installing certificate') })

    const good = await api('POST', certificates, { type: 'existing', existing: { certificate: pem, key: readFileSync(join(certDir, 'site.key'), 'utf8') }, enable: true })
    await remoteSettled()
    const goodState = (await api('GET', `${certificates}/${good.json?.data?.id}`)).json?.data?.attributes
    // Forge's certificate has no expiry of its own; InfraHQ keeps the one the
    // certificate gives, read on the server, for the site's dashboard.
    const certificateRow = getRecordById(Number(good.json?.data?.id))
    const expected = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10)
    check('an existing certificate reads installed and active, and InfraHQ keeps the expiry the certificate gives', goodState?.status === 'installed' && goodState?.active === true && String(certificateRow?.data.expires_at ?? '').slice(0, 10) === expected, { goodState, expires: certificateRow?.data.expires_at, expected, event: await eventOutput(base, 'Installing certificate') })
    const https = await onBox(`curl -s --cacert /dev/stdin --resolve names.real.test:443:127.0.0.1 https://names.real.test/ <<'PEM'\n${pem}PEM`)
    check('on the machine: the site is served over HTTPS with that certificate, and verifies', https.out.includes('This site is ready for its first deployment.'), https)
    check('on the machine: plain HTTP is sent to HTTPS', (await curl('-H "Host: names.real.test" http://127.0.0.1/old')).out === '301 https://names.real.test/old', await curl('-H "Host: names.real.test" http://127.0.0.1/old'))
    check('on the machine: the redirect rule and the password still apply over HTTPS', (await curl('-k --resolve names.real.test:443:127.0.0.1 https://names.real.test/old')).out === '301 https://names.real.test/new' && (await curl('-k --resolve names.real.test:443:127.0.0.1 https://names.real.test/admin/')).out.startsWith('401'), [await curl('-k --resolve names.real.test:443:127.0.0.1 https://names.real.test/old'), await curl('-k --resolve names.real.test:443:127.0.0.1 https://names.real.test/admin/')])

    await api('POST', `${certificates}/${good.json?.data?.id}/actions`, { action: 'disable' })
    await remoteSettled()
    check('on the machine: a disabled certificate takes the site back to plain HTTP', (await curl('-H "Host: names.real.test" http://127.0.0.1/')).out.startsWith('200'), await curl('-H "Host: names.real.test" http://127.0.0.1/'))
    await api('DELETE', `${certificates}/${good.json?.data?.id}`)
    await remoteSettled()
    check('on the machine: a removed certificate\'s files are gone', (await onBox(`ls /etc/nginx/ssl/names.real.test/${good.json?.data?.id} 2>&1`)).out.includes('No such file'), await onBox('ls -R /etc/nginx/ssl'))
  }

  await api('DELETE', `${namedPath}/domains/${alias.json?.data?.id}`)
  await remoteSettled()
  check('on the machine: a removed name is no longer served by the site', !(await onBox('cat /etc/nginx/sites-available/names.real.test')).out.includes('alias.real.test'), await onBox('cat /etc/nginx/sites-available/names.real.test'))

  // -------------------------------------------------------------------------
  section('Cancelling a deployment')
  await api('PUT', `${sitePath}/deployments/script`, { content: 'echo long-deploy-started\nsleep 300\necho never-reached' })
  const long = await api('POST', `${sitePath}/deployments`)
  const started = await until(() => api('GET', `${sitePath}/deployments/${long.json?.data?.id}/log`), answer => String(answer.json?.data?.attributes?.output ?? '').includes('long-deploy-started'), 60)
  check('a running deployment\'s output is shown while it runs', String(started.json?.data?.attributes?.output ?? '').includes('long-deploy-started'), started.json)
  const cancel = await api('DELETE', `${sitePath}/deployments/status`)
  const cancelled = await until(() => api('GET', `${sitePath}/deployments/${long.json?.data?.id}`), answer => answer.json?.data?.attributes?.status !== 'deploying', 60)
  check('DELETE deployments/status cancels it', cancel.status < 300 && cancelled.json?.data?.attributes?.status === 'cancelled', { cancel, state: cancelled.json?.data?.attributes })
  check('on the machine: its script was stopped, sleep and all', (await onBox('pgrep -f "slee[p] 300" || echo none')).out === 'none', await onBox('ps -ef | grep "sleep 300" | grep -v grep'))
  await api('PUT', `${sitePath}/deployments/script`, { content: 'cd $FORGE_SITE_PATH\ngit pull origin $FORGE_SITE_BRANCH\necho "redeployed by the cli" > deployed.txt' })

  // -------------------------------------------------------------------------
  section('Recipes and services')
  const recipe = await api('POST', `/orgs/${org}/recipes`, { name: 'Who', user: 'forge', script: 'echo "recipe as $(whoami) in $(pwd)"\nuname -s' })
  const recipeId = recipe.json?.data?.id
  await api('POST', `/orgs/${org}/recipes/${recipeId}/runs`, { servers: [Number(serverId)] })
  await remoteSettled()
  const run = (await api('GET', `/orgs/${org}/recipes/${recipeId}/runs`)).json?.data?.[0]
  const runOutput = (await api('GET', `/orgs/${org}/recipes/${recipeId}/runs/${run?.id}`)).json?.data?.attributes
  check('a recipe runs as its user and its output is kept', JSON.stringify(runOutput ?? {}).includes('recipe as forge in /home/forge') && JSON.stringify(runOutput ?? {}).includes('Linux'), { run, runOutput })

  const nginxPid = (await onBox('systemctl show -p MainPID --value nginx')).out
  await api('POST', `${base}/services/nginx/actions`, { action: 'reboot' })
  await remoteSettled()
  const nginxAfter = await onBox('systemctl show -p MainPID --value nginx; systemctl is-active nginx')
  check('on the machine: restarting nginx restarts nginx', nginxAfter.out.endsWith('active') && nginxAfter.out.split('\n')[0] !== nginxPid, { nginxPid, nginxAfter })

  // -------------------------------------------------------------------------
  if (!SKIP.has('php')) {
    section('PHP')
    const php = await until(() => api('GET', `${base}/php/versions`), answer => ['installed', 'failed'].includes(answer.json?.data?.[0]?.attributes?.status), 900)
    check('PHP 8.4 reads installed once it is', php.json?.data?.[0]?.attributes?.status === 'installed', { version: php.json?.data?.[0]?.attributes, event: (await eventOutput(base, 'Installing PHP')).slice(-800) })
    const version = await onBox('php8.4 -r "echo PHP_VERSION;" && echo && systemctl is-active php8.4-fpm')
    check('on the machine: php8.4 and its FPM service', /^8\.4\.\d+\nactive$/.test(version.out), version)

    const phpSite = await api('POST', `${base}/sites`, { type: 'php', name: 'php.real.test', php_version: 'php84' })
    const phpPath = `${base}/sites/${phpSite.json?.data?.id}`
    await api('POST', `${phpPath}/commands`, { command: 'printf \'<?php echo "php-" . PHP_MAJOR_VERSION . "." . PHP_MINOR_VERSION . " as " . get_current_user();\' > public/index.php && rm -f public/index.html' })
    await remoteSettled()
    const rendered = await onBox('curl -s -H "Host: php.real.test" http://127.0.0.1/')
    check('on the machine: nginx runs PHP for the site through FPM', rendered.out === 'php-8.4 as forge', { rendered, event: await eventOutput(base, 'Creating site php.real.test') })
  }

  // -------------------------------------------------------------------------
  if (!SKIP.has('database')) {
    section('Databases')
    await remoteSettled()
    const engine = await onBox('systemctl is-active postgresql')
    check('on the machine: the database engine is running', engine.out === 'active', { engine, event: (await eventOutput(base, 'Installing postgres')).slice(-600) })
    const schema = await api('POST', `${base}/database/schemas`, { name: 'shop', user: 'shop_app', password: 'p@ss\'word"1' })
    check('POST database with a user', schema.status === 202, schema)
    await remoteSettled()
    const listed = await onBox('sudo -u postgres psql -tAc "select datname from pg_database where datname = \'shop\'"; sudo -u postgres psql -tAc "select rolname from pg_roles where rolname = \'shop_app\'"')
    check('on the machine: the database and its user exist', listed.out === 'shop\nshop_app', { listed, event: await eventOutput(base, 'Creating database shop') })
    const connected = await onBox('PGPASSWORD=\'p@ss\'"\'"\'word"1\' psql -h 127.0.0.1 -U shop_app -d shop -tAc "select current_user"')
    check('on the machine: that user logs in with that password', connected.out === 'shop_app', connected)
    const table = await onBox('PGPASSWORD=\'p@ss\'"\'"\'word"1\' psql -h 127.0.0.1 -U shop_app -d shop -tAc "create table orders (id int); insert into orders values (7); select id from orders"')
    check('on the machine: and can create and use tables there', table.out.endsWith('7'), table)
    const schemaId = schema.json?.data?.id

    const storage = startStorage('AKIDREAL', 'real-secret', 'eu-test-1')
    const store = await api('POST', `/orgs/${org}/storage-providers`, { name: 'Backups', provider: 'custom', region: 'eu-test-1', endpoint: storage.endpoint, bucket: 'backups', access_key: 'AKIDREAL', secret_key: 'real-secret' })
    await api('POST', `${base}/database/backups`, { storage_provider_id: Number(store.json?.data?.id), name: 'Nightly', frequency: 'daily', time: '02:30', database_ids: [Number(schemaId)], retention: 1 })
    const backups = `${base}/database/backups/${(await api('GET', `${base}/database/backups`)).json?.data?.[0]?.id}/instances`
    await api('POST', backups)
    await remoteSettled()
    const backup = (await api('GET', backups)).json?.data?.[0]
    check('a backup of the database reaches the storage', backup?.attributes?.status === 'finished' && backup.attributes.size > 0 && storage.objects.size === 1, { backup, event: await eventOutput(base, 'Running backup'), requests: storage.requests })
    const asApp = (sql: string) => onBox(`PGPASSWORD='p@ss'"'"'word"1' psql -h 127.0.0.1 -U shop_app -d shop -tAc "${sql}"`)
    await asApp('delete from orders; insert into orders values (8); create table later (id int)')
    await api('POST', `${backups}/${backup?.id}/restores`, { database_id: Number(schemaId) })
    await remoteSettled()
    const restored = await asApp('select id from orders')
    check('on the machine: restoring brings the rows back, for the same user', restored.out === '7', { restored, event: await eventOutput(base, 'Restoring database shop') })
    check('on the machine: and drops what came after the backup', (await asApp('select to_regclass(\'later\') is null')).out === 't', await asApp('select 1'))
    check('on the machine: that user can still create tables', (await asApp('create table again (id int); select count(*) from again')).out.endsWith('0'), await asApp('create table again2 (id int)'))
    for (const [key] of storage.objects)
      storage.objects.set(key, Bun.gzipSync('CREATE TABLE half (id int); SELECT no_such_function();'))
    await api('POST', `${backups}/${backup?.id}/restores`, { database_id: Number(schemaId) })
    await remoteSettled()
    check('on the machine: a backup that does not load changes nothing', (await asApp('select id from orders')).out === '7', { event: await eventOutput(base, 'Restoring database shop') })
    await api('POST', backups)
    // Once for the backup, once for the removal it leads to.
    await remoteSettled()
    await remoteSettled()
    check('only as many backups as asked for stay in the storage', storage.objects.size === 1 && (await api('GET', backups)).json?.data?.length === 1, storage.requests)
    check('on the machine: nothing is left behind', (await onBox('ls -d /var/tmp/infrahq-backup.* 2>/dev/null | wc -l')).out === '0')
    storage.stop()

    await api('DELETE', `${base}/database/schemas/${schemaId}`)
    await remoteSettled()
    check('on the machine: DELETE drops the database', (await onBox('sudo -u postgres psql -tAc "select count(*) from pg_database where datname = \'shop\'"')).out === '0', await onBox('sudo -u postgres psql -lqt | head'))
  }

  // -------------------------------------------------------------------------
  section('The forge binary, over the API and over SSH')
  const cliHome = join(tmp, 'cli-home')
  // The CLI runs `ssh` and leaves the key to the user's own ssh setup. Here a
  // wrapper named `ssh` stands in for that setup, so nothing of this
  // machine's real ~/.ssh is read or written.
  const cliKey = join(tmp, '.ssh', 'cli_real')
  const realSsh = (await new Response(Bun.spawn(['which', 'ssh'], { stdout: 'pipe' }).stdout).text()).trim()
  await Bun.spawn(['bash', '-c', `mkdir -p ${tmp}/.ssh ${tmp}/bin && ssh-keygen -q -t ed25519 -N '' -C cli@real -f ${cliKey} && printf '#!/bin/sh\nexec ${realSsh} -i ${cliKey} -o IdentitiesOnly=yes -o UserKnownHostsFile=/dev/null "$@"\n' > ${tmp}/bin/ssh && chmod 755 ${tmp}/bin/ssh`]).exited
  // As npm installs it, when it has been built: Node running the bundle.
  const built = join(ROOT, 'packages/forge-cli/dist/forge.js')
  const binary = existsSync(built) ? ['node', built] : [process.execPath, join(ROOT, 'packages/forge-cli/src/cli.ts')]
  console.log(`    | forge is ${binary.join(' ').replace(ROOT, '.')}`)
  const forge = async (...args: string[]): Promise<{ code: number, out: string }> => {
    const child = Bun.spawn([...binary, ...args], {
      env: { PATH: `${tmp}/bin:${process.env.PATH ?? ''}`, HOME: tmp, FORGE_CLI_HOME: cliHome, NO_COLOR: '1' },
      cwd: tmp,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    return { code, out: out + err }
  }
  const expectForge = async (args: string[], ...texts: string[]): Promise<void> => {
    const result = await forge(...args)
    check(`forge ${args.join(' ').replaceAll(tmp, '~').replace(token, '<token>')}`, result.code === 0 && texts.every(text => result.out.includes(text)), result)
  }
  await expectForge(['login', '--token', token, '--url', origin], 'Authenticated successfully')
  await expectForge(['server:switch', 'real-1'], 'Current server context changed successfully to real-1')
  // Adds the key through the API, then waits until it logs in over SSH.
  await expectForge(['ssh:configure', 'real-1', '--key', `${cliKey}.pub`, '--name', 'cli-real', '--user', 'forge'], 'SSH key based secure authentication configured successfully')
  await expectForge(['ssh:test'], 'SSH key based secure authentication is configured')
  await expectForge(['nginx:status'], 'Nginx is up & running')
  await onBox('curl -s http://127.0.0.1/default-marker-request >/dev/null')
  await expectForge(['nginx:logs', 'access'], 'default-marker-request')
  if (!SKIP.has('php'))
    await expectForge(['php:status', '8.4'], 'is up & running')
  await expectForge(['site:list'], 'static.real.test')
  await api('POST', `${sitePath}/commands`, { command: 'mkdir -p storage/logs && echo site-log-line > storage/logs/laravel.log' })
  await remoteSettled()
  // Read by the CLI itself over SSH, from where Forge keeps a site's logs.
  await expectForge(['site:logs', 'static.real.test'], 'site-log-line')
  await expectForge(['daemon:status', String(daemonId)], 'The background process is running.')
  await expectForge(['daemon:logs', String(daemonId)], 'beat-')
  await expectForge(['command', 'static.real.test', '--command', 'cat README'], 'Hello World')
  await expectForge(['deploy', 'static.real.test', '--interval', '2'], 'Site deployed successfully')
  check('on the machine: the deployment the CLI started ran', (await onBox('cat /home/forge/static.real.test/deployed.txt')).out === 'redeployed by the cli', await onBox('cat /home/forge/static.real.test/deployed.txt'))
  if (!SKIP.has('database'))
    await expectForge(['database:status'], 'The database is up and running')
  // Symfony's global options, anywhere on the line.
  await expectForge(['site:list', '--no-ansi', '-n'], 'static.real.test')
  // An interactive session, as a person at a terminal has one.
  // script(1) gives it a terminal; what is typed is fed in on standard input.
  const terminal = Bun.spawn(['script', '-qec', `${binary.join(' ')} ssh`, '/dev/null'], {
    env: { PATH: `${tmp}/bin:${process.env.PATH ?? ''}`, HOME: tmp, FORGE_CLI_HOME: cliHome, NO_COLOR: '1', TERM: 'dumb' },
    cwd: tmp,
    stdin: new Blob(['echo in-session-$(whoami)\nexit\n']),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const timer = setTimeout(() => terminal.kill(), 60_000)
  const session = (await new Response(terminal.stdout).text()) + (await new Response(terminal.stderr).text())
  clearTimeout(timer)
  check('forge ssh opens a shell on the server as forge, in a terminal', /in-session-forge/.test(session) && await terminal.exited === 0, session)
  await expectForge(['env:pull', 'static.real.test', join(tmp, 'pulled.env')])
  check('forge env:pull wrote the environment the machine has', readFileSync(join(tmp, 'pulled.env'), 'utf8').includes('SECRET="it\'s $HOME"'), readFileSync(join(tmp, 'pulled.env'), 'utf8'))

  // -------------------------------------------------------------------------
  section('Removing things')
  await api('DELETE', `${base}/background-processes/${daemonId}`)
  await api('DELETE', `${base}/scheduled-jobs/${jobId}`)
  await api('DELETE', `${base}/ssh-keys/${keyId}`)
  await api('DELETE', sitePath)
  await remoteSettled()
  const gone = await onBox(`ls /etc/supervisor/conf.d/daemon-${daemonId}.conf /etc/cron.d/forge-job-${jobId} /etc/nginx/sites-enabled/static.real.test /home/forge/static.real.test 2>&1 | grep -c "No such file"; grep -c laptop@real /home/forge/.ssh/authorized_keys; nginx -t 2>&1 | tail -n1`)
  check('on the machine: the process, the job, the key and the site are all gone, and nginx is still valid', gone.out.startsWith('4\n0\n') && gone.out.includes('successful'), gone)
  check('InfraHQ can still reach the machine at the end', (await api('GET', `${base}/logs/nginx-error`)).status === 200 && (await api('GET', base)).json?.data?.attributes?.connection_status === 'connected', (await api('GET', base)).json?.data?.attributes)
}
catch (error) {
  check('the run completed', false, error instanceof Error ? `${error.message}\n${error.stack}` : String(error))
}
finally {
  await remoteSettled().catch(() => {})
  http.stop(true)
  rmSync(tmp, { recursive: true, force: true })
}

console.log(failures.length ? `\n${failures.length} failed:\n${failures.map(failure => `  - ${failure}`).join('\n')}` : '\nall good')
process.exit(failures.length ? 1 : 0)
