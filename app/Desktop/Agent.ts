import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { response, route } from '@stacksjs/router'
import { generateOpaqueToken, isValidIpv4Address } from '../Support/crypto'
import { detectLocalCapabilities, discoverLocalCloudProfiles, discoverLocalStacksProjects } from './local-discovery'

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

const ALLOWED_DESKTOP_ORIGINS = [
  'craft://',
  'http://127.0.0.1',
  'http://localhost',
  'https://127.0.0.1',
  'https://localhost',
]

/**
 * Guards embedded desktop localhost routes against cross-site browser CSRF.
 * Requires either:
 *   - matching per-boot X-InfraHQ-Desktop-Token header, AND
 *   - loopback Origin (if Origin header is sent by a browser)
 */
export function guardDesktopRequest(request: any): { ok: true } | { ok: false, status: 403, error: string } {
  const origin = readHeader(request, 'origin')
  if (origin && !ALLOWED_DESKTOP_ORIGINS.some(prefix => origin.startsWith(prefix))) {
    return { ok: false, status: 403, error: `Blocked cross-origin request to desktop agent from ${origin}` }
  }

  const host = readHeader(request, 'host').toLowerCase()
  if (host && !host.startsWith('127.0.0.1') && !host.startsWith('localhost') && !host.startsWith('[::1]')) {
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

  // Hetzner / SSH host: allow strict IPv4 (0-255 octets) or RFC-1123 hostname only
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
  // Default macOS Terminal.app safely executes a 0700 .command script with zero AppleScript escaping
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

/**
 * Embedded local routes served inside InfraHQ.app on 127.0.0.1.
 */
route.get('/api/desktop/status', (request: any) => {
  const g = guardDesktopRequest(request)
  if (!g.ok)
    return response.json({ ok: false, error: g.error }, g.status)
  return response.json({
    app: 'InfraHQ',
    version: '1.1.0',
    ok: true,
    host: 'craft-native-appkit',
    profiles: discoverLocalCloudProfiles().length,
    localProjects: discoverLocalStacksProjects().length,
    supportedTerminals: ['terminal', 'iterm', 'ghostty', 'warp', 'rex'],
  })
})

route.get('/api/desktop/discovery', (request: any) => {
  const g = guardDesktopRequest(request)
  if (!g.ok)
    return response.json({ ok: false, error: g.error }, g.status)
  return response.json({
    data: discoverLocalCloudProfiles(),
    projects: discoverLocalStacksProjects(),
    capabilities: detectLocalCapabilities(),
  })
})

route.get('/__desktop/local-projects', (request: any) => {
  const g = guardDesktopRequest(request)
  if (!g.ok)
    return response.json({ ok: false, error: g.error }, g.status)
  return response.json({
    profiles: discoverLocalStacksProjects(),
    cloudProfiles: discoverLocalCloudProfiles(),
    capabilities: detectLocalCapabilities(),
    scannedAt: new Date().toISOString(),
    agentAvailable: true,
  })
})

route.post('/api/desktop/copy', (request: any) => {
  const g = guardDesktopRequest(request)
  if (!g.ok)
    return response.json({ ok: false, error: g.error }, g.status)
  const body = (typeof request?.all === 'function' ? request.all() : {}) as { text?: string }
  const text = String(body.text || '').trim()
  if (!text)
    return response.json({ ok: false, error: 'Missing text' }, 400)
  if (text.length > 65_536)
    return response.json({ ok: false, error: 'Clipboard payload exceeds 64 KB limit' }, 413)
  try {
    if (process.platform === 'darwin') {
      execFileSync('pbcopy', [], { input: text })
    }
    return response.json({ ok: true })
  }
  catch (err: any) {
    return response.json({ ok: false, error: err?.message || 'Clipboard copy failed' }, 500)
  }
})

route.post('/api/desktop/open-ssh', (request: any) => {
  const g = guardDesktopRequest(request)
  if (!g.ok)
    return response.json({ ok: false, error: g.error }, g.status)
  const body = (typeof request?.all === 'function' ? request.all() : {}) as Partial<StructuredConnectRequest>
  const terminal: SupportedTerminal = (['terminal', 'iterm', 'ghostty', 'warp', 'rex'].includes(String(body.terminal || ''))
    ? body.terminal
    : 'terminal') as SupportedTerminal

  const built = buildSafeRemoteConnectCommand({
    provider: body.provider || 'ssh',
    target: String(body.target || ''),
    region: body.region ? String(body.region) : undefined,
    user: body.user ? String(body.user) : undefined,
    awsProfile: body.awsProfile ? String(body.awsProfile) : undefined,
    gcpProject: body.gcpProject ? String(body.gcpProject) : undefined,
    terminal,
  })
  if (!built.ok) {
    return response.json({ ok: false, error: built.error }, 400)
  }

  let scriptPath: string | undefined
  try {
    if (process.platform === 'darwin') {
      scriptPath = createEphemeralLauncherScript(built)
      const plan = buildTerminalLaunchPlan(terminal, built, scriptPath)
      execFileSync(plan.executable, plan.args, { env: { ...process.env, ...built.env }, timeout: 5000 })
      // Clean up ephemeral script shortly after handoff
      setTimeout(() => {
        try {
          if (scriptPath)
            unlinkSync(scriptPath)
        }
        catch {
          // ignore cleanup failure
        }
      }, 8000)
    }
    return response.json({ ok: true, terminal, launched: built.command })
  }
  catch (err: any) {
    return response.json({ ok: false, error: err?.message || `Failed to launch ${terminal}` }, 500)
  }
})
