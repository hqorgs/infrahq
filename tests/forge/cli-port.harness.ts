/**
 * What the ported Forge CLI tests stand on: Mockery-style mocks and
 * Laravel's `artisan()` test helper, in TypeScript. The tests themselves are
 * generated (cli-port.generated.test.ts); this file is written by hand.
 */
import type { CliContext, CliIO, Parameters } from '../../packages/forge-cli/src/index'
import { expect } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { application, authenticatedClient, ConfigRepository, localFiles, parseArguments, plain } from '../../packages/forge-cli/src/index'
import * as F from '../../packages/sdk/src/forge'

const ANY = Symbol('any')

/** Loose, the way Mockery compares arguments: 2 matches "2", and order of keys does not matter. */
function same(expected: unknown, actual: unknown): boolean {
  if (expected === ANY)
    return true
  if (expected === null || actual === null || typeof expected !== 'object' || typeof actual !== 'object')
    return expected === actual || (expected != null && actual != null && typeof expected !== 'object' && typeof actual !== 'object' && String(expected) === String(actual)) || (expected == null && actual == null)
  const keys = Object.keys(expected as object)
  return keys.length === Object.keys(actual as object).length && keys.every(key => same((expected as any)[key], (actual as any)[key]))
}

class Expectation {
  private wanted: unknown[] | null = null
  private results: unknown[] = []
  private producer: ((...args: any[]) => unknown) | null = null
  private error: Error | null = null
  private least = 0
  private most = Number.POSITIVE_INFINITY
  /** Stands in only when the test set up nothing of its own for the method. */
  fallback = false
  calls = 0

  constructor(readonly owner: string, readonly method: string) {}

  with(...args: unknown[]): this {
    this.wanted = args
    return this
  }

  private times(least: number, most = least): this {
    this.least = least
    this.most = most
    return this
  }

  once(): this {
    return this.times(1)
  }

  twice(): this {
    return this.times(2)
  }

  never(): this {
    return this.times(0)
  }

  zeroOrMoreTimes(): this {
    return this.times(0, Number.POSITIVE_INFINITY)
  }

  byDefault(): this {
    this.fallback = true
    return this
  }

  andReturn(...results: unknown[]): this {
    this.results = results
    return this
  }

  andReturnUsing(producer: (...args: any[]) => unknown): this {
    this.producer = producer
    return this
  }

  andThrow(error: Error | (new (...args: any[]) => Error), message?: string): this {
    this.error = typeof error === 'function' ? new error(message) : error
    return this
  }

  accepts(args: unknown[]): boolean {
    if (this.calls >= this.most)
      return false
    // Trailing arguments left at their defaults are not written out in a `with()`.
    return this.wanted === null || (args.length >= this.wanted.length && this.wanted.every((wanted, index) => same(wanted, args[index])) && args.slice(this.wanted.length).every(extra => extra === undefined))
  }

  run(args: unknown[]): unknown {
    const call = this.calls++
    if (this.error)
      throw this.error
    if (this.producer)
      return this.producer(...args)
    return this.results.length ? this.results[Math.min(call, this.results.length - 1)] : undefined
  }

  verify(): void {
    if (this.calls < this.least)
      throw new Error(`${this.owner}.${this.method}() was expected ${this.least} time(s) but called ${this.calls} time(s)`)
  }
}

interface MockApi {
  shouldReceive: (method: string) => Expectation
  makePartial: () => any
  verifyMock: () => void
}

