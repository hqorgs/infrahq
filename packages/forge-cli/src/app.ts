/**
 * The command runner: Laravel-style signatures, argument parsing, and the
 * helpers commands share (the current organization and server, the pickers).
 */
import type { CliIO } from './io'
import type { KeyRepository, RemoteRepository } from './remote'
import type { Clock, ConfigRepository, Files } from './support'
import { abort, abortIf, CliAbort } from './support'

export const VERSION = '1.0.0'

/** The Forge client as commands use it: any SDK method, by name. */
export type ForgeClient = Record<string, (...args: any[]) => any>

export interface CliContext {
  io: CliIO
  config: ConfigRepository
  /** The client, already authenticated; see authenticatedClient(). */
  forge: ForgeClient
  remote: RemoteRepository
  keys: KeyRepository
  time: Clock
  files: Files
  cwd: () => string
  /** The dashboard's address, for `open`. */
  dashboard: () => string
}

interface Argument { name: string, optional: boolean, fallback: string | null, description: string }
interface Option { name: string, short: string | null, takesValue: boolean, fallback: string | null, description: string }

export interface CommandDefinition {
  /** `name {argument?} {--option=default : description}`, as Laravel writes it. */
  signature: string
  description: string
  aliases?: string[]
  handle: (command: Invocation) => Promise<number | void>
}

export interface ParsedCommand extends CommandDefinition {
  name: string
  arguments: Argument[]
  options: Option[]
}

export function parseSignature(definition: CommandDefinition): ParsedCommand {
  const name = /^[\w:-]+/.exec(definition.signature.trim())![0]
  const parsed: ParsedCommand = { ...definition, name, arguments: [], options: [] }
  for (const [, body] of definition.signature.matchAll(/\{([^}]+)\}/g)) {
    const [token = '', description = ''] = body!.split(' : ').map(part => part.trim())
    if (token.startsWith('--')) {
      const [names = '', fallback] = token.slice(2).split('=')
      const [first = '', second] = names.split('|')
      parsed.options.push({ name: second ?? first, short: second ? first : null, takesValue: token.includes('='), fallback: fallback || null, description })
    }
    else {
      const [argument = '', fallback] = token.split('=')
      parsed.arguments.push({ name: argument.replace(/\?$/, ''), optional: argument.endsWith('?') || fallback !== undefined, fallback: fallback ?? null, description })
    }
  }
  return parsed
}

export type Parameters = Record<string, string | number | boolean | null | undefined>

/** Turn `site.com --interval 2 -f` into { site: 'site.com', '--interval': '2', '--follow': true }. */
export function parseArguments(command: ParsedCommand, argv: string[]): Parameters {
  const parameters: Parameters = {}
  const positional: string[] = []
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index]!
    if (token === '--') {
      positional.push(...argv.slice(index + 1))
      break
    }
    if (!token.startsWith('-') || token === '-') {
      positional.push(token)
      continue
    }
    const [flag = '', inline] = token.startsWith('--') ? token.slice(2).split(/=(.*)/s) : [token.slice(1, 2), token.length > 2 ? token.slice(2).replace(/^=/, '') : undefined]
    const option = command.options.find(candidate => token.startsWith('--') ? candidate.name === flag : candidate.short === flag)
    if (!option)
      abort(1, `The "${token.split('=')[0]}" option does not exist.`)
    if (!option.takesValue) {
      parameters[`--${option.name}`] = true
      continue
    }
    const value = inline ?? argv[++index]
    if (value === undefined)
      abort(1, `The "--${option.name}" option requires a value.`)
    parameters[`--${option.name}`] = value
  }
  if (positional.length > command.arguments.length)
    abort(1, `Too many arguments to "${command.name}" command, expected arguments "${command.arguments.map(argument => argument.name).join('", "')}".`)
  positional.forEach((value, index) => parameters[command.arguments[index]!.name] = value)
  return parameters
}

export class Invocation {
  private currentServerPromise: Promise<any> | null = null

  constructor(readonly app: Application, readonly command: ParsedCommand, private readonly parameters: Parameters, readonly ctx: CliContext) {}

  /** An argument's value, as a string, or null when it was not given and has no default. */
  argument(name: string): string | null {
    const value = this.parameters[name] ?? this.command.arguments.find(argument => argument.name === name)?.fallback
    return value === null || value === undefined ? null : String(value)
  }

  /** An option's value; a flag is true or false. */
  option(name: string): string | boolean | null {
    const option = this.command.options.find(candidate => candidate.name === name)
    const value = this.parameters[`--${name}`]
    if (option && !option.takesValue)
      return value === true || value === 'true' || value === 1
    return value === null || value === undefined ? option?.fallback ?? null : String(value)
  }

