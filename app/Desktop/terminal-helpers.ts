import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { generateOpaqueToken, isValidIpv4Address } from '../Support/crypto'

export type SupportedTerminal = 'terminal' | 'iterm' | 'ghostty' | 'warp' | 'rex'

export interface StructuredConnectRequest {
  provider: 'aws' | 'gcp' | 'hetzner' | 'ssh'
  target: string
  region?: string
  user?: string
  awsProfile?: string
  gcpProject?: string
  terminal?: SupportedTerminal
}

const DESKTOP_AGENT_TOKEN = process.env.INFRAHQ_DESKTOP_TOKEN || generateOpaqueToken('ihq_dt')

export function getDesktopAgentToken(): string {
  return DESKTOP_AGENT_TOKEN
}

function readHeader(request: any, name: string): string {
  if (!request)
    return ''
  if (typeof request.header === 'function')
    return String(request.header(name) || '').trim()
  if (request.headers && typeof request.headers.get === 'function')
    return String(request.headers.get(name) || '').trim()
  if (request.headers && typeof request.headers === 'object') {
    const key = Object.keys(request.headers).find(k => k.toLowerCase() === name.toLowerCase())
    return key ? String(request.headers[key] || '').trim() : ''
  }
  return ''
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

function isLoopbackHost(host: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(`http://${host}`).hostname)
  }
  catch {
    return false
  }
}

/** Compares the whole host: `http://localhost.example.com` only starts like ours. */
function isDesktopOrigin(origin: string): boolean {
  if (origin.startsWith('craft://'))
    return true
  try {
    const url = new URL(origin)
    return (url.protocol === 'http:' || url.protocol === 'https:') && LOOPBACK_HOSTS.has(url.hostname)
  }
  catch {
    return false
  }
}

/**
 * Guards embedded desktop localhost routes against cross-site browser CSRF.
 * Requires either:
 *   - matching per-boot X-InfraHQ-Desktop-Token header, AND
 *   - loopback Origin (if Origin header is sent by a browser)
 */
export function guardDesktopRequest(request: any): { ok: true } | { ok: false, status: 403, error: string } {
  const origin = readHeader(request, 'origin')
  if (origin && !isDesktopOrigin(origin)) {
    return { ok: false, status: 403, error: `Blocked cross-origin request to desktop agent from ${origin}` }
  }

  const host = readHeader(request, 'host').toLowerCase()
  if (host && !isLoopbackHost(host)) {
    return { ok: false, status: 403, error: `Desktop agent only accepts loopback host requests (got ${host})` }
  }

  const token = readHeader(request, 'x-infrahq-desktop-token')
  if (token !== DESKTOP_AGENT_TOKEN) {
    return { ok: false, status: 403, error: 'Missing or invalid X-InfraHQ-Desktop-Token header' }
  }

  return { ok: true }
}

/**
 * Constructs a strictly validated SSH/SSM connect command from structured fields.
 * Rejects arbitrary flags (such as `-o ProxyCommand=...`) and invalid IPv4 octets.
 */