/** A mock. With a `target`, calls nobody set up fall through to it (a partial mock). */
function mock(owner: string, target: any = null): any {
  const expectations: Expectation[] = []
  const api: MockApi = {
    shouldReceive: (method) => {
      const expectation = new Expectation(owner, method)
      expectations.push(expectation)
      return expectation
    },
    makePartial: () => proxy,
    verifyMock: () => expectations.forEach(expectation => expectation.verify()),
  }
  const proxy: any = new Proxy(target ?? {}, {
    get(object, property, receiver) {
      if (typeof property === 'symbol' || property === 'then')
        return Reflect.get(object, property, receiver)
      if (property in api)
        return (api as any)[property]
      if (expectations.some(expectation => expectation.method === property)) {
        return (...args: unknown[]) => {
          const candidates = expectations.filter(expectation => expectation.method === property && expectation.accepts(args))
          const match = candidates.find(expectation => !expectation.fallback) ?? candidates[0]
          if (!match)
            throw new Error(`${owner}.${property}(${args.map(arg => JSON.stringify(arg)).join(', ')}) was not expected`)
          return match.run(args)
        }
      }
      if (target)
        return Reflect.get(object, property, receiver)
      return (...args: unknown[]) => {
        throw new Error(`${owner}.${property}(${args.map(arg => JSON.stringify(arg)).join(', ')}) was not expected`)
      }
    },
  })
  return proxy
}

interface Prompt { kind: 'search' | 'question' | 'confirm' | 'choice', label: string, answer: any, search?: string, answers?: Record<string, string> }

/** Records what a command prints and answers its questions from what the test expects. */
class TestIO implements CliIO {
  readonly lines: string[] = []
  readonly infos: string[] = []
  readonly warnings: string[] = []
  readonly tables: Array<{ headers: string[], rows: string[][] }> = []
  readonly prompts: Prompt[] = []

  line(text: string): void {
    this.lines.push(plain(text))
  }

  info(text: string): void {
    this.infos.push(text)
    this.lines.push(text)
  }

  warning(text: string): void {
    this.warnings.push(text)
    this.lines.push(text)
  }

  error(text: string): void {
    this.lines.push(text)
  }

  table(headers: string[], rows: unknown[][]): void {
    this.tables.push({ headers, rows: rows.map(row => row.map(cell => String(cell ?? ''))) })
  }

  async spin<T>(task: () => T | Promise<T>): Promise<T> {
    return task()
  }

  private next(kind: Prompt['kind'], label: string): Prompt {
    const prompt = this.prompts.shift()
    if (!prompt)
      throw new Error(`The command asked "${label}" and the test expected no question`)
    // A select and a plain question are one kind of expectation to Laravel's test helper.
    const kindOf = (name: string): string => name === 'choice' ? 'question' : name
    expect({ kind: kindOf(kind), label }).toEqual({ kind: kindOf(prompt.kind), label: prompt.label })
    return prompt
  }

  async text(label: string): Promise<string> {
    return String(this.next('question', label).answer ?? '')
  }

  async password(label: string): Promise<string> {
    return String(this.next('question', label).answer ?? '')
  }

  async confirm(label: string): Promise<boolean> {
    const answer = this.next('confirm', label).answer
    return answer === true || answer === 'yes'
  }

  async search(label: string, find: (value: string) => Record<string, string>): Promise<string> {
    const prompt = this.next('search', label)
    if (prompt.answers)
      expect(find(prompt.search ?? '')).toEqual(Object.fromEntries(Object.entries(prompt.answers).map(([key, name]) => [String(key), name])))
    return prompt.answer
  }

  async select(label: string): Promise<string> {
    return String(this.next('choice', label).answer)
  }
}

class PendingCommand {
  private readonly checks: Array<(exitCode: number) => void> = []

  constructor(private readonly test: CliTestCase, private readonly name: string, private readonly parameters: Parameters) {}

  expectsSearch(label: string, answer: any, search?: string, answers?: Record<string, string>): this {
    this.test.io.prompts.push({ kind: 'search', label, answer, search, answers })
    return this
  }

  expectsQuestion(label: string, answer: any): this {
    this.test.io.prompts.push({ kind: 'question', label, answer })
    return this
  }

  expectsConfirmation(label: string, answer: 'yes' | 'no' = 'no'): this {
    this.test.io.prompts.push({ kind: 'confirm', label, answer })
    return this
  }

  expectsChoice(label: string, answer: any): this {
    this.test.io.prompts.push({ kind: 'choice', label, answer })
    return this
  }

