import { execFileSync } from 'node:child_process'
import { response, route } from '@stacksjs/router'
import { discoverLocalCloudProfiles } from './local-discovery'

/**
 * Embedded local routes served inside InfraHQ.app on 127.0.0.1.
 */
route.get('/api/desktop/status', () => response.json({
  app: 'InfraHQ',
  version: '1.0.0-rc.2',
  ok: true,
  host: 'craft-native-appkit',
  profiles: discoverLocalCloudProfiles().length,
}))

route.get('/api/desktop/discovery', () => response.json({
  data: discoverLocalCloudProfiles(),
}))

route.post('/api/desktop/copy', (request: any) => {
  const body = (typeof request?.all === 'function' ? request.all() : {}) as { text?: string }
  const text = String(body.text || '').trim()
  if (!text) return response.json({ ok: false, error: 'Missing text' }, 400)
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
  const body = (typeof request?.all === 'function' ? request.all() : {}) as { command?: string }
  const command = String(body.command || '').trim()
  // Strict allowlist: only ssh, aws ssm start-session, or gcloud compute ssh
  if (!/^(?:ssh |aws ssm start-session |gcloud compute ssh )[\w@.:/ -]+$/.test(command)) {
    return response.json({ ok: false, error: 'Unsupported remote connect command' }, 400)
  }
  try {
    if (process.platform === 'darwin') {
      const escaped = command.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
      execFileSync('osascript', ['-e', `tell application "Terminal" to do script "${escaped}"`, '-e', 'tell application "Terminal" to activate'])
    }
    return response.json({ ok: true, launched: command })
  }
  catch (err: any) {
    return response.json({ ok: false, error: err?.message || 'Failed to launch Terminal' }, 500)
  }
})
