/**
 * SSH to the current server, and the keys to do it with. Commands are passed
 * to ssh as arguments, never through a local shell.
 */
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { abort, abortIf } from './support'

interface RemoteServer { ipAddress?: string | null, sshPort?: number | null }

export class RemoteRepository {
  private privateKey: (() => string) | null = null
  private serverResolver: (() => Promise<RemoteServer>) | null = null
  private server: RemoteServer | null = null
  private configured = false
  /** What the server prints on every connection (a banner), dropped from output. */
  private noise = ''

  constructor(private readonly socketsPath: string) {}

  resolvePrivateKeyUsing(resolver: () => string): void {
    this.privateKey = resolver
    this.configured = false
  }

  resolveServerUsing(resolver: () => Promise<RemoteServer>): void {
    this.serverResolver = resolver
  }

  /** Forget the server, after the current one changed. */
  reset(): void {
    this.server = null
    this.configured = false
  }

  async ensureSshIsConfigured(): Promise<void> {
    if (this.configured)
      return
    abortIf(!this.serverResolver, 1, 'Current server unresolvable.')
    this.server ??= await this.serverResolver!()
    // Forge runs `ssh ... -t exit 0`. The second -t has to be an argument of
    // its own: ssh reads "-t exit 0" in one piece as a row of option letters
    // and stops with a usage error before it ever connects.
    const probe = spawnSync('ssh', this.arguments('forge', 'exit 0', ['-t']), { encoding: 'utf8' })
    abortIf(probe.status !== 0, 1, 'Unable to connect to remote server. Maybe run [ssh:configure] to configure an SSH Key?')
    this.noise = (probe.stdout ?? '').trim().split('\n').pop() ?? ''
    this.configured = true
  }

  /** Hand the terminal to ssh; with no command, an interactive shell. */
  async passthru(command: string | null = null, user = 'forge'): Promise<number> {
    await this.ensureSshIsConfigured()
    return spawnSync('ssh', this.arguments(user, command), { stdio: 'inherit' }).status ?? 255
  }

  async exec(command: string): Promise<[number, string[]]> {
    await this.ensureSshIsConfigured()
    const result = spawnSync('ssh', this.arguments('forge', command), { encoding: 'utf8' })
    return [result.status ?? 255, this.clean((result.stdout ?? '').split('\n').filter(Boolean))]
  }

  /** Print the end of the newest of `files`, and keep printing with `-f`. */
  async tail(files: string | string[], onOutput: (chunk: string) => void, options: string[] = []): Promise<[number, string[]]> {
    await this.ensureSshIsConfigured()
    const candidates: string[] = []
    for (const file of [files].flat()) {
      if ((await this.exec(`ls -1td ${file}`))[0] === 0)
        candidates.push(file)
    }
    abortIf(candidates.length === 0, 1, 'The requested logs could not be found or they are empty.')
    const command = ['tail', '-n', '500', ...options, `$(ls -1td ${[files].flat().join(' ')} 2>/dev/null | head -n1)`].join(' ')
    const child = spawn('ssh', this.arguments('forge', command), { stdio: ['inherit', 'pipe', 'inherit'] })
    const output: string[] = []
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      const kept = this.clean([chunk])
      if (kept.length) {
        output.push(chunk)
        onOutput(chunk)
      }
    })
    const code = await new Promise<number>(resolve => child.on('close', status => resolve(status ?? 255)))
    // 255 is how ssh reports Control+C on a followed log.
    return [code === 255 ? 0 : code, output]
  }

  private clean(lines: string[]): string[] {
    return this.noise ? lines.filter(line => !line.startsWith(this.noise)) : lines
  }

  private arguments(user: string, command: string | null, extra: string[] = []): string[] {
    const options: Record<string, string | number> = {
      ConnectTimeout: 5,
      ControlMaster: 'auto',
      ControlPersist: 100,
      ControlPath: `${this.socketsPath}/%h-%p-%r`,
      LogLevel: 'QUIET',
      StrictHostKeyChecking: 'no',
    }
    const args = Object.entries(options).flatMap(([name, value]) => ['-o', `${name}=${value}`])
    if (this.privateKey)
      args.push('-o', 'IdentitiesOnly=yes', '-i', this.privateKey())
    args.push('-p', String(this.server?.sshPort ?? 22), '-t', `${user}@${this.server?.ipAddress}`, ...extra)
    if (command)
      args.push(command)
    return args
  }
}

export class KeyRepository {
  constructor(private readonly path: string) {}

  keysPath(): string {
    return this.path
  }

  /** Make a key pair named after `name`; returns the public key's file name and text. */
  create(name: string): [string, string] {
    abortIf(this.exists(name), 1, 'The name has already been taken.')
    mkdirSync(this.path, { recursive: true, mode: 0o700 })
    const privateKey = join(this.path, this.keyName(name))
    const made = spawnSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-q', '-C', name, '-f', privateKey], { encoding: 'utf8' })
    if (made.status !== 0)
      abort(1, `Unable to create the SSH key: ${(made.stderr || 'ssh-keygen is not available').trim()}`)
    chmodSync(privateKey, 0o600)
    return [`${this.keyName(name)}.pub`, readFileSync(`${privateKey}.pub`, 'utf8')]
  }

  exists(name: string): boolean {
    return existsSync(join(this.path, this.keyName(name))) || existsSync(join(this.path, `${this.keyName(name)}.pub`))
  }

  /** Paths of the public keys already on this machine. */
  local(): string[] {
    if (!existsSync(this.path))
      return []
    return readdirSync(this.path).filter(file => file.endsWith('.pub')).sort().map(file => join(this.path, file))
  }

  get(key: string): [string, string] {
    abortIf(!existsSync(key), 1, 'The given SSH Key does not exists.')
    return [basename(key), readFileSync(key, 'utf8')]
  }

  private keyName(name: string): string {
    return name.replace(/-/g, '_')
  }
}
