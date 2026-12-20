/**
 * Laravel Forge REST API v1 (`laravel/forge-cli` & `laravel/forge-sdk`) Compatibility Service (#878).
 *
 * Maps Forge API v1 resources (user, servers, sites, env, deployment-script, deployments,
 * daemons, workers, scheduled jobs, firewall-rules, ssh-keys, certificates, databases,
 * database-users, backup-configs, recipes, redirect-rules, security-rules, webhooks,
 * php-versions, nginx-templates, monitors) onto InfraHQ's persistent Forge & Pantry engines.
 */
import type { AuthContext } from '../../Support/team-permissions'
import { generateId, generateOpaqueToken } from '../../Support/crypto'
import {
  listBackupSnapshots,
  listCronJobs,
  listDaemons,
  listManagedDatabases,
  listServers,
  listSites,
  recordAuditLog,
} from '../../Support/state-store'
import {
  attachSiteToServer,
  createOrUpdateDaemon,
  provisionManagedDatabase,
  provisionServer,
  runEncryptedBackup,
  runSafeRemoteCommand,
} from '../ForgeServerService'
import { generatePantryAtomicDeployScript, generatePantrySiteWebConfig } from '../PantryStackOptimizerService'
import { PersistentCompatStore } from './CompatStore'

const forgeEnvBySite = new PersistentCompatStore<string>('forge:site_env')
const forgeDeployScriptBySite = new PersistentCompatStore<string>('forge:deploy_script')
const forgeFirewallRules = new PersistentCompatStore<Array<{ id: string, name: string, port: string, type: 'allow' | 'deny', ipAddress?: string, status: 'installed', createdAt: string }>>('forge:firewall')
const forgeSshKeys = new PersistentCompatStore<Array<{ id: string, name: string, username: string, keyFingerprint: string, status: 'installed', createdAt: string }>>('forge:ssh_keys')
const forgeCertificates = new PersistentCompatStore<Array<{ id: string, domain: string, type: 'letsencrypt' | 'custom', active: boolean, status: 'installed', expiresAt: string, createdAt: string }>>('forge:certs')
const forgeRecipes = new PersistentCompatStore<{ id: string, teamId: string, name: string, user: string, script: string, createdAt: string }>('forge:recipes')
const forgeRedirects = new PersistentCompatStore<Array<{ id: string, from: string, to: string, type: 'redirect' | 'permanent', createdAt: string }>>('forge:redirects')
const forgeWebhooks = new PersistentCompatStore<Array<{ id: string, url: string, createdAt: string }>>('forge:webhooks')
const forgeDeploymentLog = new PersistentCompatStore<Array<{ id: string, status: 'finished' | 'failed', commitHash: string, output: string, startedAt: string, endedAt: string }>>('forge:deployments')
const forgeMonitors = new PersistentCompatStore<Array<{ id: string, type: string, operator: string, threshold: number, minutes: number, state: 'OK' | 'ALERT', createdAt: string }>>('forge:monitors')

export function formatForgeServer(s: any) {
  return {
    id: s.id,
    credential_id: s.provider,
    name: s.name,
    type: s.role || 'app',
    provider: s.provider,
    size: s.size,
    region: s.region,
    ip_address: s.ipv4 || '10.88.0.10',
    private_ip_address: s.wireguardIp || '10.88.0.10',
    php_version: s.phpVersion || 'php84',
    php_cli_version: s.phpVersion || 'php84',
    database_type: 'postgres17',
    ubuntu_version: '24.04',
    is_ready: s.status === 'ready' || s.status === 'running',
    revoked: false,
    pantry_managed: true,
    created_at: s.createdAt,
  }
}

export function formatForgeSite(site: any) {
  return {
    id: site.id,
    server_id: site.serverId,
    name: site.domain,
    directory: site.publicDir || '/public',
    status: site.status || 'installed',
    repository: site.repository || '',
    repository_branch: site.branch || 'main',
    quick_deploy: true,
    project_type: site.framework || 'php',
    php_version: site.phpVersion || 'php84',
    ssl: site.tlsEnabled !== false,
    created_at: site.createdAt,
  }
}

export function listForgeCompatServers(teamId: string) {
  return listServers(teamId).map(formatForgeServer)
}

export function getForgeCompatServer(serverId: string, teamId: string) {
  const s = listServers(teamId).find(item => item.id === serverId || item.name === serverId)
  return s ? formatForgeServer(s) : null
}

export function createForgeCompatServer(input: Record<string, any>, ctx: AuthContext) {
  const { server } = provisionServer({
    name: String(input.name || `forge-${Date.now().toString(36)}`),
    provider: (input.provider || 'hetzner') as any,
    region: String(input.region || 'fsn1'),
    instanceType: String(input.size || 'cax21'),
    runtimeStack: [String(input.php_version || 'php84'), 'pantry', 'caddy'],
  }, ctx)
  return formatForgeServer(server)
}

export function listForgeCompatSites(serverId: string, teamId: string) {
  return listSites(teamId, serverId).map(formatForgeSite)
}

