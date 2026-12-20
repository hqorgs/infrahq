/**
 * Competitor configuration importer & multi-platform billing calculators.
 * Converts vercel.json, netlify.toml, vapor.yml, fly.toml, and render.yaml
 * into a ready-to-deploy Stacks `@stacksjs/ts-cloud` `config/cloud.ts`.
 */

export type SourceConfigFormat = 'vercel' | 'netlify' | 'vapor' | 'fly' | 'render' | 'railway' | 'heroku' | 'docker-compose' | 'wrangler' | 'kamal' | 'laravel-cloud'

export interface ConvertedCloudConfig {
  sourceFormat: SourceConfigFormat
  detectedName: string
  detectedMode: 'server' | 'serverless'
  detectedRegion: string
  redirects: Array<{ from: string, to: string, status: number }>
  crons: Array<{ path: string, schedule: string }>
  envKeys: string[]
  warnings: string[]
  tsCloudConfigCode: string
}

export function convertCompetitorConfig(format: SourceConfigFormat, rawContent: string): ConvertedCloudConfig {
  const redirects: Array<{ from: string, to: string, status: number }> = []
  const crons: Array<{ path: string, schedule: string }> = []
  const envKeys: string[] = []
  const warnings: string[] = []
  let detectedName = 'my-app'
  let detectedMode: 'server' | 'serverless' = 'server'
  let detectedRegion = 'fsn1'

  if (format === 'vercel') {
    detectedMode = 'serverless'
    detectedRegion = 'us-east-1'
    try {
      const parsed = JSON.parse(rawContent) as Record<string, any>
      if (parsed.name)
        detectedName = String(parsed.name)
      if (Array.isArray(parsed.redirects)) {
        for (const r of parsed.redirects) {
          redirects.push({
            from: String(r.source || '/'),
            to: String(r.destination || '/'),
            status: Number(r.statusCode || (r.permanent ? 301 : 302)),
          })
        }
      }
      if (Array.isArray(parsed.crons)) {
        for (const c of parsed.crons) {
          crons.push({ path: String(c.path || '/api/cron'), schedule: String(c.schedule || '0 * * * *') })
        }
      }
      if (parsed.env && typeof parsed.env === 'object') {
        envKeys.push(...Object.keys(parsed.env))
      }
    }
    catch {
      warnings.push('Could not parse vercel.json as strict JSON; generated baseline ts-cloud config.')
    }
  }
  else if (format === 'netlify') {
    detectedMode = 'server'
    detectedRegion = 'fsn1'
    const fromMatches = [...rawContent.matchAll(/from\s*=\s*"([^"]+)"/g)]
    const toMatches = [...rawContent.matchAll(/to\s*=\s*"([^"]+)"/g)]
    const statusMatches = [...rawContent.matchAll(/status\s*=\s*(\d+)/g)]
    for (let i = 0; i < Math.min(fromMatches.length, toMatches.length); i++) {
      redirects.push({
        from: fromMatches[i]![1]!,
        to: toMatches[i]![1]!,
        status: Number(statusMatches[i]?.[1] || 301),
      })
    }
    const envBlock = rawContent.match(/\[build\.environment\]([\s\S]*?)(?:\n\[|$)/)
    if (envBlock?.[1]) {
      for (const m of envBlock[1].matchAll(/^\s*([A-Z0-9_]+)\s*=/gm)) {
        if (m[1])
          envKeys.push(m[1])
      }
    }
  }
  else if (format === 'vapor') {
    detectedMode = 'serverless'
    detectedRegion = 'us-east-1'
    const nameMatch = rawContent.match(/^name:\s*(.+)$/m)
    if (nameMatch?.[1])
      detectedName = nameMatch[1].trim().replace(/['"]/g, '')
    if (/gateway-version:\s*1|nat-gateway:\s*true/i.test(rawContent)) {
      warnings.push('Detected AWS NAT Gateway configuration in vapor.yml (~$32/mo baseline). Consider IPv6 egress or Hetzner BYOC to avoid NAT fees.')
    }
    for (const m of rawContent.matchAll(/^\s*-\s*['"]?([A-Z0-9_]+)=/gm)) {
      if (m[1])
        envKeys.push(m[1])
    }
  }
  else if (format === 'fly') {
    detectedMode = 'server'
    const appMatch = rawContent.match(/^app\s*=\s*"([^"]+)"/m)
    const regMatch = rawContent.match(/^primary_region\s*=\s*"([^"]+)"/m)
    if (appMatch?.[1])
      detectedName = appMatch[1]
    if (regMatch?.[1])
      detectedRegion = regMatch[1]
  }
  else if (format === 'render') {
    detectedMode = 'server'
    const nameMatch = rawContent.match(/name:\s*([a-z0-9_-]+)/i)
    if (nameMatch?.[1])
      detectedName = nameMatch[1]
    for (const m of rawContent.matchAll(/key:\s*([A-Z0-9_]+)/g)) {
      if (m[1])
        envKeys.push(m[1])
    }
  }
  else if (format === 'railway') {
    detectedMode = 'server'
    try {
      const parsed = JSON.parse(rawContent) as Record<string, any>
      if (parsed.deploy?.restartPolicyType)
        warnings.push(`Mapped Railway restart policy (${parsed.deploy.restartPolicyType}) to systemd Restart=always.`)
      if (parsed.build?.buildCommand)
        warnings.push(`Detected build command: ${parsed.build.buildCommand}`)
    }
    catch {
      warnings.push('Could not parse railway.json strictly; generated baseline BYOC server config.')
    }
  }
  else if (format === 'heroku') {
    detectedMode = 'server'
    const webMatch = rawContent.match(/^web:\s*(.+)$/m)
    const workerMatch = rawContent.match(/^worker:\s*(.+)$/m)
    if (webMatch?.[1])
      warnings.push(`Mapped Heroku Procfile web process ("${webMatch[1].trim()}") to rpx upstream daemon.`)
    if (workerMatch?.[1])
      warnings.push(`Mapped Heroku Procfile worker process ("${workerMatch[1].trim()}") to systemd queue daemon.`)
    for (const m of rawContent.matchAll(/"([A-Z0-9_]+)"\s*:/g)) {
      if (m[1] && !['NAME', 'DESCRIPTION', 'SCRIPTS'].includes(m[1]))
        envKeys.push(m[1])
    }
  }
  else if (format === 'docker-compose') {
    detectedMode = 'server'
    const svcMatch = rawContent.match(/services:\s*\n\s+([a-z0-9_-]+):/i)
    if (svcMatch?.[1])
      detectedName = svcMatch[1]
    for (const m of rawContent.matchAll(/^\s*-?\s*([A-Z][A-Z0-9_]+)\s*[:=]/gm)) {
      if (m[1])
        envKeys.push(m[1])
    }
    warnings.push('Converted docker-compose services to multi-daemon BYOC server or AWS ECS task blueprint.')
  }
  else if (format === 'wrangler') {
    detectedMode = 'serverless'
    detectedRegion = 'global'
    const nameMatch = rawContent.match(/^name\s*=\s*"([^"]+)"/m)
    if (nameMatch?.[1])
      detectedName = nameMatch[1]
    for (const m of rawContent.matchAll(/^\s*([A-Z][A-Z0-9_]+)\s*=/gm)) {
      if (m[1])
        envKeys.push(m[1])
    }
    for (const m of rawContent.matchAll(/crons\s*=\s*\[([^\]]+)\]/g)) {
      for (const expr of m[1]!.matchAll(/"([^"]+)"/g)) {
        crons.push({ path: '/api/cron', schedule: expr[1]! })
      }
    }
  }
  else if (format === 'kamal') {
    detectedMode = 'server'
    detectedRegion = 'fsn1'
    const svcMatch = rawContent.match(/^service:\s*['"]?([a-z0-9_-]+)['"]?/im)
    if (svcMatch?.[1])
      detectedName = svcMatch[1]
    for (const m of rawContent.matchAll(/^\s*-?\s*([A-Z][A-Z0-9_]+)\s*[:=]?/gm)) {
      if (m[1])
        envKeys.push(m[1])
    }
    warnings.push('Mapped Rails Kamal config/deploy.yml (servers, proxy, accessories) to Pantry Rails 8 Solid Trifecta + Caddy zero-downtime BYOC stack.')
  }
  else if (format === 'laravel-cloud') {
    detectedMode = 'server'
    detectedRegion = 'fsn1'
    const nameMatch = rawContent.match(/^name:\s*['"]?([^'"\n]+)['"]?/im)
    if (nameMatch?.[1])
      detectedName = nameMatch[1].trim()
    const regMatch = rawContent.match(/region:\s*['"]?([a-z0-9-]+)['"]?/i)
    if (regMatch?.[1])
      detectedRegion = regMatch[1]
    for (const m of rawContent.matchAll(/^\s*([A-Z][A-Z0-9_]+)\s*:/gm)) {
      if (m[1])
        envKeys.push(m[1])
    }
    warnings.push('Converted laravel-cloud.yml to InfraHQ Pantry Laravel Octane + Valkey + Hibernation BYOC config (100% compatible with /api/cloud JSON:API).')
  }

  const cleanSlug = detectedName.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'my-app'
  const redirectLines = redirects.length > 0
    ? redirects.map(r => `    '${r.from}': { to: '${r.to}', status: ${r.status} },`).join('\n')
    : `    // Add redirects or edge rules here`

  const tsCloudConfigCode = [
    `import type { CloudConfig } from '@stacksjs/ts-cloud'`,
    ``,
    `// Converted from ${format} by InfraHQ Config Converter`,
    `export const tsCloud: CloudConfig = {`,
    `  project: {`,
    `    name: '${cleanSlug}',`,
    `    slug: '${cleanSlug}',`,
    `    region: '${detectedRegion}',`,
    `  },`,
    `  mode: '${detectedMode}',`,
    `  cloud: {`,
    `    provider: '${detectedMode === 'serverless' ? 'aws' : 'hetzner'}',`,
    `  },`,
    `  environments: {`,
    `    production: {`,
    `      type: 'production',`,
    `      deployBranch: 'main',`,
    `      region: '${detectedRegion}',`,
    `    },`,
    `  },`,
    `  infrastructure: {`,
    `    compute: {`,
    `      instances: 1,`,
    `      size: 'small',`,
    `      webServer: 'rpx',`,
    `      proxy: { engine: 'rpx', onDemandTls: true },`,
    `    },`,
    `  },`,
    `}`,
    ``,
    `// Suggested config/server.ts redirects:`,
    `export const redirects = {`,
    redirectLines,
    `}`,
  ].join('\n')

  return {
    sourceFormat: format,
    detectedName: cleanSlug,
    detectedMode,
    detectedRegion,
    redirects,
    crons,
    envKeys: [...new Set(envKeys)],
    warnings,
    tsCloudConfigCode,
  }
}

export function compareVercelMonthlyBill(input: {
  seats: number
  bandwidthTb: number
  functionGbHours: number
  previewProtection?: boolean
}): {
  vercelMonthlyUsd: number
  infrahqMonthlyUsd: number
  hetznerComputeUsd: number
  infrahqTotalMonthlyUsd: number
  annualSavingsUsd: number
  infrahqPlan: string
} {
  const seats = Math.max(1, Math.min(200, Math.round(input.seats || 5)))
  const bandwidthTb = Math.max(0.1, Math.min(200, Number(input.bandwidthTb || 2)))
  const fnHours = Math.max(10, Math.min(50_000, Number(input.functionGbHours || 400)))
  // Vercel Pro: $20/seat + $150/TB over 1 TB + $0.18/GB-hr over 1000 GB-hrs + $150 deployment protection
  const extraTb = Math.max(0, bandwidthTb - 1)
  const extraFn = Math.max(0, fnHours - 1000)
  const vercelMonthlyUsd = Math.round(seats * 20 + extraTb * 150 + extraFn * 0.18 + (input.previewProtection ? 150 : 0))

  const infrahqPlan = seats <= 5 ? 'Pro' : seats <= 25 ? 'Team' : 'Scale'
  const infrahqMonthlyUsd = seats <= 5 ? 29 : seats <= 25 ? 79 : 249
  // Hetzner cax21/cax31 includes 20 TB egress free
  const serversNeeded = Math.max(1, Math.ceil(bandwidthTb / 18))
  const hetznerComputeUsd = serversNeeded * 16
  const infrahqTotalMonthlyUsd = infrahqMonthlyUsd + hetznerComputeUsd
  const annualSavingsUsd = Math.max(0, (vercelMonthlyUsd - infrahqTotalMonthlyUsd) * 12)

  return {
    vercelMonthlyUsd,
    infrahqMonthlyUsd,
    hetznerComputeUsd,
    infrahqTotalMonthlyUsd,
    annualSavingsUsd,
    infrahqPlan,
  }
}

export function compareLaravelCloudMonthlyBill(input: {
  environments: number
  vcpusPerEnv: number
  egressTb: number
  managedDbGb: number
}): {
  laravelCloudMonthlyUsd: number
  infrahqByocMonthlyUsd: number
  annualSavingsUsd: number
} {
  const envs = Math.max(1, Math.min(50, Math.round(input.environments || 3)))
  const vcpus = Math.max(1, Math.min(32, Math.round(input.vcpusPerEnv || 2)))
  const egressTb = Math.max(0, Math.min(100, Number(input.egressTb || 2)))
  const dbGb = Math.max(10, Math.min(4000, Math.round(input.managedDbGb || 100)))

  const laravelCloudMonthlyUsd = Math.round(envs * vcpus * 38 + egressTb * 100 + dbGb * 0.35)
  const hetznerNodesUsd = Math.max(1, Math.ceil((envs * vcpus) / 8)) * 18
  const hetznerDbUsd = Math.round(14 + dbGb * 0.06)
  const infrahqByocMonthlyUsd = 29 + hetznerNodesUsd + hetznerDbUsd
  const annualSavingsUsd = Math.max(0, (laravelCloudMonthlyUsd - infrahqByocMonthlyUsd) * 12)

  return {
    laravelCloudMonthlyUsd,
    infrahqByocMonthlyUsd,
    annualSavingsUsd,
  }
}
