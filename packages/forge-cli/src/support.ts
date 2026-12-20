/**
 * The pieces every command leans on: where settings live, the clock, files
 * and PHP version names. Each is an interface with one plain implementation,
 * so a test can hand the commands its own.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** Ends a command with a message and an exit code, like Laravel's abort(). */
export class CliAbort extends Error {
  constructor(public code: number, message: string) {
    super(message)
  }
}

export function abort(code: number, message: string): never {
  throw new CliAbort(code, message)
}

export function abortIf(condition: unknown, code: number, message: string): asserts condition is false | null | undefined | 0 | '' {
  if (condition)
    abort(code, message)
}

/** The CLI's settings: one JSON file, read fresh and written whole. */
export class ConfigRepository {
  constructor(readonly path: string) {}

  all(): Record<string, any> {
    if (!existsSync(this.path))
      return {}
    try {
      return JSON.parse(readFileSync(this.path, 'utf8')) ?? {}
    }
    catch {
      return {}
    }
  }

  get<T = any>(key: string, fallback: T | null = null): T | null {
    const value = this.all()[key]
    return value === undefined || value === null ? fallback : value
  }

  set(key: string, value: unknown): this {
    return this.write({ ...this.all(), [key]: value })
  }

  forget(key: string): this {
    const config = this.all()
    delete config[key]
    return this.write(config)
  }

  flush(): this {
    rmSync(this.path, { force: true })
    return this
  }

  private write(config: Record<string, any>): this {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
    // The file holds an API token: keep it to its owner.
    writeFileSync(this.path, JSON.stringify(config, null, 4), { mode: 0o600 })
    return this
  }
}

export interface Clock {
  /** Seconds since the epoch. */
  now: () => number
  sleep: (seconds: number) => Promise<void>
}

export const systemClock: Clock = {
  now: () => Math.floor(Date.now() / 1000),
  sleep: seconds => new Promise(resolve => setTimeout(resolve, seconds * 1000)),
}

export interface Files {
  exists: (path: string) => boolean
  get: (path: string) => string
  put: (path: string, content: string) => void
  delete: (path: string) => void
}

export const localFiles: Files = {
  exists: path => existsSync(path),
  get: path => readFileSync(path, 'utf8'),
  // What is written is an environment file: its owner's alone.
  put: (path, content) => writeFileSync(path, content, { mode: 0o600 }),
  delete: path => rmSync(path, { force: true }),
}

/** A PHP version however it was written: "php84", "PHP 8.4", "8.4". */
export class PhpVersion {
  static readonly VERSIONS = ['5.6', '7.0', '7.1', '7.2', '7.3', '7.4', '8.0', '8.1', '8.2', '8.3', '8.4', '8.5']

  constructor(private readonly version: string) {}

  static of(version: string): PhpVersion {
    return new PhpVersion(String(version))
  }

  /** "8.4" */
  release(): string {
    const dotted = /(\d+\.\d+)/.exec(this.version)
    if (dotted)
      return dotted[1]!
    return ((Number.parseInt(this.version.slice(-2), 10) || 0) / 10).toFixed(1)
  }

  /** "php8.4" */
  binary(): string {
    return `php${this.release()}`
  }

  /** "php84" */
  forgeKey(): string {
    return `php${this.release().replace('.', '')}`
  }

  /** "php8.4-fpm" */
  serviceName(): string {
    return `${this.binary()}-fpm`
  }
}
