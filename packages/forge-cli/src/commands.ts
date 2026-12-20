/**
 * The Forge CLI's commands: same names, aliases, arguments, options,
 * questions and messages as laravel/forge-cli 2.x, so scripts and habits
 * built on `forge` carry over unchanged.
 */
import type { CommandDefinition, Invocation } from './app'
import { spawnSync } from 'node:child_process'
import { userInfo } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { shellWord } from './remote'
import { abort, abortIf, PhpVersion } from './support'

const EMPTY_LOGS = 'The requested logs could not be found or they are empty.'

// Shared pieces ---------------------------------------------------------------

async function ensureDatabaseExists(command: Invocation): Promise<any> {
  const server = await command.currentServer()
  abortIf(!server.databaseType, 1, 'No databases installed on this server.')
  return server
}

async function ensurePhpExists(command: Invocation): Promise<any> {
  const server = await command.currentServer()
  abortIf(!server.phpVersion, 1, 'PHP is not installed on this server.')
  return server
}

function databaseEngine(type: string): 'mysql' | 'postgres' | null {
  if (type.startsWith('mysql') || type.startsWith('mariadb'))
    return 'mysql'
  return type.startsWith('postgres') ? 'postgres' : null
}

function databaseLogKey(type: string): string | null {
  for (const [prefix, key] of [['mysql', 'database-mysql'], ['mariadb', 'database-mariadb'], ['postgres', 'database-postgresql']] as const) {
    if (type.startsWith(prefix))
      return key
  }
  return null
}

/** The PHP version asked for on the command line, or the server's own. */
function phpVersionFor(command: Invocation, server: any): PhpVersion {
  const version = command.argument('version')
  abortIf(version !== null && !PhpVersion.VERSIONS.includes(version), 1, `PHP version needs to be one of these values: ${PhpVersion.VERSIONS.join(', ')}.`)
  return PhpVersion.of(version || server.phpVersion)
}

function showLogs(command: Invocation, logs: unknown): void {
  abortIf(!logs, 1, EMPTY_LOGS)
  command.newLine()
  command.displayLogs(logs)
  command.newLine()
}

async function showRemoteLogs(command: Invocation, files: string | string[], follow: boolean): Promise<void> {
  command.newLine()
  const result = await command.ctx.remote.tail(files, chunk => command.displayLogs(chunk), follow ? ['-f'] : [])
  const [exitCode, output] = Array.isArray(result) ? result : [0, []]
  abortIf(!output?.length || (exitCode > 0 && exitCode < 255), 1, EMPTY_LOGS)
  command.newLine()
}

async function serviceIsRunning(command: Invocation, service: string): Promise<void> {
  await command.ctx.io.spin(async () => {
    const [exitCode] = await command.ctx.remote.exec(`systemctl is-active --quiet ${service}`)
    abortIf(exitCode !== 0, 1, 'Service is not running.')
  }, 'Checking the service status')
}

/** Ask before a restart that takes sites down; true when it went ahead. */
async function restart(command: Invocation, question: string, label: string, action: () => Promise<unknown>): Promise<boolean> {
  if (!await command.ctx.io.confirm(question))
    return false
  await command.ctx.io.spin(action, label)
  return true
}

async function backgroundProcess(command: Invocation, question: string): Promise<{ organization: string, server: any, process: any }> {
  const organization = command.currentOrganization()
  const server = await command.currentServer()
  const processId = await command.askForBackgroundProcess(question)
  const process = await command.ctx.io.spin(() => command.ctx.forge.backgroundProcess!(organization, server.id, Number(processId)), 'Retrieving background process')
  return { organization, server, process }
}

const environmentFile = (command: Invocation, site: any): string => command.argument('file') || `${command.ctx.cwd()}/.env.forge.${site.id}`

/** Seconds between two timestamps, whichever came first. */
function secondsBetween(start: unknown, end: unknown): number {
  // "2021-07-20 12:50:01" and "2021-07-20T12:50:01Z" are the same instant.
  const parse = (value: unknown): number => Date.parse(String(value ?? '').replace(' ', 'T').replace(/(\d)$/, '$1Z'))
  const seconds = Math.abs(Math.trunc((parse(end) - parse(start)) / 1000))
  return Number.isFinite(seconds) ? seconds : 0
}

