/**
 * SSH to the current server, and the keys to do it with. Commands are passed
 * to ssh as arguments, never through a local shell.
 */
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { abort, abortIf } from './support'

interface RemoteServer { ipAddress?: string | null, sshPort?: number | null }

/**
 * A value as the remote shell should read it: as it is when it holds nothing
 * the shell would act on, single-quoted otherwise. Names that are only
 * letters, digits and path characters are left bare, so a command line reads
 * the way Forge writes it.
 */
export function shellWord(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`
}

/** A path that may end in a glob: the directory is quoted, the file name pattern left for the shell. */
export function shellPath(path: string): string {
  const slash = path.lastIndexOf('/')
  const name = path.slice(slash + 1)
  if (slash < 0 || !/^[\w.*-]+$/.test(name))
    return shellWord(path)
  return `${shellWord(path.slice(0, slash + 1))}${name}`
}

// A Unix socket's path has to fit in 104 bytes on macOS; ssh's %C is 40.
const SOCKET_ROOM = 104 - 41

export class RemoteRepository {
  private privateKey: (() => string) | null = null
  private serverResolver: (() => Promise<RemoteServer>) | null = null
  private server: RemoteServer | null = null
  private configured = false
  private probeUser = 'forge'
  private shared = true
  /** What the server prints on every connection (a banner), dropped from output. */
  private noise = ''

  constructor(private readonly socketsPath: string) {}

  /** Use this key; `share: false` opens a connection of its own, so a test of the key proves the key. */
  resolvePrivateKeyUsing(resolver: () => string, options: { share?: boolean } = {}): void {
    this.privateKey = resolver
    this.shared = options.share ?? true
    this.configured = false
  }

  resolveServerUsing(resolver: () => Promise<RemoteServer>): void {
    this.serverResolver = resolver
  }

  /** The user the connection is checked as: the one a key was just added for. */
  connectAs(user: string): void {
    this.probeUser = user
    this.configured = false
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
    const probe = spawnSync('ssh', this.arguments(this.probeUser, 'exit 0', ['-t']), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    if ((probe.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT')
      abort(1, 'ssh is not installed on this machine. Install an OpenSSH client and try again.')
    if (probe.status !== 0) {
      // The quiet attempt says nothing; ask again with ssh's own explanation.
      const reason = spawnSync('ssh', this.arguments(this.probeUser, 'exit 0', ['-T'], 'ERROR'), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).stderr?.trim()
      abort(1, `Unable to connect to remote server. Maybe run [ssh:configure] to configure an SSH Key?${reason ? `\n${reason}` : ''}`)
    }
    this.noise = (probe.stdout ?? '').trim().split('\n').pop() ?? ''
    this.configured = true
  }

  /** Hand the terminal to ssh; with no command, an interactive shell. */
  async passthru(command: string | null = null, user = 'forge'): Promise<number> {
    await this.ensureSshIsConfigured()
    return spawnSync('ssh', this.arguments(user, command), { stdio: 'inherit' }).status ?? 255
  }

  /** Run a command and collect its output. `input` is given to it on standard input, never on a command line. */
  async exec(command: string, input?: string): Promise<[number, string[]]> {
    await this.ensureSshIsConfigured()
    const result = spawnSync('ssh', this.arguments('forge', command, input === undefined ? [] : ['-T']), { encoding: 'utf8', input: input ?? '', stdio: ['pipe', 'pipe', 'pipe'] })
    return [result.status ?? 255, this.clean((result.stdout ?? '').split('\n').filter(Boolean))]
  }

  /** Print the end of the newest of `files`, and keep printing with `-f`. */
  async tail(files: string | string[], onOutput: (chunk: string) => void, options: string[] = []): Promise<[number, string[]]> {
    await this.ensureSshIsConfigured()
    const paths = [files].flat().map(shellPath)
    const candidates: string[] = []
    for (const file of paths) {
      if ((await this.exec(`ls -1td ${file}`))[0] === 0)
        candidates.push(file)
    }
    abortIf(candidates.length === 0, 1, 'The requested logs could not be found or they are empty.')
    const command = ['tail', '-n', '500', ...options, `"$(ls -1td ${paths.join(' ')} 2>/dev/null | head -n1)"`].join(' ')
    // No terminal for ssh: a pseudo-terminal would put this one in raw mode
    // and garble what is printed, and a loop reading its own input would
    // lose that input to ssh.
    const child = spawn('ssh', this.arguments('forge', command, ['-T']), { stdio: ['ignore', 'pipe', 'inherit'] })
    const output: string[] = []
    let partial = ''
    const emit = (lines: string[]): void => {
      const kept = this.clean(lines)
      if (kept.length) {
        output.push(...kept)
        onOutput(kept.join('\n'))
      }
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      // Whole lines only: a line split across two reads is one line.
      const lines = (partial + chunk).split('\n')
      partial = lines.pop() ?? ''
      emit(lines)
    })
    const code = await new Promise<number>(resolve => child.on('close', status => resolve(status ?? 255)))
    if (partial)
      emit([partial])
    // 255 is how ssh reports Control+C on a followed log.
    return [code === 255 ? 0 : code, output]
  }

  private clean(lines: string[]): string[] {
    return this.noise ? lines.filter(line => line !== this.noise) : lines
  }

  private arguments(user: string, command: string | null, extra: string[] = [], logLevel = 'QUIET'): string[] {
    const options: Record<string, string | number> = {
      ConnectTimeout: 5,
      LogLevel: logLevel,
      // A server seen before has to present the key it presented then.
      StrictHostKeyChecking: 'accept-new',
    }
    // Windows' OpenSSH has no connection sharing, and refuses the options for it.
    if (this.shared && process.platform !== 'win32' && this.socketsPath.length <= SOCKET_ROOM) {
      mkdirSync(this.socketsPath, { recursive: true, mode: 0o700 })
      Object.assign(options, { ControlMaster: 'auto', ControlPersist: 100, ControlPath: `${this.socketsPath}/%C` })
    }
    else {
      options.ControlPath = 'none'
    }
    const args = Object.entries(options).flatMap(([name, value]) => ['-o', `${name}=${value}`])
    if (this.privateKey)
      args.push('-o', 'IdentitiesOnly=yes', '-i', this.privateKey())
    args.push('-p', String(this.server?.sshPort ?? 22))
    if (!extra.includes('-T'))
      args.push('-t')
    args.push(`${user}@${this.server?.ipAddress}`, ...extra)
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