  expectsOutput(text: string): this {
    this.checks.push(() => expect(this.test.io.lines).toContain(text))
    return this
  }

  doesntExpectOutput(text: string): this {
    this.checks.push(() => expect(this.test.io.lines).not.toContain(text))
    return this
  }

  expectsPromptsInfo(text: string): this {
    this.checks.push(() => expect(this.test.io.infos).toContain(text))
    return this
  }

  expectsPromptsWarning(text: string): this {
    this.checks.push(() => expect(this.test.io.warnings).toContain(text))
    return this
  }

  expectsPromptsTable(headers: string[], rows: unknown[][]): this {
    this.checks.push(() => expect(this.test.io.tables).toContainEqual({ headers, rows: rows.map(row => row.map(cell => String(cell ?? ''))) }))
    return this
  }

  assertExitCode(code: number): this {
    this.checks.push(exitCode => expect(exitCode).toBe(code))
    return this
  }

  /** Laravel runs the command when the chain ends; here that is said out loud. */
  async run(): Promise<number> {
    const exitCode = await application.call(this.name, this.parameters, this.test.context())
    expect(this.test.io.prompts).toEqual([])
    this.checks.forEach(check => check(exitCode))
    return exitCode
  }
}

export class CliTestCase {
  private readonly home = mkdtempSync(join(tmpdir(), 'forge-cli-'))
  private readonly mocks: any[] = []
  readonly io = new TestIO()
  readonly config = new ConfigRepository(join(this.home, 'config.json')).set('token', '123123213').set('organization', 'personal').set('server', 1)
  readonly client = this.mock('client')
  readonly remote = this.mock('remote')
  readonly keys = this.mock('keys')
  readonly files = this.mock('File', { ...localFiles })
  /** Sleeping moves the clock forward and takes no time. */
  private slept = 0
  readonly time = { now: () => Math.floor(Date.now() / 1000) + this.slept, sleep: async (seconds: number) => void (this.slept += seconds) }

  constructor() {
    this.client.shouldReceive('setApiKey').zeroOrMoreTimes()
    // Bookkeeping the commands do on the connection, which the Forge CLI keeps inside its mock.
    for (const method of ['reset', 'resolveServerUsing', 'resolvePrivateKeyUsing', 'connectAs'])
      this.remote.shouldReceive(method).zeroOrMoreTimes().byDefault()
  }

  mock(owner: any = 'mock', target: any = null): any {
    // `Mockery::mock(Server::class)`: a server whose methods can be expected.
    const made = typeof owner === 'function' ? mock(owner.name, new owner()) : mock(String(owner), target)
    this.mocks.push(made)
    return made
  }

  any(): symbol {
    return ANY
  }

  fakePaginator(items: any[] = []): F.CursorPaginator {
    return new F.CursorPaginator(items, null, null, new F.Forge(), '', F.Resource)
  }

  context(): CliContext {
    return {
      io: this.io,
      config: this.config,
      forge: authenticatedClient(this.client, this.config, {}),
      remote: this.remote,
      keys: this.keys,
      time: this.time,
      files: this.files,
      cwd: () => process.cwd(),
      dashboard: () => 'https://infrahq.test',
    }
  }

  /** `$this->artisan('deploy', ['site' => 2])`, or with the arguments written inline. */
  artisan(command: string, parameters: Parameters = {}): PendingCommand {
    const [name = '', ...argv] = command.split(' ')
    return new PendingCommand(this, name, { ...parseArguments(application.find(name)!, argv), ...parameters })
  }

  /** Run a test body; with `throws`, it must fail with that message. */
  async run(body: () => Promise<void>, throws?: string): Promise<void> {
    try {
      if (throws === undefined) {
        await body()
        this.mocks.forEach(made => made.verifyMock())
        return
      }
      let message: string | null = null
      try {
        await body()
      }
      catch (error) {
        message = error instanceof Error ? error.message : String(error)
      }
      expect(message).toContain(throws)
    }
    finally {
      rmSync(this.home, { recursive: true, force: true })
    }
  }
}
