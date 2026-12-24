import { execFileSync } from 'node:child_process'
import { APP_VERSION } from '../Support/version'
import { buildSafeRemoteConnectCommand, guardDesktopRequest, launchInTerminal, type SupportedTerminal } from './terminal-helpers'
import { detectLocalCapabilities, discoverLocalCloudProfiles, discoverLocalStacksProjects } from './local-discovery'

export interface ParsedDeepLink {
  action: 'ssh' | 'deploy' | 'server' | 'connect' | 'unknown'
  target: string
  params: Record<string, string>
}

/**
 * Parses `infrahq://` custom URL scheme invocations from macOS/iOS deep links:
 *   - `infrahq://ssh/49.13.84.210?user=infrahq&terminal=ghostty`
 *   - `infrahq://deploy/dep-9f82a1`
 *   - `infrahq://connect/ihqconn_abc`
 */
export function parseInfraDeepLink(rawUrl: string): ParsedDeepLink {
  try {
    const parsed = new URL(rawUrl.trim())
    if (parsed.protocol !== 'infrahq:')
      return { action: 'unknown', target: '', params: {} }
    const action = (parsed.hostname || '').toLowerCase()
    const target = parsed.pathname.replace(/^\/+/, '')
    const params = Object.fromEntries(parsed.searchParams.entries())
    if (action === 'ssh' || action === 'deploy' || action === 'server' || action === 'connect') {
      return { action, target, params }
    }
    return { action: 'unknown', target, params }
  }
  catch {
    return { action: 'unknown', target: '', params: {} }
  }
}

/**
 * Local agent entry for pure native Craft AppKit macOS builds
 * (matches bughq/app/Desktop/NativeAgent.ts pattern on port 47907)
 * with CSRF protection, Keychain storage, deep-link parsing, and terminal handoff.
 */
export default async function nativeAgentHandler(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })

  const g = guardDesktopRequest(request)
  if (!g.ok)
    return json({ ok: false, error: g.error }, g.status)

  if (url.pathname === '/api/desktop/status') {
    return json({
      app: 'InfraHQ',
      version: APP_VERSION,
      ok: true,
      host: 'craft-native-appkit',
      profiles: discoverLocalCloudProfiles().length,
      projects: discoverLocalStacksProjects().length,
      supportedTerminals: ['terminal', 'iterm', 'ghostty', 'warp', 'rex'],
    })
  }

  if (url.pathname === '/api/desktop/discovery' || url.pathname === '/__desktop/local-projects') {
    return json({
      profiles: discoverLocalStacksProjects(),
      cloudProfiles: discoverLocalCloudProfiles(),
      capabilities: detectLocalCapabilities(),
      scannedAt: new Date().toISOString(),
      agentAvailable: true,
    })
  }

  if (url.pathname === '/api/desktop/deeplink' && request.method === 'POST') {
    const body = await request.json().catch(() => ({})) as { url?: string }
    return json({ ok: true, parsed: parseInfraDeepLink(String(body.url || '')) })
  }

  if (url.pathname === '/api/desktop/keychain' && request.method === 'POST') {
    const body = await request.json().catch(() => ({})) as { op?: 'get' | 'set' | 'delete', account?: string, secret?: string }
    const account = String(body.account || '').replace(/[^a-z0-9._-]/gi, '')
    if (!account)
      return json({ ok: false, error: 'Valid keychain account key required' }, 400)
    if (process.platform !== 'darwin')
      return json({ ok: false, error: 'macOS Keychain only available on darwin' }, 501)
    try {
      if (body.op === 'set') {
        execFileSync('security', ['add-generic-password', '-U', '-a', account, '-s', 'org.infrahq.desktop', '-w', String(body.secret || '')], { timeout: 4000 })
        return json({ ok: true })
      }
      if (body.op === 'delete') {
        execFileSync('security', ['delete-generic-password', '-a', account, '-s', 'org.infrahq.desktop'], { timeout: 4000 })
        return json({ ok: true })
      }
      const value = execFileSync('security', ['find-generic-password', '-a', account, '-s', 'org.infrahq.desktop', '-w'], { encoding: 'utf8', timeout: 4000 }).trim()
      return json({ ok: true, value })
    }
    catch (err: any) {
      return json({ ok: false, error: err?.message || 'Keychain operation failed' }, 404)
    }
  }

  if (url.pathname === '/api/desktop/open-ssh' && request.method === 'POST') {
    const body = await request.json().catch(() => ({})) as Record<string, any>
    const terminal = (['terminal', 'iterm', 'ghostty', 'warp', 'rex'].includes(String(body.terminal || '')) ? body.terminal : 'terminal') as SupportedTerminal
    const built = buildSafeRemoteConnectCommand({
      provider: body.provider || 'ssh',
      target: String(body.target || ''),
      region: body.region ? String(body.region) : undefined,
      user: body.user ? String(body.user) : undefined,
      awsProfile: body.awsProfile ? String(body.awsProfile) : undefined,
      gcpProject: body.gcpProject ? String(body.gcpProject) : undefined,
      terminal,
    })
    if (!built.ok)
      return json({ ok: false, error: built.error }, 400)
    if (process.platform !== 'darwin')
      return json({ ok: false, error: 'Opening a terminal is only supported on macOS.', command: built.command }, 501)
    try {
      launchInTerminal(terminal, built)
      return json({ ok: true, terminal, launched: built.command })
    }
    catch (error) {
      return json({ ok: false, error: error instanceof Error ? error.message : `Failed to launch ${terminal}` }, 500)
    }
  }

  return json({ error: 'Not found' }, 404)
}