  /** Run another command inside this one. */
  call(name: string, parameters: Parameters = {}): Promise<number> {
    this.forgetServer()
    return this.app.call(name, parameters, this.ctx)
  }

  currentOrganization(): string {
    const slug = this.ctx.config.get<string>('organization')
    abortIf(slug === null, 1, 'You have not selected an organization. Use the \'organization:switch\' command.')
    return slug!
  }

  /** The selected server, fetched once per command. */
  currentServer(): Promise<any> {
    return this.currentServerPromise ??= (async () => {
      const serverId = this.ctx.config.get<number>('server')
      abortIf(serverId === null, 1, 'You have not selected a server. Use the \'server:switch\' command.')
      return this.ctx.io.spin(() => this.ctx.forge.server!(this.currentOrganization(), serverId), 'Retrieving server')
    })()
  }

  /** After the selection changed: fetch the server again when next asked. */
  forgetServer(): void {
    this.currentServerPromise = null
    this.ctx.remote.reset()
  }

  /** Everything a collection holds, across its pages. */
  async all(paginator: any): Promise<any[]> {
    const page = await paginator
    if (typeof page?.lazy !== 'function')
      return typeof page?.items === 'function' ? page.items() : [...(page ?? [])]
    const items: any[] = []
    for await (const item of page.lazy())
      items.push(item)
    return items
  }

  private async pick(given: string | null, items: any[], label: (item: any) => string, id: (item: any) => string | number, question: string, matches: (item: any, value: string) => boolean = (item, value) => label(item).toLowerCase().includes(value)): Promise<string | number> {
    if (given !== null)
      return items.find(item => label(item) === given) ? id(items.find(item => label(item) === given)) : given
    return this.ctx.io.search(question, value => Object.fromEntries(items.filter(item => matches(item, value.toLowerCase())).map(item => [id(item), label(item)])))
  }

  /** The id of the site named on the command line, or of the one picked. */
  async askForSite(question: string): Promise<string | number> {
    const organization = this.currentOrganization()
    const server = await this.currentServer()
    const sites = await this.ctx.io.spin(() => this.all(this.ctx.forge.serverSites!(organization, server.id)), 'Retrieving sites')
    abortIf(sites.length === 0, 1, 'This server does not have any sites.')
    return this.pick(this.argument('site'), sites, site => site.name, site => site.id, question)
  }

  async askForServer(question: string): Promise<string | number> {
    const servers = (await this.ctx.io.spin(() => this.all(this.ctx.forge.servers!(this.currentOrganization())), 'Retrieving servers')).filter(server => !server.revoked)
    abortIf(servers.length === 0, 1, 'This account does not have any servers.')
    return this.pick(this.argument('server'), servers, server => server.name, server => server.id, question)
  }

  async askForOrganization(question: string): Promise<string> {
    const slug = this.argument('organization')
    if (slug !== null)
      return slug
    const organizations = await this.ctx.io.spin(async () => [...(await this.ctx.forge.organizations!())], 'Retrieving organizations')
    abortIf(organizations.length === 0, 1, 'This account does not belong to any organizations.')
    return String(await this.pick(null, organizations, organization => organization.name, organization => organization.slug, question, (organization, value) => organization.name.toLowerCase().includes(value) || organization.slug.toLowerCase().includes(value)))
  }

  async askForBackgroundProcess(question: string): Promise<string | number> {
    const organization = this.currentOrganization()
    const server = await this.currentServer()
    const processes = await this.ctx.io.spin(() => this.all(this.ctx.forge.backgroundProcesses!(organization, server.id)), 'Retrieving background processes')
    abortIf(processes.length === 0, 1, 'This server does not have any background processes.')
    return this.pick(this.argument('backgroundProcess'), processes, process => process.command, process => process.id, question)
  }

  /** Log text, one marked line each. */
  displayLogs(logs: unknown): void {
    const text = String(logs ?? '').trim()
    if (text)
      text.split('\n').forEach(line => this.ctx.io.line(`  ▕ ${line}`))
  }

  newLine(): void {
    this.ctx.io.line('')
  }
}

export class Application {
  private readonly commands = new Map<string, ParsedCommand>()

  constructor(definitions: CommandDefinition[]) {
    for (const definition of definitions) {
      const command = parseSignature(definition)
      for (const name of [command.name, ...(command.aliases ?? [])])
        this.commands.set(name, command)
    }
  }

