import { existsSync, readdirSync, readFileSync, statSync, watch } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { publishRealtimeEvent } from '../Support/realtime-bus'

export interface DiscoveredCloudProfile {
  provider: 'aws' | 'gcp' | 'hetzner' | 'cloudflare'
  label: string
  source: string
  region?: string
}

export interface DiscoveredLocalProject {
  id: string
  name: string
  slug: string
  localPath: string
  source: 'stacks' | 'env' | 'registry'
  hasCloudConfig: boolean
  url: string
}

export interface LocalDesktopCapabilities {
  clis: string[]
  terminals: string[]
  editors: string[]
  stacksRegistryExists: boolean
}

/**
 * Read-only local cloud credential discovery for InfraHQ.app on macOS.
 * Inspects ~/.aws/credentials, ~/.config/gcloud/, ~/.config/hcloud/cli.toml,
 * and current environment variables without ever transmitting raw secrets.
 */
export function discoverLocalCloudProfiles(): DiscoveredCloudProfile[] {
  const home = homedir()
  const found: DiscoveredCloudProfile[] = []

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
    catch {}
  }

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
    catch {}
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
    catch {}
  }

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
    catch {}
  }

  if (process.env.HETZNER_API_TOKEN || process.env.HCLOUD_TOKEN) {
    found.push({ provider: 'hetzner', label: process.env.HETZNER_API_TOKEN ? 'HETZNER_API_TOKEN' : 'HCLOUD_TOKEN', source: 'process.env' })
  }
  else {
    for (const candidate of [join(home, 'Code', 'Libraries', 'ts-cloud', '.env'), join(home, 'Code', 'Apps', 'smakelo', '.env')]) {
      if (!existsSync(candidate))
        continue
      try {
        const text = readFileSync(candidate, 'utf8')
        const m = text.match(/^(?:HETZNER_API_TOKEN|HCLOUD_TOKEN)\s*=\s*["']?([^\s"']+)["']?/m)
        if (m?.[1] && m[1].length >= 32) {
          found.push({ provider: 'hetzner', label: 'hetzner-local', source: candidate.replace(home, '~') })
          break
        }
      }
      catch {}
    }
  }
  if (process.env.CLOUDFLARE_API_TOKEN) {
    found.push({ provider: 'cloudflare', label: 'CLOUDFLARE_API_TOKEN', source: 'process.env' })
  }

  return found
}

/**
 * Discovers local Stacks apps containing `config/cloud.ts` under standard developer
 * scan roots (`~/Code/Apps`, `~/Code`) plus the shared `~/.config/stacks/hq-desktop.json`.
 */
export function discoverLocalStacksProjects(scanRoots?: string[]): DiscoveredLocalProject[] {
  const home = homedir()
  const roots = scanRoots?.length ? scanRoots : [join(home, 'Code', 'Apps')]
  const projects: DiscoveredLocalProject[] = []
  const seen = new Set<string>()

  for (const root of roots) {
    if (!existsSync(root))
      continue
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory())
          continue
        const dir = join(root, entry.name)
        const cloudCfg = join(dir, 'config', 'cloud.ts')
        if (!existsSync(cloudCfg))
          continue
        const slug = entry.name.toLowerCase().replace(/[^a-z0-9-]+/g, '-')
        if (seen.has(slug))
          continue
        seen.add(slug)
        projects.push({
          id: `local-${slug}`,
          name: entry.name,
          slug,
          localPath: dir,
          source: 'stacks',
          hasCloudConfig: true,
          url: `https://${slug}.org`,
        })
      }
    }
    catch {}
  }

  return projects.slice(0, 40)
}

export function detectLocalCapabilities(): LocalDesktopCapabilities {
  const home = homedir()
  const registryPath = join(home, '.config', 'stacks', 'hq-desktop.json')
  const checkBin = (bin: string) => Boolean(Bun.which(bin))
  const clis = ['bun', 'aws', 'gcloud', 'hcloud', 'docker', 'ssh', 'agy', 'rex'].filter(checkBin)
  const terminals = ['Terminal']
  if (existsSync('/Applications/iTerm.app'))
    terminals.push('iTerm')
  if (existsSync('/Applications/Ghostty.app'))
    terminals.push('Ghostty')
  if (existsSync('/Applications/Warp.app'))
    terminals.push('Warp')
  if (checkBin('rex'))
    terminals.push('Rex')

  const editors: string[] = []
  if (existsSync('/Applications/Zed.app') || checkBin('zed'))
    editors.push('Zed')
  if (existsSync('/Applications/Cursor.app') || checkBin('cursor'))
    editors.push('Cursor')
  if (existsSync('/Applications/Visual Studio Code.app') || checkBin('code'))
    editors.push('VS Code')

  return {
    clis,
    terminals,
    editors,
    stacksRegistryExists: existsSync(registryPath),
  }
}

