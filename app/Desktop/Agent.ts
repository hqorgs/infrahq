import { execFileSync } from 'node:child_process'
import process from 'node:process'
import { response, route } from '@stacksjs/router'
import { APP_VERSION } from '../Support/version'
import { detectLocalCapabilities, discoverLocalCloudProfiles, discoverLocalStacksProjects } from './local-discovery'
import { buildSafeRemoteConnectCommand, guardDesktopRequest, launchInTerminal, type StructuredConnectRequest, type SupportedTerminal } from './terminal-helpers'

export * from './terminal-helpers'

/**
 * Embedded local routes served inside InfraHQ.app on 127.0.0.1.
 */
route.get('/api/desktop/status', (request: any) => {
  const g = guardDesktopRequest(request)
  if (!g.ok)
    return response.json({ ok: false, error: g.error }, g.status)
  return response.json({
    app: 'InfraHQ',
    version: APP_VERSION,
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

  if (process.platform !== 'darwin')
    return response.json({ ok: false, error: 'Opening a terminal is only supported on macOS.', command: built.command }, 501)
  try {
    launchInTerminal(terminal, built)
    return response.json({ ok: true, terminal, launched: built.command })
  }
  catch (err: any) {
    return response.json({ ok: false, error: err?.message || `Failed to launch ${terminal}` }, 500)
  }
})
