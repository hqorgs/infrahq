import type { ProviderType } from '../../app/Support/state-store'
import { response, route } from '@stacksjs/router'
import { enforceWorkspaceQuota } from '../../app/Services/BillingService'
import {
  attachSiteToServer,
  configureServerFirewall,
  createCronJobWithHeartbeat,
  createOrUpdateDaemon,
  getForgeInventory,
  provisionManagedDatabase,
  provisionServer,
  recordBackupRequest,
} from '../../app/Services/ForgeServerService'
import { enforceSovereignRegion } from '../../app/Services/MigrationAndSecurityGateService'
import { runServerCommand } from '../../app/Services/ServerCommandService'
import { guard, readBody, readParam } from '../../app/Support/http'
import { getServer, listManagedDatabases } from '../../app/Support/state-store'

// --- Forge BYOC Servers, Sites, Daemons, Crons, Databases & Backups ---

route.get('/forge', (request: any) => {
  const g = guard(request, 'servers.view')
  if (g.denied)
    return g.denied
  return response.json({ data: getForgeInventory(g.ctx.teamId) })
})

route.post('/servers', (request: any) => {
  const g = guard(request, 'servers.provision')
  if (g.denied)
    return g.denied
  const quota = enforceWorkspaceQuota(g.ctx.teamId, 'servers')
  if (!quota.allowed)
    return response.json({ ok: false, error: quota.error, upgradeUrl: quota.upgradeUrl }, 402)
  const body = readBody(request)
  if (!body.name)
    return response.json({ ok: false, error: 'Server name is required' }, 400)
  const targetRegion = String(body.region || 'fsn1')
  const sovCheck = enforceSovereignRegion(g.ctx.teamId, targetRegion)
  if (!sovCheck.allowed)
    return response.json({ ok: false, error: sovCheck.error }, 403)
  const result = provisionServer({
    name: String(body.name),
    provider: (body.provider || 'hetzner') as ProviderType,
    region: String(body.region || 'fsn1'),
    instanceType: body.instanceType ? String(body.instanceType) : undefined,
    vcpus: body.vcpus !== undefined ? Number(body.vcpus) : undefined,
    memoryGb: body.memoryGb !== undefined ? Number(body.memoryGb) : undefined,
    diskGb: body.diskGb !== undefined ? Number(body.diskGb) : undefined,
    ipv4: body.ipv4 ? String(body.ipv4) : undefined,
    proxyEngine: body.proxyEngine || 'rpx',
    autoSleepCron: body.autoSleepCron ? String(body.autoSleepCron) : undefined,
  }, g.ctx)
  return response.json({ ok: true, data: result }, 201)
}).rateLimit(15, 'minute')

route.post('/servers/{id}/sites', (request: any) => {
  const g = guard(request, 'servers.operate')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  if (!body.domain)
    return response.json({ ok: false, error: 'Domain is required' }, 400)
  try {
    const result = attachSiteToServer(id, {
      domain: String(body.domain),
      projectId: body.projectId ? String(body.projectId) : undefined,
      proxyEngine: body.proxyEngine,
      sslMode: body.sslMode,
    }, g.ctx)
    return response.json({ ok: true, data: result }, 201)
  }
  catch (err: any) {
    return response.json({ ok: false, error: err?.message || 'Could not attach site' }, 404)
  }
})

route.post('/servers/{id}/daemons', (request: any) => {
  const g = guard(request, 'servers.operate')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  if (!body.name || !body.command)
    return response.json({ ok: false, error: 'Daemon name and command are required' }, 400)
  try {
    const result = createOrUpdateDaemon(id, {
      name: String(body.name),
      command: String(body.command),
      replicas: body.replicas !== undefined ? Number(body.replicas) : undefined,
      memoryHighMb: body.memoryHighMb !== undefined ? Number(body.memoryHighMb) : undefined,
      memoryMaxMb: body.memoryMaxMb !== undefined ? Number(body.memoryMaxMb) : undefined,
    }, g.ctx)
    return response.json({ ok: true, data: result }, 201)
  }
  catch (err: any) {
    return response.json({ ok: false, error: err?.message || 'Could not create daemon' }, 404)
  }
})

route.post('/servers/{id}/firewall', (request: any) => {
  const g = guard(request, 'waf.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  const ports = Array.isArray(body.ports) ? body.ports.map(Number) : [22, 80, 443]
  const res = configureServerFirewall(id, ports, g.ctx)
  if (!res.ok)
    return response.json(res, 404)
  return response.json(res)
})

route.post('/servers/{id}/command', async (request: any) => {
  const g = guard(request, 'servers.ssh')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  const res = await runServerCommand(id, String(body.command || ''), g.ctx)
  return res.ok ? response.json(res) : response.json(res, { status: res.status as 400 })
})

route.post('/crons', (request: any) => {
  const g = guard(request, 'servers.operate')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.name || !body.schedule || !body.command)
    return response.json({ ok: false, error: 'name, schedule, and command are required' }, 400)
  const res = createCronJobWithHeartbeat({
    serverId: body.serverId ? String(body.serverId) : undefined,
    environmentId: body.environmentId ? String(body.environmentId) : undefined,
    name: String(body.name),
    schedule: String(body.schedule),
    command: String(body.command),
    attachStatusHq: body.attachStatusHq !== false,
  }, g.ctx)
  return response.json({ ok: true, data: res }, 201)
})

route.post('/databases', (request: any) => {
  const g = guard(request, 'databases.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  if (!body.name)
    return response.json({ ok: false, error: 'Database name is required' }, 400)
  const db = provisionManagedDatabase({
    name: String(body.name),
    provider: (body.provider || 'hetzner') as ProviderType,
    engine: body.engine || 'postgres',
    version: body.version ? String(body.version) : undefined,
    region: String(body.region || 'fsn1'),
    tier: body.tier ? String(body.tier) : undefined,
    sizeGb: body.sizeGb !== undefined ? Number(body.sizeGb) : undefined,
    parentDbId: body.parentDbId ? String(body.parentDbId) : undefined,
    branchName: body.branchName ? String(body.branchName) : undefined,
  }, g.ctx)
  return response.json({ ok: true, data: db }, 201)
})

route.post('/backups', (request: any) => {
  const g = guard(request, 'backups.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const targetType = body.targetType === 'server' ? 'server' : 'database'
  const target = targetType === 'server'
    ? getServer(String(body.targetId || ''), g.ctx.teamId)
    : listManagedDatabases(g.ctx.teamId).find(db => db.id === body.targetId)
  if (!target)
    return response.json({ ok: false, error: `Name the ${targetType} to back up.` }, 404)
  const snap = recordBackupRequest({ targetType, targetId: target.id, targetName: target.name, destination: body.destination || 'r2' }, g.ctx)
  return response.json({ ok: true, data: snap }, 201)
})
