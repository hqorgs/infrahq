import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface DiscoveredCloudProfile {
  provider: 'aws' | 'gcp' | 'hetzner'
  label: string
  source: string
  region?: string
}

/**
 * Read-only local cloud credential discovery for InfraHQ.app on macOS.
 * Inspects ~/.aws/credentials, ~/.config/gcloud/, ~/.config/hcloud/cli.toml,
 * and current environment variables without ever transmitting raw secrets.
 */
export function discoverLocalCloudProfiles(): DiscoveredCloudProfile[] {
  const home = homedir()
  const found: DiscoveredCloudProfile[] = []

  // AWS named profiles
  const awsCreds = join(home, '.aws', 'credentials')
  if (existsSync(awsCreds)) {
    try {
      const content = readFileSync(awsCreds, 'utf8')
      for (const match of content.matchAll(/^\[([^\]]+)\]/gm)) {
        const name = match[1]?.trim()
        if (name) {
          found.push({ provider: 'aws', label: name, source: '~/.aws/credentials' })
        }
      }
    }
    catch {
      // Ignore unreadable file
    }
  }

  // Google Cloud ADC + active gcloud project
  const gcpAdc = join(home, '.config', 'gcloud', 'application_default_credentials.json')
  if (existsSync(gcpAdc)) {
    try {
      const parsed = JSON.parse(readFileSync(gcpAdc, 'utf8'))
      found.push({
        provider: 'gcp',
        label: parsed.quota_project_id || 'gcloud-adc',
        source: '~/.config/gcloud/application_default_credentials.json',
      })
    }
    catch {
      // Ignore invalid JSON
    }
  }
  const gcloudCfg = join(home, '.config', 'gcloud', 'configurations', 'config_default')
  if (existsSync(gcloudCfg)) {
    try {
      const text = readFileSync(gcloudCfg, 'utf8')
      const projectMatch = text.match(/^project\s*=\s*(.+)$/m)
      if (projectMatch?.[1]) {
        const proj = projectMatch[1].trim()
        if (!found.some(f => f.provider === 'gcp' && f.label === proj)) {
          found.push({ provider: 'gcp', label: proj, source: '~/.config/gcloud/configurations/config_default' })
        }
      }
    }
    catch {
      // Ignore unreadable config
    }
  }

  // Hetzner CLI contexts or env token
  const hcloudCfg = join(home, '.config', 'hcloud', 'cli.toml')
  if (existsSync(hcloudCfg)) {
    try {
      const text = readFileSync(hcloudCfg, 'utf8')
      for (const m of text.matchAll(/name\s*=\s*"([^"]+)"/g)) {
        if (m[1]) {
          found.push({ provider: 'hetzner', label: m[1], source: '~/.config/hcloud/cli.toml' })
        }
      }
    }
    catch {
      // Ignore unreadable toml
    }
  }
  if (process.env.HETZNER_API_TOKEN) {
    found.push({ provider: 'hetzner', label: 'HETZNER_API_TOKEN', source: 'process.env' })
  }

  return found
}