export function buildSafeRemoteConnectCommand(input: StructuredConnectRequest): {
  ok: true
  command: string
  argv: string[]
  env: Record<string, string>
} | { ok: false, error: string } {
  const target = String(input.target || '').trim()
  const region = String(input.region || '').trim()
  const user = String(input.user || 'root').trim()
  const env: Record<string, string> = {}

  if (!/^[a-z0-9._-]+$/i.test(user)) {
    return { ok: false, error: 'Invalid SSH username' }
  }

  if (input.awsProfile) {
    const profile = String(input.awsProfile).trim()
    if (!/^[a-z0-9._-]+$/i.test(profile)) {
      return { ok: false, error: 'Invalid AWS profile name' }
    }
    env.AWS_PROFILE = profile
  }

  if (input.provider === 'aws') {
    if (!/^(?:i|mi)-[0-9a-f]{8,24}$/i.test(target)) {
      return { ok: false, error: 'Invalid AWS SSM instance ID' }
    }
    if (!/^[a-z]{2}-[a-z]+-\d$/i.test(region)) {
      return { ok: false, error: 'Invalid AWS region' }
    }
    const argv = ['aws', 'ssm', 'start-session', '--target', target, '--region', region]
    const prefix = env.AWS_PROFILE ? `AWS_PROFILE=${env.AWS_PROFILE} ` : ''
    return { ok: true, command: `${prefix}${argv.join(' ')}`, argv, env }
  }

  if (input.provider === 'gcp') {
    if (!/^[a-z][a-z0-9-]{0,62}$/i.test(target)) {
      return { ok: false, error: 'Invalid GCP instance name' }
    }
    const zone = region && /^[a-z0-9-]+$/i.test(region)
      ? (region.endsWith('-a') || region.endsWith('-b') || region.endsWith('-c') ? region : `${region}-a`)
      : 'us-central1-a'
    const argv = ['gcloud', 'compute', 'ssh', target, `--zone=${zone}`]
    if (input.gcpProject) {
      const proj = String(input.gcpProject).trim()
      if (!/^[a-z][a-z0-9-]{4,29}$/i.test(proj)) {
        return { ok: false, error: 'Invalid GCP project ID' }
      }
      argv.push(`--project=${proj}`)
    }
    return { ok: true, command: argv.join(' '), argv, env }
  }

  const looksNumeric = /^\d+(?:\.\d+)*$/.test(target)
  const validHost = looksNumeric
    ? isValidIpv4Address(target)
    : /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(target)

  if (!validHost) {
    return { ok: false, error: 'Invalid SSH host or IPv4 address' }
  }
  const argv = ['ssh', `${user}@${target}`]
  return { ok: true, command: argv.join(' '), argv, env }
}

/**
 * Builds the platform-specific terminal invocation for macOS terminals
 * (Terminal, iTerm2, Ghostty, Warp, Rex) without AppleScript string injection.
 */
export function buildTerminalLaunchPlan(
  terminal: SupportedTerminal,
  built: { command: string, argv: string[], env: Record<string, string> },
  scriptPath: string,
): { executable: string, args: string[] } {
  if (terminal === 'rex') {
    return { executable: 'rex', args: ['run', '--', ...built.argv] }
  }
  if (terminal === 'ghostty') {
    return { executable: 'open', args: ['-na', 'Ghostty', '--args', '-e', scriptPath] }
  }
  if (terminal === 'warp') {
    return { executable: 'open', args: ['-a', 'Warp', scriptPath] }
  }
  if (terminal === 'iterm') {
    return { executable: 'open', args: ['-a', 'iTerm', scriptPath] }
  }
  return { executable: 'open', args: ['-a', 'Terminal', scriptPath] }
}

function createEphemeralLauncherScript(built: { argv: string[], env: Record<string, string> }): string {
  const dir = mkdtempSync(join(tmpdir(), 'infrahq-ssh-'))
  const file = join(dir, 'connect.command')
  const envExports = Object.entries(built.env)
    .map(([k, v]) => `export ${k}='${v.replace(/'/g, `'\\''`)}'`)
    .join('\n')
  const quotedArgv = built.argv.map(arg => `'${arg.replace(/'/g, `'\\''`)}'`).join(' ')
  const body = [
    '#!/bin/sh',
    'set -e',
    envExports,
    `exec ${quotedArgv}`,
  ].filter(Boolean).join('\n')
  writeFileSync(file, `${body}\n`, { mode: 0o700 })
  chmodSync(file, 0o700)
  return file
}

/** Opens a terminal with the command in it. Throws when the terminal cannot be opened. */
export function launchInTerminal(terminal: SupportedTerminal, built: { command: string, argv: string[], env: Record<string, string> }): void {
  const scriptPath = createEphemeralLauncherScript(built)
  // The terminal reads the script as it starts, so it only has to last that long.
  setTimeout(() => rmSync(dirname(scriptPath), { recursive: true, force: true }), 8000).unref()
  const plan = buildTerminalLaunchPlan(terminal, built, scriptPath)
  execFileSync(plan.executable, plan.args, { env: { ...process.env, ...built.env }, timeout: 5000 })
}