  find(name: string): ParsedCommand | undefined {
    return this.commands.get(name)
  }

  /** The commands, once each, by name. */
  all(): ParsedCommand[] {
    return [...new Set(this.commands.values())].sort((a, b) => a.name.localeCompare(b.name))
  }

  /** Run a command by name with parsed parameters. Aborts are thrown, for the caller to report. */
  async call(name: string, parameters: Parameters, ctx: CliContext): Promise<number> {
    const command = this.find(name)
    if (!command)
      abort(1, `Command "${name}" is not defined.`)
    for (const argument of command.arguments) {
      if (!argument.optional && (parameters[argument.name] === undefined || parameters[argument.name] === null))
        abort(1, `Not enough arguments (missing: "${argument.name}").`)
    }
    return (await command.handle(new Invocation(this, command, parameters, ctx))) ?? 0
  }

  /** Run from a command line; prints what went wrong and returns the exit code. */
  async run(argv: string[], ctx: CliContext): Promise<number> {
    // Symfony's global options, anywhere on the line, before the command or after it.
    const globals = new Set(['-n', '--no-interaction', '-q', '--quiet', '-v', '-vv', '-vvv', '--verbose', '--ansi', '--no-ansi'])
    const given = argv.filter(token => globals.has(token))
    ctx.io.configure?.({
      interactive: given.some(token => token === '-n' || token === '--no-interaction') ? false : undefined,
      quiet: given.some(token => token === '-q' || token === '--quiet'),
      colour: given.includes('--ansi') ? true : given.includes('--no-ansi') ? false : undefined,
    })
    const dashes = argv.indexOf('--')
    const [name, ...rest] = argv.filter((token, index) => !globals.has(token) || (dashes !== -1 && index > dashes))
    try {
      if (!name || name === 'list' || name === '--help' || name === '-h')
        return this.list(ctx.io)
      if (name === '--version' || name === '-V') {
        ctx.io.line(`InfraHQ Forge CLI ${VERSION}`)
        return 0
      }
      if (name === 'help' || rest.includes('--help') || rest.includes('-h'))
        return this.help(name === 'help' ? rest[0] ?? '' : name, ctx.io)
      const command = this.find(name)
      if (!command)
        abort(1, `Command "${name}" is not defined.`)
      return await this.call(name, parseArguments(command, rest), ctx)
    }
    catch (error) {
      if (error instanceof CliAbort) {
        ctx.io.error(error.message)
        return error.code
      }
      ctx.io.error(error instanceof Error ? error.message : String(error))
      return 1
    }
  }

  private list(io: CliIO): number {
    io.line(`InfraHQ Forge CLI ${VERSION}`)
    io.line('')
    io.line('Usage: forge <command> [arguments] [options]')
    io.line('')
    const commands = this.all()
    const width = Math.max(...commands.map(command => command.name.length))
    const groupOf = (command: ParsedCommand): string => command.name.includes(':') ? command.name.split(':')[0]! : ''
    // Commands on their own first, then each group under its name.
    let group = ''
    for (const command of [...commands].sort((a, b) => groupOf(a).localeCompare(groupOf(b)) || a.name.localeCompare(b.name))) {
      if (groupOf(command) !== group) {
        group = groupOf(command)
        io.line(` ${group}`)
      }
      io.line(`  ${command.name.padEnd(width)}  ${command.description}`)
    }
    return 0
  }

  private help(name: string, io: CliIO): number {
    const command = this.find(name)
    if (!command)
      abort(1, `Command "${name}" is not defined.`)
    io.line(`Description:\n  ${command.description}\n`)
    io.line(`Usage:\n  ${[command.name, ...command.options.length ? ['[options]'] : [], ...command.arguments.map(argument => argument.optional ? `[<${argument.name}>]` : `<${argument.name}>`)].join(' ')}`)
    if (command.aliases?.length)
      io.line(`  ${command.aliases.join('\n  ')}`)
    if (command.arguments.length)
      io.line(`\nArguments:\n${command.arguments.map(argument => `  ${argument.name.padEnd(20)}${argument.description}${argument.fallback ? ` [default: "${argument.fallback}"]` : ''}`).join('\n')}`)
    if (command.options.length)
      io.line(`\nOptions:\n${command.options.map(option => `  ${`${option.short ? `-${option.short}, ` : '    '}--${option.name}${option.takesValue ? `[=${option.name.toUpperCase()}]` : ''}`.padEnd(28)}${option.description}${option.fallback ? ` [default: "${option.fallback}"]` : ''}`).join('\n')}`)
    return 0
  }
}