// Commands --------------------------------------------------------------------

export const commands: CommandDefinition[] = [
  {
    signature: 'login {--token= : Forge API token} {--url= : Address of the InfraHQ instance, such as https://infra.example.com}',
    description: 'Authenticate with InfraHQ',
    async handle(command) {
      const { config, forge, io } = command.ctx
      const url = command.option('url')
      if (url) {
        let parsed: URL | null = null
        try {
          parsed = new URL(String(url))
        }
        catch {}
        abortIf(!parsed || !['http:', 'https:'].includes(parsed.protocol), 1, `"${url}" is not an address. Give it in full, such as https://infra.example.com.`)
        config.set('base', `${parsed!.origin}${parsed!.pathname.replace(/\/+$/, '').replace(/\/api\/forge$/, '')}/api/forge/`)
      }
      const token = command.option('token') ?? await io.password('Please enter your Forge API token')
      abortIf(!token, 1, 'An API token is required.')
      config.set('token', token)
      const { email } = await forge.user!()
      const organizations = [...(await forge.organizations!())]
      if (organizations.length === 1)
        config.set('organization', organizations[0].slug)
      io.info(`Authenticated successfully as ${email}`)
    },
  },
  {
    signature: 'logout',
    description: 'Logout from InfraHQ',
    async handle(command) {
      // The address stays: logging in again goes to the same InfraHQ, not to
      // a default one that would be handed this instance's token.
      for (const key of ['token', 'organization', 'server'])
        command.ctx.config.forget(key)
      command.ctx.io.info('Logged out successfully')
    },
  },
  {
    signature: 'organization:current',
    description: 'Determine your current organization',
    aliases: ['org:current'],
    async handle(command) {
      const organization = await command.ctx.forge.organization!(command.currentOrganization())
      command.ctx.io.info(`You are currently within the ${organization.name} (${organization.slug}) organization context.`)
    },
  },
  {
    signature: 'organization:list',
    description: 'List the organizations',
    aliases: ['org:list'],
    async handle(command) {
      const { forge, io } = command.ctx
      const organizations = await io.spin(async () => [...(await forge.organizations!())], 'Retrieving organizations')
      io.table(['Name', 'Slug'], organizations.map(organization => [organization.name, organization.slug]))
    },
  },
  {
    signature: 'organization:switch {organization? : The organization name}',
    description: 'Switch to a different organization',
    aliases: ['org:switch'],
    async handle(command) {
      const { config, forge, io } = command.ctx
      const organization = await forge.organization!(await command.askForOrganization('Which organization would you like to switch to'))
      config.set('organization', organization.slug)
      config.forget('server')
      command.forgetServer()
      io.info(`Current organization changed successfully to ${organization.name}`)
    },
  },
  {
    signature: 'server:current',
    description: 'Determine your current server',
    aliases: ['current'],
    async handle(command) {
      const server = await command.currentServer()
      command.ctx.io.info(`You are currently within the ${server.name} server context.`)
    },
  },
  {
    signature: 'server:list',
    description: 'List the servers',
    async handle(command) {
      const { forge, io } = command.ctx
      const servers = (await io.spin(() => command.all(forge.servers!(command.currentOrganization())), 'Retrieving servers')).filter(server => !server.revoked)
      io.table(['ID', 'Name', 'IP Address'], servers.map(server => [server.id, server.name, server.ipAddress]))
    },
  },
  {
    signature: 'server:switch {server? : The server name}',
    description: 'Switch to a different server',
    aliases: ['switch'],
    async handle(command) {
      const { config, forge, io } = command.ctx
      const serverId = await command.askForServer('Which server would you like to switch to')
      const server = await io.spin(() => forge.server!(command.currentOrganization(), serverId), 'Retrieving server')
      config.set('server', server.id)
      command.forgetServer()
      io.info(`Current server context changed successfully to ${server.name}`)
    },
  },
  {
    signature: 'site:list',
    description: 'List the sites',
    async handle(command) {
      const { forge, io } = command.ctx
      const server = await command.currentServer()
      const sites = await io.spin(() => command.all(forge.serverSites!(command.currentOrganization(), server.id)), 'Retrieving sites')
      if (sites.length === 0)
        return io.warning('No sites found.')
      io.table(['ID', 'Name', 'PHP'], sites.map(site => [site.id, site.name, site.phpVersion ? String(site.phpVersion).replace('PHP ', '') : 'None']))
    },
  },
  {
    signature: 'site:logs {site? : The site name} {--f|follow : Monitor the log changes in realtime}',
    description: 'Retrieve the latest site log messages',
    async handle(command) {
      const { forge, io } = command.ctx
      const siteId = await command.askForSite('Which site would you like to retrieve the logs from')
      const site = await io.spin(() => forge.organizationSite!(command.currentOrganization(), Number(siteId)), 'Retrieving site')
      io.info('Retrieving the latest site logs')
      const files = String(site.appType ?? '').toLowerCase() === 'wordpress' ? ['public/wp-content/*.log', 'wp-content/*.log'] : ['shared/storage/logs/*.log', 'storage/logs/*.log']
      await showRemoteLogs(command, files.map(file => `/home/${site.user}/${site.name}/${file}`), command.option('follow') === true)
    },
  },
  {
    signature: 'deploy {site? : The site name} {--interval=5 : The number of seconds to wait between polling for deployment status} {--timeout=900 : The number of seconds to wait for the deployment to finish before timing out (0 for no timeout)}',
    description: 'Deploy a site',
    async handle(command) {
      const { forge, io, time } = command.ctx
      const siteId = Number(await command.askForSite('Which site would you like to deploy'))
      const organization = command.currentOrganization()
      const site = await forge.organizationSite!(organization, siteId)
      abortIf(site.deploymentStatus !== null && site.deploymentStatus !== undefined, 1, 'This site is already deploying.')
      const server = await command.currentServer()
      let deployment = await io.spin(() => forge.createDeployment!(organization, server.id, site.id), 'Queuing deployment')
      const interval = Number(command.option('interval')) || 0
      const timeout = Number(command.option('timeout')) || 0
      deployment = await io.spin(async () => {
        const startedAt = time.now()
        while (['pending', 'queued', 'deploying'].includes(deployment.status)) {
          abortIf(timeout > 0 && time.now() - startedAt >= timeout, 1, 'Timed out waiting for the deployment to finish.')
          await time.sleep(interval)
          deployment = await forge.deployment!(organization, server.id, site.id, deployment.id)
        }
        return deployment
      }, 'Deploying')
      const log = await forge.deploymentLog!(organization, server.id, site.id, deployment.id)
      command.newLine()
      command.displayLogs(log)
      command.newLine()
      abortIf(['failed', 'failed-build', 'cancelled'].includes(deployment.status), 1, 'The deployment failed.')
      io.info(`Site deployed successfully. (${secondsBetween(deployment.startedAt, deployment.endedAt)}s)`)
      io.table(['Deployment ID', 'Site URL'], [[String(deployment.id), `https://${site.name}`]])
    },
  },
  {
    signature: 'deploy:logs {site? : The site name}',
    description: 'Retrieve the latest deployment log messages',
    async handle(command) {
      const { forge, io } = command.ctx
      const siteId = Number(await command.askForSite('Which site would you like to retrieve the deployment logs from'))
      const organization = command.currentOrganization()
      const server = await command.currentServer()
      const deployment = await io.spin(async () => (await forge.deployments!(organization, server.id, siteId, { sort: '-created_at', page: { size: 1 } })).items()[0] ?? null, 'Retrieving deployments')
      abortIf(deployment === null, 1, 'This site has not been deployed.')
      command.newLine()
      command.displayLogs(await io.spin(() => forge.deploymentLog!(organization, server.id, siteId, deployment.id), 'Retrieving deployment logs'))
      command.newLine()
    },
  },
  {
    signature: 'env:pull {site? : The site name} {file? : File to write the environment variables to}',
    description: 'Download the environment file for the given site',
    async handle(command) {
      const { files, forge, io } = command.ctx
      const siteId = await command.askForSite('Which site would you like to download the environment file from')
      const organization = command.currentOrganization()
      const server = await command.currentServer()
      const site = await io.spin(() => forge.organizationSite!(organization, Number(siteId)), 'Retrieving site')
      const file = environmentFile(command, site)
      if (command.argument('file') === null && files.exists(file) && !await io.confirm(`File already exists with the name ${basename(file)}. Would you like to overwrite it?`))
        return 0
      files.delete(file)
      files.put(file, await io.spin(() => forge.siteEnvironment!(organization, server.id, site.id), 'Downloading environment file'))
      io.info(`Environment variables written to ${basename(file)}`)
    },
  },
  {
    signature: 'env:push {site? : The site name} {file? : File to upload the environment variables from}',
    description: 'Upload the environment file for the given site',
    async handle(command) {
      const { files, forge, io } = command.ctx
      const siteId = await command.askForSite('Which site would you like to upload the environment file to')
      const organization = command.currentOrganization()
      const server = await command.currentServer()
      const site = await io.spin(() => forge.organizationSite!(organization, Number(siteId)), 'Retrieving site')
      const file = environmentFile(command, site)
      const asked = command.argument('file') === null
      abortIf(!files.exists(file), 1, 'The environment variables for that site have not been downloaded.')
      if (asked && !await io.confirm(`Would you like to update the site environment file with the contents of ${basename(file)}?`))
        return 0
      await io.spin(() => forge.updateSiteEnvironment!(organization, server.id, site.id, files.get(file)), `Uploading ${basename(file)}`)
      io.info(`Environment variables uploaded successfully to ${site.name}`)
      io.info('You may need to deploy the site for the new variables to take effect.')
      if (asked && await io.confirm(`Would you like to delete the environment file ${basename(file)} from your machine?`))
        files.delete(file)
    },
  },
  {
    signature: 'command {site? : The site name} {--command= : The command that should be executed}',
    description: 'Execute a CLI command',
    async handle(command) {
      const { forge, io, time } = command.ctx
      const siteId = Number(await command.askForSite('Which site would you like to run the command on'))
      const organization = command.currentOrganization()
      const server = await command.currentServer()
      const text = command.option('command') ?? await io.text('What command would you like to execute')
      let run = await io.spin(async () => {
        await forge.createCommand!(organization, server.id, siteId, { command: text })
        // Commands list newest first, so the head of the list is the one just queued.
        return (await forge.commands!(organization, server.id, siteId)).items()[0]
      }, 'Queuing command')
      run = await io.spin(async () => {
        while (['waiting', 'running'].includes(run.status)) {
          await time.sleep(1)
          run = await forge.command!(organization, server.id, siteId, run.id)
        }
        return run
      }, 'Running command')
      const output = await forge.commandOutput!(organization, server.id, siteId, run.id)
      command.newLine()
      command.displayLogs(output)
      command.newLine()
      abortIf(run.status !== 'finished', 1, 'The command failed.')
      io.info('Command run successfully.')
    },
  },
  {
    signature: 'open {site? : The site name}',
    description: 'Open a site in the InfraHQ dashboard',
    async handle(command) {
      const { io } = command.ctx
      const siteId = Number(await command.askForSite('Which site would you like to open'))
      const server = await command.currentServer()
      const url = `${command.ctx.dashboard()}/dashboard/servers?server=${server.id}&site=${siteId}`
      const opener = process.platform === 'darwin' ? 'open' : process.platform === 'linux' ? 'xdg-open' : null
      if (!opener)
        return io.info(`Can't open your browser, you'll have to manually navigate to ${url}`)
      io.info('Opening site in your browser...')
      spawnSync(opener, [url], { stdio: 'ignore' })
    },
  },
  {
    signature: 'tinker {site? : The site name}',
    description: 'Tinker with a site',
    async handle(command) {
      const { forge, io, remote } = command.ctx
      const siteId = Number(await command.askForSite('Which site would you like to tinker with'))
      const site = await forge.organizationSite!(command.currentOrganization(), siteId)
      abortIf(!site.phpVersion, 1, 'This site does not run PHP.')
      io.info('Establishing tinker connection')
      const directory = `/home/${site.user}/${site.name}${site.zeroDowntimeDeployments ? '/current' : ''}`
      return remote.passthru(`cd ${shellWord(directory)} && ${PhpVersion.of(site.phpVersion).binary()} artisan tinker`)
    },
  },
  {
    signature: 'background-process:list',
    description: 'List the background processes',
    aliases: ['daemon:list'],
    async handle(command) {
      const { forge, io } = command.ctx
      const organization = command.currentOrganization()
      const server = await command.currentServer()
      const processes = await io.spin(() => command.all(forge.backgroundProcesses!(organization, server.id)), 'Retrieving background processes')
      if (processes.length === 0)
        return io.warning('No background processes found.')
      io.table(['ID', 'Command', 'Status'], processes.map(process => [process.id, process.command, String(process.status ?? '').replace(/^./, first => first.toUpperCase())]))
    },
  },
  {
    signature: 'background-process:logs {backgroundProcess? : The background process ID} {--f|follow : Monitor the log changes in realtime}',
    description: 'Retrieve the latest background process log messages',
    aliases: ['daemon:logs'],
    async handle(command) {
      const { forge, io } = command.ctx
      const { organization, server, process } = await backgroundProcess(command, 'Which background process would you like to retrieve the logs from')
      if (command.option('follow') === true) {
        abortIf(process.user === 'root', 1, 'Following logs from background processes run by [root] is not supported.')
        io.info('Retrieving the latest background process logs')
        return showRemoteLogs(command, `/home/${process.user}/.forge/daemon-${process.id}.log`, true)
      }
      showLogs(command, await io.spin(() => forge.backgroundProcessLog!(organization, server.id, process.id), 'Retrieving background process logs'))
    },
  },
  {
    signature: 'background-process:restart {backgroundProcess? : The background process ID}',
    description: 'Restart a background process',
    aliases: ['daemon:restart'],
    async handle(command) {
      const { forge, io } = command.ctx
      const { organization, server, process } = await backgroundProcess(command, 'Which background process would you like to restart')
      // Forge's CLI looks for "installed"; the API reports a healthy process as "running".
      abortIf(process.status !== 'installed' && process.status !== 'running', 1, 'This background process is not installed or running.')
      await io.spin(() => forge.performBackgroundProcessAction!(organization, server.id, process.id, { action: 'restart' }), 'Restarting background process')
      io.info('Background process restart initiated successfully.')
    },
  },
  {
    signature: 'background-process:status {backgroundProcess? : The background process ID}',
    description: 'Get the current status of a background process',
    aliases: ['daemon:status'],
    async handle(command) {
      const { process } = await backgroundProcess(command, 'Which background process would you like to check')
      command.ctx.io.info(`The background process is ${process.status}.`)
    },
  },
  {
    signature: 'database:logs',
    description: 'Retrieve the latest database log messages',
    async handle(command) {
      const { forge, io } = command.ctx
      const server = await ensureDatabaseExists(command)
      const logKey = databaseLogKey(server.databaseType)
      abortIf(logKey === null, 1, `Retrieving logs from [${server.databaseType}] databases is not supported.`)
      showLogs(command, await io.spin(() => forge.serverLog!(command.currentOrganization(), server.id, logKey), 'Retrieving database logs'))
    },
  },
  {
    signature: 'database:restart',
    description: 'Restart the database',
    async handle(command) {
      const server = await ensureDatabaseExists(command)
      const engine = databaseEngine(server.databaseType)
      if (engine === null)
        abort(1, `Restarting [${server.databaseType}] databases is not supported.`)
      const restarting = engine === 'mysql'
        ? await restart(command, 'The database may become unavailable while the MySQL service restarts. Continue?', 'Restarting MySQL', () => server.rebootMysql())
        : await restart(command, 'The database may become unavailable while the PostgreSQL service restarts. Continue?', 'Restarting PostgreSQL', () => server.rebootPostgres())
      if (restarting)
        command.ctx.io.info('Database restart initiated successfully.')
    },
  },
  {
    signature: 'database:shell {database? : The name of the database} {--user=forge : The username of the database user to connect as}',
    description: 'Start a database shell',
    async handle(command) {
      const { forge, io, remote } = command.ctx
      const server = await ensureDatabaseExists(command)
      const engine = databaseEngine(server.databaseType)
      abortIf(engine === null, 1, `Starting a [${server.databaseType}] database shell is not supported.`)
      const user = String(command.option('user'))
      const database = command.argument('database') ?? (await io.spin(async () => (await forge.databases!(command.currentOrganization(), server.id)).items()[0], 'Retrieving databases'))?.name ?? null
      abortIf(database === null, 1, 'No databases found.')
      io.info(`Establishing shell connection to ${server.name}@${database} database`)
      const password = await io.password(`Enter the password for database user ${user}`)
      abortIf(password === '', 1, 'Password can not be empty.')
      // The password goes to the server on standard input, into a file only
      // its owner can read, and from there into the client's environment. It
      // is on no command line, here or there, where anyone listing processes
      // would see it, and no character in it can change the command.
      const [stored, lines] = await remote.exec('umask 077 && file=$(mktemp /tmp/forge-db.XXXXXXXX) && cat > "$file" && echo "$file"', password)
      const file = lines.at(-1) ?? ''
      abortIf(stored !== 0 || !/^\/tmp\/forge-db\.\w+$/.test(file), 1, 'Unable to hand the password to the server.')
      const variable = engine === 'mysql' ? 'MYSQL_PWD' : 'PGPASSWORD'
      const client = engine === 'mysql'
        ? `mysql -u ${shellWord(user)} ${shellWord(String(database))}`
        // Over TCP: a database user is not a Unix user, and the socket expects one.
        : `psql -h 127.0.0.1 -U ${shellWord(user)} ${shellWord(String(database))}`
      return remote.passthru(`${variable}="$(cat ${file})"; rm -f ${file}; export ${variable}; exec ${client}`)
    },
  },
  {
    signature: 'database:status',
    description: 'Get the current status of the database',
    async handle(command) {
      const server = await ensureDatabaseExists(command)
      const engine = databaseEngine(server.databaseType)
      abortIf(engine === null, 1, `Checking the status of [${server.databaseType}] databases is not supported.`)
      // The service is postgresql, not postgres.
      await serviceIsRunning(command, engine === 'postgres' ? 'postgresql' : engine!)
      command.ctx.io.info('The database is up and running')
    },
  },
  {
    signature: 'nginx:logs {type=error : The log type}',
    description: 'Retrieve the latest Nginx log messages',
    async handle(command) {
      const { forge, io } = command.ctx
      const type = command.argument('type')!
      abortIf(!['error', 'access'].includes(type), 1, 'Log type must be "error" or "access".')
      const server = await command.currentServer()
      showLogs(command, await io.spin(() => forge.serverLog!(command.currentOrganization(), server.id, `nginx-${type}`), `Retrieving ${type} logs`))
    },
  },
  {
    signature: 'nginx:restart',
    description: 'Restart Nginx',
    async handle(command) {
      const server = await command.currentServer()
      if (await restart(command, 'The sites may become unavailable while the Nginx service restarts. Continue?', 'Restarting Nginx', () => server.rebootNginx()))
        command.ctx.io.info('Nginx restart initiated successfully.')
    },
  },
  {
    signature: 'nginx:status',
    description: 'Get the current status of Nginx',
    async handle(command) {
      await serviceIsRunning(command, 'nginx')
      command.ctx.io.info('Nginx is up & running')
    },
  },
  {
    signature: 'php:logs {version? : The PHP version}',
    description: 'Retrieve the latest PHP log messages',
    async handle(command) {
      const { forge, io } = command.ctx
      const server = await ensurePhpExists(command)
      const version = phpVersionFor(command, server)
      showLogs(command, await io.spin(() => forge.serverLog!(command.currentOrganization(), server.id, version.forgeKey()), 'Retrieving PHP logs'))
    },
  },
  {
    signature: 'php:restart {version? : The PHP version}',
    description: 'Restart PHP',
    async handle(command) {
      const server = await ensurePhpExists(command)
      const version = phpVersionFor(command, server)
      if (await restart(command, `The sites may become unavailable while the PHP ${version.release()} service restarts. Continue?`, `Restarting PHP ${version.release()}`, () => server.rebootPHP(version.forgeKey())))
        command.ctx.io.info(`PHP ${version.release()} restart initiated successfully.`)
    },
  },
  {
    signature: 'php:status {version? : The PHP version}',
    description: 'Get the current status of PHP',
    async handle(command) {
      const server = await ensurePhpExists(command)
      const version = phpVersionFor(command, server)
      await serviceIsRunning(command, version.serviceName())
      command.ctx.io.info(`PHP ${version.release()} is up & running`)
    },
  },
  {
    signature: 'ssh {server? : The server name} {--u|user= : The user to connect to the server as}',
    description: 'Start an SSH session',
    async handle(command) {
      const { io, remote } = command.ctx
      if (command.argument('server') !== null)
        await command.call('server:switch', { server: command.argument('server') })
      const server = await command.currentServer()
      await io.spin(() => remote.ensureSshIsConfigured(), 'Establishing secure connection')
      io.info(`Connected to ${server.name}`)
      const exitCode = await remote.passthru(null, String(command.option('user') || 'forge'))
      abortIf(exitCode === 255, exitCode, 'Unable to connect to remote server. Have you configured an SSH key?')
      return exitCode
    },
  },
  {
    signature: 'ssh:configure {server? : The server name} {--key= : The path to the public key} {--name= : The key name on Forge} {--user= : The server username}',
    description: 'Configure SSH key based secure authentication',
    async handle(command) {
      const { forge, io, keys, remote, time } = command.ctx
      const serverId = await command.askForServer('Which server would you like to configure the SSH key based secure authentication')
      // eslint-disable-next-line eqeqeq
      if ((await command.currentServer()).id != serverId)
        await command.call('server:switch', { server: serverId })

      let key = command.option('key') as string | null
      if (key === null) {
        const choices: Record<string, string> = { create: 'Create new key' }
        for (const local of keys.local())
          choices[local] = `Reuse ${local.replace(`${keys.keysPath()}/`, '')}`
        const choice = await io.select('Which key would you like to use', choices)
        key = choice === 'create' ? null : choice
      }
      const name = String(command.option('name') || await io.text(`What should the SSH key be named${key ? ' in Forge' : ''}`, userInfo().username))
      const username = String(command.option('user') || await io.text('What username should we use for the selected server', 'forge'))

      const server = await command.currentServer()
      let localName: string
      let publicKey: string
      const given = key
      if (key) {
        [localName, publicKey] = keys.get(key)
      }
      else {
        [localName, publicKey] = keys.create(name)
        io.info(`Creating key ${localName}`)
      }
      io.info(`Adding key ${localName} with the name ${name} to server ${server.name}`)
      await forge.createSshKey!(command.currentOrganization(), server.id, { key: publicKey.trim(), name, username })
      // The private half sits beside the public key that was given, wherever that is.
      const privateKey = given?.includes('/') ? join(dirname(given), basename(localName, '.pub')) : `${keys.keysPath()}/${basename(localName, '.pub')}`
      remote.resolvePrivateKeyUsing(() => privateKey)
      // Checked as the user the key was added for.
      remote.connectAs(username)

      await io.spin(async () => {
        // The key takes a moment to reach the server.
        for (let attempt = 1; ; attempt++) {
          try {
            return await remote.ensureSshIsConfigured()
          }
          catch (error) {
            if (attempt === 12)
              throw error
            await time.sleep(5)
          }
        }
      }, 'Waiting for SSH key to be configured')
      io.info('SSH key based secure authentication configured successfully')
    },
  },
  {
    signature: 'ssh:test {server? : The server name} {--key= : The path to the private key}',
    description: 'Test the SSH key based secure authentication connection',
    async handle(command) {
      const { io, remote } = command.ctx
      if (command.argument('server') !== null)
        await command.call('server:switch', { server: command.argument('server') })
      const key = command.option('key')
      // A connection of its own, or one left open by an earlier command would answer for the key.
      if (key)
        remote.resolvePrivateKeyUsing(() => String(key), { share: false })
      await io.spin(() => remote.ensureSshIsConfigured(), 'Establishing secure connection')
      io.info('SSH key based secure authentication is configured')
    },
  },
]
