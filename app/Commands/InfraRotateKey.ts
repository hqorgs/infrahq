import { defineCommand } from '@stacksjs/cli'
import { rotateAllEncryptedEnvelopes } from '../Support/state-store'

export default defineCommand({
  name: 'infra:rotate-key',
  description: 'Re-encrypt every stored secret under a new APP_KEY / key ID',
  options: {
    '--old-key <key>': 'Previous APP_KEY secret material (defaults to first entry in APP_PREVIOUS_KEYS)',
    '--new-key <key>': 'New APP_KEY secret material (defaults to current APP_KEY)',
    '--kid <id>': 'Target HKDF key ID (default: k2)',
    '--force': 'Rotate what can be read even if some values open with neither key',
  },
  async handle(options: Record<string, any>) {
    const oldKey = String(options.oldKey || (process.env.APP_PREVIOUS_KEYS || '').split(',')[0] || '').trim()
    const newKey = String(options.newKey || process.env.APP_KEY || '').trim()
    const kid = String(options.kid || process.env.INFRAHQ_KEY_ID || 'k2').trim()

    if (oldKey.length < 16 || newKey.length < 16) {
      console.error('Error: Both --old-key and --new-key must be at least 16 characters.')
      process.exitCode = 1
      return
    }

    const result = rotateAllEncryptedEnvelopes(oldKey, newKey, kid, Boolean(options.force))
    console.log(JSON.stringify({ kid, ...result }, null, 2))
    if (!result.ok) {
      console.error('Nothing was changed: neither key opens the values listed as unreadable. Check --old-key, or pass --force to leave those as they are.')
      process.exitCode = 1
    }
  },
})