/**
 * Inspects local AWS SSO, gcloud ADC, and Hetzner CLI credentials for staleness/expiry
 * and returns exact 1-click terminal re-authentication commands (#1021).
 */
export function inspectLocalCredentialHealth(homeDir = homedir()): Array<{
  provider: 'aws' | 'gcp' | 'hetzner'
  status: 'healthy' | 'stale' | 'missing'
  detail: string
  reauthCommand: string
}> {
  const results: Array<{ provider: 'aws' | 'gcp' | 'hetzner', status: 'healthy' | 'stale' | 'missing', detail: string, reauthCommand: string }> = []
  const now = Date.now()

  const awsCreds = join(homeDir, '.aws', 'credentials')
  const awsSsoDir = join(homeDir, '.aws', 'sso', 'cache')
  if (existsSync(awsCreds)) {
    const ageDays = Math.floor((now - statSync(awsCreds).mtimeMs) / 86_400_000)
    results.push({
      provider: 'aws',
      status: ageDays > 90 ? 'stale' : 'healthy',
      detail: ageDays > 90 ? `~/.aws/credentials last updated ${ageDays}d ago` : 'AWS credentials file detected',
      reauthCommand: existsSync(awsSsoDir) ? 'aws sso login' : 'aws configure',
    })
  }
  else {
    results.push({ provider: 'aws', status: 'missing', detail: 'No ~/.aws/credentials found', reauthCommand: 'aws sso login' })
  }

  const gcpAdc = join(homeDir, '.config', 'gcloud', 'application_default_credentials.json')
  if (existsSync(gcpAdc)) {
    const ageDays = Math.floor((now - statSync(gcpAdc).mtimeMs) / 86_400_000)
    results.push({
      provider: 'gcp',
      status: ageDays > 30 ? 'stale' : 'healthy',
      detail: ageDays > 30 ? `gcloud ADC last refreshed ${ageDays}d ago` : 'gcloud ADC credentials active',
      reauthCommand: 'gcloud auth login && gcloud auth application-default login',
    })
  }
  else {
    results.push({ provider: 'gcp', status: 'missing', detail: 'No gcloud ADC found', reauthCommand: 'gcloud auth application-default login' })
  }

  const hcloudCfg = join(homeDir, '.config', 'hcloud', 'cli.toml')
  if (existsSync(hcloudCfg)) {
    results.push({ provider: 'hetzner', status: 'healthy', detail: 'Hetzner hcloud CLI config detected', reauthCommand: 'hcloud context use default' })
  }
  else {
    results.push({ provider: 'hetzner', status: 'missing', detail: 'No ~/.config/hcloud/cli.toml found', reauthCommand: 'hcloud context create infrahq' })
  }

  return results
}

/**
 * Debounced (500ms) local cloud profile watcher publishing `fleet.updated` over SSE (#1030).
 */
export function watchLocalCloudProfiles(teamId = 'team-default', homeDir = homedir()): () => void {
  const dirs = [join(homeDir, '.aws'), join(homeDir, '.config', 'gcloud'), join(homeDir, '.config', 'hcloud')]
  const watchers: Array<{ close: () => void }> = []
  let debounceTimer: ReturnType<typeof setTimeout> | undefined

  const trigger = (source: string) => {
    if (debounceTimer)
      clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      publishRealtimeEvent(`private-team.${teamId}.fleet`, 'fleet.updated', {
        reason: 'local-profile-changed',
        source,
        ts: new Date().toISOString(),
      })
    }, 500)
  }

  for (const dir of dirs) {
    if (!existsSync(dir))
      continue
    try {
      const w = watch(dir, { persistent: false }, () => trigger(dir))
      watchers.push(w)
    }
    catch {}
  }

  return () => {
    if (debounceTimer)
      clearTimeout(debounceTimer)
    for (const w of watchers) {
      try {
        w.close()
      }
      catch {}
    }
  }
}