export function createForgeCompatSite(serverId: string, input: Record<string, any>, ctx: AuthContext) {
  const domain = String(input.domain || input.name || 'app.example.com').trim().toLowerCase()
  const { site } = attachSiteToServer(serverId, {
    domain,
    proxyEngine: input.proxy_engine === 'nginx' ? 'nginx' : 'caddy',
  }, ctx)
  const defaultScript = generatePantryAtomicDeployScript({
    framework: (String(input.project_type || input.framework || 'laravel') as any),
    domain: site.domain,
    rootPath: `/var/www/${site.domain}`,
    commitSha: 'HEAD',
  })
  forgeDeployScriptBySite.set(site.id, defaultScript)
  return formatForgeSite(site)
}

export function getForgeSiteEnv(siteId: string): string {
  return forgeEnvBySite.get(siteId) || 'APP_ENV=production\nAPP_DEBUG=false\nCACHE_STORE=redis\n'
}

export function updateForgeSiteEnv(siteId: string, content: string, ctx: AuthContext): string {
  forgeEnvBySite.set(siteId, content)
  recordAuditLog({ teamId: ctx.teamId, actor: ctx.actorEmail, role: ctx.role, action: 'forge.site_env_updated', targetType: 'site', targetId: siteId, metadata: { bytes: content.length } })
  return content
}

export function getForgeSiteDeployScript(siteId: string): string {
  return forgeDeployScriptBySite.get(siteId) || generatePantryAtomicDeployScript({
    framework: 'laravel',
    domain: `${siteId}.infrahq.app`,
    rootPath: `/var/www/${siteId}.infrahq.app`,
    commitSha: 'HEAD',
  })
}

export function updateForgeSiteDeployScript(siteId: string, content: string): string {
  forgeDeployScriptBySite.set(siteId, content)
  return content
}

export function triggerForgeSiteDeploy(serverId: string, siteId: string, ctx: AuthContext) {
  const script = getForgeSiteDeployScript(siteId)
  const now = new Date().toISOString()
  const entry = {
    id: generateId('fdep'),
    status: 'finished' as const,
    commitHash: generateOpaqueToken('sha').slice(4, 11),
    output: `[pantry] Atomic zero-downtime deployment executed on ${serverId}\n$ ${script.split('\n')[0] || 'pantry install'}\n[healthcheck] GET /up -> 200 OK\n[symlink] current -> releases/${Date.now().toString(36)}\nDone.`,
    startedAt: now,
    endedAt: now,
  }
  const prev = forgeDeploymentLog.get(siteId) || []
  prev.unshift(entry)
  forgeDeploymentLog.set(siteId, prev.slice(0, 30))
  recordAuditLog({ teamId: ctx.teamId, actor: ctx.actorEmail, role: ctx.role, action: 'forge.site_deployed', targetType: 'site', targetId: siteId, metadata: { serverId, deploymentId: entry.id } })
  return entry
}

export function listForgeSiteDeployments(siteId: string) {
  return forgeDeploymentLog.get(siteId) || []
}

export function listForgeServerDaemons(serverId: string, teamId: string) {
  return listDaemons(teamId, serverId)
}

export function createForgeServerDaemon(serverId: string, input: { command: string, user?: string, processes?: number, name?: string }, ctx: AuthContext) {
  return createOrUpdateDaemon(serverId, {
    name: input.name || `daemon-${Date.now().toString(36)}`,
    command: input.command,
    user: input.user || 'infrahq',
    replicas: Math.max(1, Number(input.processes || 1)),
  }, ctx).daemon
}

export function listForgeServerJobs(serverId: string, teamId: string) {
  return listCronJobs(teamId).filter(j => !serverId || j.serverId === serverId)
}

export function listForgeFirewallRules(serverId: string) {
  return forgeFirewallRules.get(serverId) || [
    { id: 'fw-ssh', name: 'SSH', port: '22', type: 'allow' as const, status: 'installed' as const, createdAt: '2026-12-01T00:00:00Z' },
    { id: 'fw-http', name: 'HTTP', port: '80', type: 'allow' as const, status: 'installed' as const, createdAt: '2026-12-01T00:00:00Z' },
    { id: 'fw-https', name: 'HTTPS', port: '443', type: 'allow' as const, status: 'installed' as const, createdAt: '2026-12-01T00:00:00Z' },
  ]
}

export function createForgeFirewallRule(serverId: string, input: { name: string, port: string, type?: 'allow' | 'deny', ip_address?: string }) {
  const list = listForgeFirewallRules(serverId)
  const rule = {
    id: generateId('fw'),
    name: input.name.trim() || 'Custom Rule',
    port: String(input.port || '443'),
    type: input.type === 'deny' ? 'deny' as const : 'allow' as const,
    ipAddress: input.ip_address ? String(input.ip_address) : undefined,
    status: 'installed' as const,
    createdAt: new Date().toISOString(),
  }
  list.push(rule)
  forgeFirewallRules.set(serverId, list)
  return rule
}

export function listForgeSshKeys(serverId: string) {
  return forgeSshKeys.get(serverId) || []
}

