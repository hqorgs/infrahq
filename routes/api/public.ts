import type { OptimizedFramework } from '../../app/Services/PantryStackOptimizerService'
import { response, route } from '@stacksjs/router'
import { INFRA_PLAN_LIST } from '../../app/Billing/limits'
import { compareLaravelCloudMonthlyBill, compareVercelMonthlyBill, convertCompetitorConfig } from '../../app/Services/ConfigConverterService'
import { provisionPantryFrameworkStack } from '../../app/Services/ForgeServerService'
import { compareDatadogMonthlyBill, compareMultiCloudCost } from '../../app/Services/InfraInventoryService'
import {
  generatePantryAtomicDeployScript,
  generatePantryDepsYaml,
  generatePantrySiteWebConfig,
  getPantryStackProfile,
  listPantryStackProfiles,
  PANTRY_STACK_PROFILES,
} from '../../app/Services/PantryStackOptimizerService'
import { guard, readBody } from '../../app/Support/http'
import { version } from '../../package.json'

// --- Public Health, Plans, Calculators, OpenAPI & LLMs ---

route.get('/health', () => response.json({
  ok: true,
  service: 'infrahq',
  version,
  storage: 'sqlite-wal',
  capabilities: ['byoc-forge', 'git-previews', 'vapor-serverless', 'finops-guardrails', 'soc2-posture', 'hq-suite', 'mcp'],
}))

route.get('/plans', () => response.json({ data: INFRA_PLAN_LIST }))

route.post('/tools/cost-compare', (request: any) => {
  const body = readBody(request)
  return response.json({
    data: compareMultiCloudCost({
      vcpus: Number(body.vcpus ?? 4),
      memoryGb: Number(body.memoryGb ?? 16),
      diskGb: Number(body.diskGb ?? 160),
      egressTb: Number(body.egressTb ?? 2),
    }),
  })
})

route.post('/tools/datadog-compare', (request: any) => {
  const body = readBody(request)
  return response.json({
    data: compareDatadogMonthlyBill({
      hosts: Number(body.hosts ?? 15),
      containers: Number(body.containers ?? 80),
      logGb: Number(body.logGb ?? 100),
    }),
  })
})

route.post('/tools/vercel-compare', (request: any) => {
  const body = readBody(request)
  return response.json({
    data: compareVercelMonthlyBill({
      seats: Number(body.seats ?? 6),
      bandwidthTb: Number(body.bandwidthTb ?? 4),
      functionGbHours: Number(body.functionGbHours ?? 1500),
      previewProtection: Boolean(body.previewProtection),
    }),
  })
})

route.get('/stacks/profiles', (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const profiles = listPantryStackProfiles().map(p => ({
    ...p,
    depsYaml: generatePantryDepsYaml({ framework: p.framework }),
    sampleDeployScript: generatePantryAtomicDeployScript({
      framework: p.framework,
      domain: `${p.framework}.example.com`,
      rootPath: `/srv/sites/${p.framework}.example.com/current`,
      commitSha: 'main',
    }),
    sampleWebConfig: generatePantrySiteWebConfig({
      framework: p.framework,
      domain: `${p.framework}.example.com`,
      rootPath: `/srv/sites/${p.framework}.example.com/current`,
      loopbackPort: p.defaultPort,
    }),
  }))
  return response.json({ ok: true, manager: 'pantry', data: profiles })
})

route.post('/stacks/deps-yaml', (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const fw = String(body.framework || 'laravel')
  const framework: OptimizedFramework = (fw in PANTRY_STACK_PROFILES ? fw : 'laravel') as OptimizedFramework
  const profile = getPantryStackProfile(framework)
  const depsYaml = generatePantryDepsYaml({
    framework,
    domain: body.domain ? String(body.domain) : undefined,
    runtimeVersion: body.runtimeVersion ? String(body.runtimeVersion) : undefined,
    database: body.database as any,
    cache: body.cache as any,
    proxy: body.proxy as any,
    includeSearch: Boolean(body.includeSearch),
    includeMailpit: Boolean(body.includeMailpit),
    enableOctane: Boolean(body.enableOctane),
    enableReverb: Boolean(body.enableReverb),
    enableWooCommerce: Boolean(body.enableWooCommerce),
    enableSidekiq: Boolean(body.enableSidekiq),
  })
  return response.json({ ok: true, framework, profile, depsYaml })
})

route.post('/stacks/provision', (request: any) => {
  const g = guard(request, 'servers.provision')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const fw = String(body.framework || 'laravel')
  const framework: OptimizedFramework = (fw in PANTRY_STACK_PROFILES ? fw : 'laravel') as OptimizedFramework
  if (!body.domain)
    return response.json({ ok: false, error: 'domain is required' }, 422)
  const result = provisionPantryFrameworkStack({
    framework,
    name: String(body.name || `${framework}-prod`),
    domain: String(body.domain),
    provider: (body.provider || 'hetzner') as any,
    region: body.region ? String(body.region) : undefined,
    vcpus: body.vcpus ? Number(body.vcpus) : undefined,
    memoryGb: body.memoryGb ? Number(body.memoryGb) : undefined,
    enableOctane: Boolean(body.enableOctane),
    enableReverb: Boolean(body.enableReverb),
    enableWooCommerce: Boolean(body.enableWooCommerce),
    enableSidekiq: Boolean(body.enableSidekiq),
  }, g.ctx)
  return response.json({ ok: true, data: result })
})

route.post('/tools/laravel-cloud-compare', (request: any) => {
  const body = readBody(request)
  return response.json({
    data: compareLaravelCloudMonthlyBill({
      environments: Number(body.environments ?? 3),
      vcpusPerEnv: Number(body.vcpusPerEnv ?? 2),
      egressTb: Number(body.egressTb ?? 2),
      managedDbGb: Number(body.managedDbGb ?? 100),
    }),
  })
})

route.post('/tools/convert-config', (request: any) => {
  const body = readBody(request)
  const format = String(body.format || 'vercel') as 'vercel' | 'netlify' | 'vapor' | 'fly' | 'render'
  if (!['vercel', 'netlify', 'vapor', 'fly', 'render'].includes(format)) {
    return response.json({ ok: false, error: 'Unsupported format. Use vercel, netlify, vapor, fly, or render.' }, 400)
  }
  return response.json({
    ok: true,
    data: convertCompetitorConfig(format, String(body.content || '')),
  })
})
