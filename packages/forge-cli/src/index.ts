/**
 * A drop-in for the Laravel Forge CLI that talks to InfraHQ.
 *
 *   forge login --url https://infra.example.com --token ...
 *   forge server:switch production
 *   forge deploy example.com
 *
 * Settings live in ~/.infrahq-forge/config.json, apart from the Forge CLI's
 * own, so both can be installed side by side. FORGE_API_TOKEN and
 * FORGE_API_BASE are read as the Forge CLI reads them.
 */
import type { CliContext, ForgeClient } from './app'
import type { CliIO } from './io'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_BASE_URL, FailedActionException, ForbiddenException, Forge, NotFoundException, ValidationException } from '../../sdk/src/forge/index'
import { Application } from './app'
import { commands } from './commands'
import { TerminalIO } from './io'
import { KeyRepository, RemoteRepository } from './remote'
import { abort, CliAbort, ConfigRepository, localFiles, systemClock } from './support'

export { Application, Invocation, parseArguments, parseSignature, VERSION } from './app'
export type { CliContext, CommandDefinition, ForgeClient, Parameters } from './app'
export { commands } from './commands'
export { plain, TerminalIO } from './io'
export type { CliIO } from './io'
export { KeyRepository, RemoteRepository } from './remote'
export { abort, CliAbort, ConfigRepository, localFiles, PhpVersion, systemClock } from './support'
export type { Clock, Files } from './support'

type Env = Record<string, string | undefined>

/** Where the API is: FORGE_API_BASE, then what `login --url` saved, then InfraHQ's own. */
export function apiBase(config: ConfigRepository, env: Env): string {
  return `${(env.FORGE_API_BASE || config.get<string>('base') || DEFAULT_BASE_URL).replace(/\/+$/, '')}/`
}

/** The message a JSON error body carries, or the body itself. */
function messageOf(body: string, fallback: string): string {
  try {
    return JSON.parse(body)?.message || fallback
  }
  catch {
    return body || fallback
  }
}

/**
 * The client as commands see it. Every call signs in first with the token of
 * the moment (so `login` works within one run) and API refusals become
 * aborts that say what the server said.
 */
export function authenticatedClient(client: any, config: ConfigRepository, env: Env): ForgeClient {
  return new Proxy({}, {
    get: (_, method: string) => async (...parameters: unknown[]) => {
      const token = config.get<string>('token') ?? env.FORGE_API_TOKEN ?? null
      if (!token)
        abort(1, 'Please authenticate using the \'login\' command before proceeding.')
      client.setApiKey(token, { baseUrl: apiBase(config, env) })
      try {
        return await client[method](...parameters)
      }
      catch (error) {
        if (error instanceof CliAbort)
          throw error
        if (error instanceof NotFoundException)
          abort(1, error.message || 'The resource you are looking for could not be found.')
        if (error instanceof ValidationException) {
          const bag = error.errors() ?? {}
          abort(1, [bag.message ?? error.message, ...Object.values(bag.errors ?? {}).flat().slice(1).map(String)].join('\n'))
        }
        if (error instanceof ForbiddenException || error instanceof FailedActionException)
          abort(1, messageOf(error.message, 'This action is not allowed.'))
        throw error instanceof Error ? new Error(messageOf(error.message, 'The request failed.')) : error
      }
    },
  }) as ForgeClient
}

export interface ContextOptions {
  env?: Env
  /** Where the settings and SSH sockets live. Defaults to ~/.infrahq-forge. */
  home?: string
  io?: CliIO
  client?: any
}

export function createContext(options: ContextOptions = {}): CliContext {
  const env = options.env ?? process.env
  const home = options.home ?? env.FORGE_CLI_HOME ?? join(homedir(), '.infrahq-forge')
  const config = new ConfigRepository(join(home, 'config.json'))
  const sockets = join(home, 'sockets')
  mkdirSync(sockets, { recursive: true, mode: 0o700 })
  return {
    io: options.io ?? new TerminalIO(),
    config,
    forge: authenticatedClient(options.client ?? new Forge(), config, env),
    remote: new RemoteRepository(sockets),
    keys: new KeyRepository(join(homedir(), '.ssh')),
    time: systemClock,
    files: localFiles,
    cwd: () => process.cwd(),
    dashboard: () => new URL(apiBase(config, env)).origin,
  }
}

export const application = new Application(commands)

/** Run a command line and return its exit code. */
export function run(argv: string[], options: ContextOptions = {}): Promise<number> {
  const ctx = createContext(options)
  ctx.remote.resolveServerUsing(async () => {
    const serverId = ctx.config.get<number>('server')
    const organization = ctx.config.get<string>('organization')
    if (serverId === null || organization === null)
      abort(1, 'You have not selected a server. Use the \'server:switch\' command.')
    return ctx.forge.server!(organization, serverId)
  })
  return application.run(argv, ctx)
}