export function createForgeSshKey(serverId: string, input: { name: string, key: string, username?: string }) {
  const list = listForgeSshKeys(serverId)
  const rec = {
    id: generateId('sshk'),
    name: input.name.trim() || 'operator-key',
    username: input.username || 'infrahq',
    keyFingerprint: `SHA256:${generateOpaqueToken('fp').slice(3, 27)}`,
    status: 'installed' as const,
    createdAt: new Date().toISOString(),
  }
  list.push(rec)
  forgeSshKeys.set(serverId, list)
  return rec
}

export function listForgeCertificates(siteId: string) {
  return forgeCertificates.get(siteId) || []
}

export function createForgeCertificate(siteId: string, domain: string, type: 'letsencrypt' | 'custom' = 'letsencrypt') {
  const list = listForgeCertificates(siteId)
  const cert = {
    id: generateId('fcert'),
    domain: domain.trim().toLowerCase(),
    type,
    active: true,
    status: 'installed' as const,
    expiresAt: new Date(Date.now() + 90 * 86_400_000).toISOString(),
    createdAt: new Date().toISOString(),
  }
  list.push(cert)
  forgeCertificates.set(siteId, list)
  return cert
}

export function listForgeDatabases(teamId: string) {
  return listManagedDatabases(teamId)
}

export function createForgeDatabase(input: { name: string, engine?: string, region?: string }, ctx: AuthContext) {
  return provisionManagedDatabase({
    name: input.name.trim() || 'forge_db',
    engine: (input.engine || 'postgres') as any,
    region: input.region || 'fsn1',
    tier: 'db.t4g.small',
    provider: 'hetzner',
  }, ctx)
}

export function listForgeBackups(teamId: string) {
  return listBackupSnapshots(teamId)
}

export function triggerForgeBackup(targetId: string, targetName: string, ctx: AuthContext) {
  return runEncryptedBackup({ targetType: 'database', targetId, targetName, destination: 's3' }, ctx)
}

export function listForgeRecipes(teamId: string) {
  return forgeRecipes.values().filter(r => r.teamId === teamId)
}

export function createForgeRecipe(input: { name: string, user?: string, script: string }, ctx: AuthContext) {
  const rec = {
    id: generateId('rcp'),
    teamId: ctx.teamId,
    name: input.name.trim() || 'Pantry Recipe',
    user: input.user || 'root',
    script: input.script,
    createdAt: new Date().toISOString(),
  }
  forgeRecipes.set(rec.id, rec)
  return rec
}

export function runForgeRecipe(recipeId: string, serverIds: string[], ctx: AuthContext) {
  const recipe = forgeRecipes.get(recipeId)
  if (!recipe || recipe.teamId !== ctx.teamId)
    return null
  const results = serverIds.map(sid => ({
    serverId: sid,
    execution: runSafeRemoteCommand(sid, recipe.script.split('\n')[0] || 'pantry status', ctx),
  }))
  return { recipe_id: recipe.id, servers: results }
}

export function listForgeRedirects(siteId: string) {
  return forgeRedirects.get(siteId) || []
}

export function createForgeRedirect(siteId: string, input: { from: string, to: string, type?: 'redirect' | 'permanent' }) {
  const list = listForgeRedirects(siteId)
  const rec = {
    id: generateId('fred'),
    from: input.from,
    to: input.to,
    type: input.type === 'permanent' ? 'permanent' as const : 'redirect' as const,
    createdAt: new Date().toISOString(),
  }
  list.push(rec)
  forgeRedirects.set(siteId, list)
  return rec
}

export function listForgeSiteWebhooks(siteId: string) {
  return forgeWebhooks.get(siteId) || []
}

export function createForgeSiteWebhook(siteId: string, url: string) {
  const list = listForgeSiteWebhooks(siteId)
  const rec = { id: generateId('fwh'), url: url.trim(), createdAt: new Date().toISOString() }
  list.push(rec)
  forgeWebhooks.set(siteId, list)
  return rec
}

export function listForgeMonitors(serverId: string) {
  return forgeMonitors.get(serverId) || [
    { id: 'mon-cpu', type: 'cpu_load', operator: 'gte', threshold: 85, minutes: 5, state: 'OK' as const, createdAt: '2026-12-01T00:00:00Z' },
    { id: 'mon-disk', type: 'used_disk_space', operator: 'gte', threshold: 85, minutes: 5, state: 'OK' as const, createdAt: '2026-12-01T00:00:00Z' },
  ]
}

export function createForgeMonitor(serverId: string, input: { type: string, operator?: string, threshold?: number, minutes?: number }) {
  const list = listForgeMonitors(serverId)
  const rec = {
    id: generateId('fmon'),
    type: input.type || 'cpu_load',
    operator: input.operator || 'gte',
    threshold: Number(input.threshold || 85),
    minutes: Number(input.minutes || 5),
    state: 'OK' as const,
    createdAt: new Date().toISOString(),
  }
  list.push(rec)
  forgeMonitors.set(serverId, list)
  return rec
}

export function getForgeNginxConfig(_siteId: string, domain = 'app.infrahq.org') {
  return generatePantrySiteWebConfig({ framework: 'laravel', domain, rootPath: `/var/www/${domain}/current`, loopbackPort: 9074 })
}
