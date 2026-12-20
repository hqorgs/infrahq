/**
 * A drop-in for the Laravel Forge CLI that talks to InfraHQ.
 *
 *   forge login --url https://infra.example.com --token ...
 *   forge server:switch production
 *   forge deploy example.com
 *
 * Settings live in ~/.infrahq-forge/config.json, apart from the Forge CLI's
 * own, so both can be installed side by side. FORGE_API_TOKEN and
 * FORGE_API_BASE are read as the Forge CLI reads them; INFRAHQ_API_TOKEN is
 * a token meant for InfraHQ alone.
 */
import type { CliContext, ForgeClient } from './app'
import type { CliIO } from './io'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_BASE_URL, FailedActionException, ForbiddenException, Forge, NotFoundException, ValidationException } from '../../sdk/src/forge/index'
import { Application } from './app'
import { commands } from './commands'
import { TerminalIO } from './io'
import { KeyRepository, RemoteRepository } from './remote'
import { abort, abortIf, CliAbort, ConfigRepository, localFiles, systemClock } from './support'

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

/** The message a JSON error body carries, or the body itself, kept to a few lines. */
function messageOf(body: string, fallback: string): string {
  try {
    return JSON.parse(body)?.message || fallback
  }
  catch {
    // A proxy's error page is HTML: say so rather than print it.
    if (/^\s*</.test(body))
      return fallback
    return body.slice(0, 500) || fallback
  }
}

/** The token to send, and where it may go. */
function tokenFor(config: ConfigRepository, env: Env): string | null {
  const saved = config.get<string>('token')
  if (saved)
    return saved
  if (env.INFRAHQ_API_TOKEN)
    return env.INFRAHQ_API_TOKEN
  if (env.FORGE_API_TOKEN) {
    // A token in FORGE_API_TOKEN may well be a Laravel Forge token. It is
    // only sent once an address has been chosen for it, never to a default.
    abortIf(!env.FORGE_API_BASE && !config.get<string>('base'), 1, 'FORGE_API_TOKEN is set but no InfraHQ address is. Set FORGE_API_BASE (or run login --url), or give an InfraHQ token as INFRAHQ_API_TOKEN.')
    return env.FORGE_API_TOKEN
  }
  return null
}

/** Why a request never got an answer: the name did not resolve, the connection was refused, the certificate was wrong. */
function networkReason(error: Error, base: string): string | null {
  const cause = (error as Error & { cause?: { code?: string, message?: string } }).cause
  if (!cause && !/fetch failed|unable to connect|ECONNREFUSED|ENOTFOUND|certificate/i.test(error.message))
    return null
  const host = (() => {
    try {
      return new URL(base).host
    }
    catch {
      return base
    }
  })()
  return `Could not reach ${host}: ${cause?.code ?? cause?.message ?? error.message}.`
}

/**
 * The client as commands see it. Every call signs in first with the token of
 * the moment (so `login` works within one run) and API refusals become
 * aborts that say what the server said.
 */
export function authenticatedClient(client: any, config: ConfigRepository, env: Env): ForgeClient {
  return new Proxy({}, {
    get: (_, method: string) => async (...parameters: unknown[]) => {
      const token = tokenFor(config, env)
      if (!token)
        abort(1, 'Please authenticate using the \'login\' command before proceeding.')
      const base = apiBase(config, env)
      client.setApiKey(token, { baseUrl: base })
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
        const status = (error as { status?: number }).status
        if (status === 401)
          abort(1, 'Your API Token is invalid.')
        if (error instanceof Error) {
          const unreachable = networkReason(error, base)
          if (unreachable)
            abort(1, unreachable)
          throw new Error(messageOf(error.message, status ? `The request failed with status ${status}.` : 'The request failed.'))
        }
        throw error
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
  // Made when ssh first needs it, so a command that never connects never writes.
  const sockets = join(home, 'sockets')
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
