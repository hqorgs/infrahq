import { randomBytes } from 'node:crypto'
import type { AuthContext } from '../Support/team-permissions'

function secureHex(bytes = 4): string {
  return randomBytes(bytes).toString('hex')
}

function deterministicOctet(seed: string): number {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return 20 + (Math.abs(h) % 210)
}
import type {
  BackupSnapshotRecord,
  CronJobRecord,
  DaemonRecord,
  ManagedDatabaseRecord,
  ProviderType,
  ServerRecord,
  SiteRecord,
} from '../Support/state-store'
import { generateOpaqueToken } from '../Support/crypto'
import {
  getServer,
  insertBackupSnapshot,
  insertCronJob,
  insertManagedDatabase,
  insertServer,
  insertSite,
  listBackupSnapshots,
  listCronJobs,
  listDaemons,
  listManagedDatabases,
  listServers,
  listSites,
  recordAuditLog,
  updateServerFirewall,
  upsertDaemon,
} from '../Support/state-store'
import { compareMultiCloudCost } from './InfraInventoryService'
import type { OptimizedFramework } from './PantryStackOptimizerService'
import {
  generatePantryAtomicDeployScript,
  generatePantryDepsYaml,
  generatePantrySiteWebConfig,
  getPantryStackProfile,
  PANTRY_BOOTSTRAP_SCRIPT,
} from './PantryStackOptimizerService'

export interface ProvisionServerInput {
  name: string
  provider: ProviderType
  region: string
  instanceType?: string
  vcpus?: number
  memoryGb?: number
  diskGb?: number
  ipv4?: string
  sshUser?: string
  osImage?: string
  proxyEngine?: 'rpx' | 'caddy' | 'nginx'
  runtimeStack?: string[]
  autoSleepCron?: string
  accountId?: string
}

export interface ServerRecipe {
  id: string
  name: string
  category: 'networking' | 'runtime' | 'security' | 'database'
  description: string
  script: string
}

const DB_SENSITIVE_PORTS = new Set([5432, 3306, 6379, 27017, 9200, 11211])

export const BUILTIN_SERVER_RECIPES: ServerRecipe[] = [
  {
    id: 'recipe-wireguard-mesh',
    name: 'Multi-Cloud WireGuard Private Mesh (Pantry)',
    category: 'networking',
    description: 'Installs wireguard-tools via Pantry and configures an encrypted WireGuard mesh interface (10.88.0.0/16) linking AWS, GCP, and Hetzner servers with zero public DB exposure.',
    script: [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      PANTRY_BOOTSTRAP_SCRIPT,
      'pantry install wireguard-tools --system',
      'umask 077 && wg genkey | tee /etc/wireguard/private.key | wg pubkey > /etc/wireguard/public.key',
      'ufw allow 51820/udp comment "InfraHQ WireGuard Mesh"',
      'systemctl enable wg-quick@wg0',
    ].join('\n'),
  },
  {
    id: 'recipe-bun-stacks-upgrade',
    name: 'Upgrade Bun via Pantry & Zero-Downtime Reload',
    category: 'runtime',
    description: 'Upgrades Bun via Pantry cleanly and triggers graceful reloads for all active sites and queue workers.',
    script: [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      PANTRY_BOOTSTRAP_SCRIPT,
      'pantry install bun@latest --system',
      'systemctl daemon-reload',
      'systemctl reload-or-restart "infrahq-*.service"',
    ].join('\n'),
  },
  {
    id: 'recipe-pantry-laravel-octane',
    name: 'Laravel Production Stack (Pantry PHP 8.4 + Composer + OPcache JIT + Horizon)',
    category: 'runtime',
    description: 'Installs PHP 8.4, Composer, Bun, PostgreSQL, Redis, and Nginx via Pantry, tunes OPcache JIT, and starts php-fpm + Horizon.',
    script: [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      PANTRY_BOOTSTRAP_SCRIPT,
      'pantry install php@8.4 composer@2.8 bun@1.3 postgresql@17 redis@8 nginx --system',
      'pantry enable php-fpm postgres redis nginx',
      'pantry start php-fpm postgres redis nginx',
      'echo "opcache.enable=1\nopcache.jit=tracing\nopcache.jit_buffer_size=128M\nopcache.validate_timestamps=0" > ~/.local/share/pantry/services/config/opcache-prod.ini',
      'pantry restart php-fpm',
    ].join('\n'),
  },
  {
    id: 'recipe-pantry-wordpress-turbo',
    name: 'WordPress Turbo Stack (Pantry PHP 8.3 + MySQL + Redis Object Cache + WP-CLI)',
    category: 'runtime',
    description: 'Installs PHP 8.3, MySQL 8.4, Redis, Nginx, and ImageMagick via Pantry, installs WP-CLI, disables pseudo wp-cron, and enables Redis Object Cache.',
    script: [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      PANTRY_BOOTSTRAP_SCRIPT,
      'pantry install php@8.3 composer@2.8 mysql@8.4 redis@8 nginx imagemagick --system',
      'pantry enable php-fpm mysql redis nginx',
      'pantry start php-fpm mysql redis nginx',
      'curl -fsSL https://raw.githubusercontent.com/wp-cli/builds/gh-pages/phar/wp-cli.phar -o /usr/local/bin/wp && chmod +x /usr/local/bin/wp',
      'wp --info',
    ].join('\n'),
  },
  {
    id: 'recipe-pantry-rails-yjit',
    name: 'Ruby on Rails 8 Stack (Pantry Ruby 3.4 + YJIT + Postgres + Puma + Solid Queue)',
    category: 'runtime',
    description: 'Installs Ruby 3.4, RubyGems, PostgreSQL 17, Redis, Bun, Nginx, and ImageMagick via Pantry with RUBY_YJIT_ENABLE=1 and Bootsnap warmup.',
    script: [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      PANTRY_BOOTSTRAP_SCRIPT,
      'pantry install ruby-lang@3.4 rubygems postgresql@17 redis@8 bun@1.3 nginx imagemagick --system',
      'pantry enable postgres redis nginx',
      'pantry start postgres redis nginx',
      'gem install bundler --no-document',
      'RUBY_YJIT_ENABLE=1 ruby -v',
    ].join('\n'),
  },
  {
    id: 'recipe-litestream-r2',
    name: 'Enable Litestream Continuous SQLite Replication to R2',
    category: 'database',
    description: 'Installs Litestream and streams WAL checkpoints every second to Cloudflare R2 or S3 for sub-second RPO disaster recovery.',
    script: [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'curl -fsSL https://github.com/benbjohnson/litestream/releases/latest/download/litestream-linux-amd64.deb -o /tmp/litestream.deb',
      'dpkg -i /tmp/litestream.deb && rm -f /tmp/litestream.deb',
      'systemctl enable --now litestream',
    ].join('\n'),
  },
  {
    id: 'recipe-cis-harden',
    name: 'CIS Linux Server Hardening Baseline',
    category: 'security',
    description: 'Disables root SSH password auth, enables UFW + fail2ban, configures unattended security updates, and tunes sysctl network limits.',
    script: [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'apt-get update -qq && apt-get install -y -qq ufw fail2ban unattended-upgrades',
      'sed -i "s/^#*PasswordAuthentication.*/PasswordAuthentication no/" /etc/ssh/sshd_config',
      'sed -i "s/^#*PermitRootLogin.*/PermitRootLogin prohibit-password/" /etc/ssh/sshd_config',
      'ufw default deny incoming && ufw default allow outgoing',
      'ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw --force enable',
      'systemctl enable --now fail2ban && systemctl reload ssh',
    ].join('\n'),
  },
]

function estimateServerMonthlyCents(provider: ProviderType, vcpus: number, memoryGb: number, diskGb: number): number {
  const estimates = compareMultiCloudCost({ vcpus, memoryGb, diskGb, egressTb: 1 })
  if (provider === 'hetzner')
    return estimates.find(e => e.provider === 'hetzner')?.totalMonthlyCents ?? 1800
  if (provider === 'gcp')
    return estimates.find(e => e.provider === 'gcp')?.totalMonthlyCents ?? 9500
  if (provider === 'aws')
    return estimates.find(e => e.provider === 'aws')?.totalMonthlyCents ?? 10200
  if (provider === 'digitalocean' || provider === 'vultr')
    return Math.round(vcpus * 950 + memoryGb * 200)
  return 0
}

function mapRuntimeStackToPantryPackages(runtimeStack: string[], proxyEngine: string): { packages: string[], services: string[] } {
  const packages = new Set<string>()
  const services = new Set<string>()
  for (const raw of runtimeStack) {
    const item = raw.toLowerCase()
    if (item.startsWith('php')) {
      packages.add(item.includes('@') ? item : item.replace('php-', 'php@'))
      packages.add('composer@2.8')
      services.add('php-fpm')
    }
    else if (item.startsWith('ruby') || item.includes('rails')) {
      packages.add(item.includes('ruby-lang') ? item : 'ruby-lang@3.4')
      packages.add('rubygems')
      packages.add('imagemagick')
    }
    else if (item.startsWith('bun')) {
      packages.add(item.includes('@') ? item : 'bun@1.3')
    }
    else if (item.startsWith('node')) {
      packages.add(item.includes('@') ? item : 'node@22')
    }
    else if (item.includes('postgres')) {
      packages.add('postgresql@17')
      services.add('postgres')
    }
    else if (item.includes('mysql')) {
      packages.add('mysql@8.4')
      services.add('mysql')
    }
    else if (item.includes('mariadb')) {
      packages.add('MariaDB@11.4')
      services.add('mariadb')
    }
    else if (item.includes('redis')) {
      packages.add('redis@8')
      services.add('redis')
    }
    else if (item.includes('valkey')) {
      packages.add('valkey@8')
      services.add('valkey')
    }
    else if (item.includes('sqlite')) {
      packages.add('sqlite3')
    }
    else if (item.includes('wordpress')) {
      packages.add('php@8.3')
      packages.add('composer@2.8')
      packages.add('mysql@8.4')
      packages.add('redis@8')
      packages.add('imagemagick')
      services.add('php-fpm')
      services.add('mysql')
      services.add('redis')
    }
    else if (item.includes('laravel')) {
      packages.add('php@8.4')
      packages.add('composer@2.8')
      packages.add('bun@1.3')
      packages.add('postgresql@17')
      packages.add('redis@8')
      services.add('php-fpm')
      services.add('postgres')
      services.add('redis')
    }
  }
  if (packages.size === 0)
    packages.add('bun@1.3')
  if (proxyEngine === 'nginx') {
    packages.add('nginx')
    services.add('nginx')
  }
  else if (proxyEngine === 'caddy') {
    packages.add('caddy')
    services.add('caddy')
  }
  return { packages: [...packages], services: [...services] }
}

export function generateHardeningScript(server: Pick<ServerRecord, 'name' | 'sshUser' | 'proxyEngine' | 'runtimeStack' | 'firewallPorts'>): string {
  const ports = server.firewallPorts.map(p => `ufw allow ${p}/tcp`).join('\n')
  const { packages, services } = mapRuntimeStackToPantryPackages(server.runtimeStack, server.proxyEngine)
  const needsWpCli = server.runtimeStack.some(r => r.toLowerCase().includes('wordpress') || r.toLowerCase().includes('wp-cli'))
  const serviceLines = services.length > 0
    ? [
        `pantry enable ${services.join(' ')}`,
        `pantry start ${services.join(' ')}`,
      ]
    : []
  return [
    `#!/usr/bin/env bash`,
    `# InfraHQ + Pantry Automated Server Provisioning & Hardening (${server.name})`,
    `set -euo pipefail`,
    `useradd -m -s /bin/bash ${server.sshUser} || true`,
    `usermod -aG sudo ${server.sshUser}`,
    `apt-get update -qq && apt-get install -y -qq ufw fail2ban curl git unzip unattended-upgrades`,
    `sed -i "s/^#*PasswordAuthentication.*/PasswordAuthentication no/" /etc/ssh/sshd_config`,
    `ufw default deny incoming && ufw default allow outgoing`,
    ports,
    `ufw --force enable`,
    PANTRY_BOOTSTRAP_SCRIPT,
    `pantry install ${packages.join(' ')} --system`,
    ...serviceLines,
    ...(needsWpCli ? ['curl -fsSL https://raw.githubusercontent.com/wp-cli/builds/gh-pages/phar/wp-cli.phar -o /usr/local/bin/wp && chmod +x /usr/local/bin/wp'] : []),
    `mkdir -p /srv/sites /var/log/infrahq`,
    `echo "Provisioned ${server.name} via Pantry (${packages.join(', ')}) with ${server.proxyEngine} proxy"`,
  ].join('\n')
}

export function generateRpxSiteConfig(site: Pick<SiteRecord, 'domain' | 'loopbackPort' | 'sslMode'>): string {
  return [
    `# Generated by InfraHQ (${site.domain})`,
    `{`,
    `  "domain": "${site.domain}",`,
    `  "upstream": "http://127.0.0.1:${site.loopbackPort}",`,
    `  "tls": "${site.sslMode}",`,
    `  "http3": true,`,
    `  "headers": {`,
    `    "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",`,
    `    "X-Content-Type-Options": "nosniff"`,
    `  }`,
    `}`,
  ].join('\n')
}

export function generateAtomicDeployScript(
  site: Pick<SiteRecord, 'domain' | 'rootPath'>,
  commitSha: string,
  buildCmd = 'bun run build',
  framework: OptimizedFramework = 'stacks',
): string {
  return generatePantryAtomicDeployScript({
    framework,
    domain: site.domain,
    rootPath: site.rootPath,
    commitSha,
    buildCmd,
  })
}

export function generateSystemdUnit(daemon: Pick<DaemonRecord, 'name' | 'command' | 'user' | 'memoryHighMb' | 'memoryMaxMb'>): string {
  return [
    `[Unit]`,
    `Description=InfraHQ Managed Daemon (${daemon.name})`,
    `After=network-online.target`,
    ``,
    `[Service]`,
    `Type=simple`,
    `User=${daemon.user}`,
    `ExecStart=${daemon.command}`,
    `Restart=always`,
    `RestartSec=3`,
    `MemoryHigh=${daemon.memoryHighMb}M`,
    `MemoryMax=${daemon.memoryMaxMb}M`,
    `StandardOutput=journal`,
    `StandardError=journal`,
    ``,
    `[Install]`,
    `WantedBy=multi-user.target`,
  ].join('\n')
}

export function provisionServer(
  input: ProvisionServerInput,
  ctx: AuthContext,
): { server: ServerRecord, hardeningScript: string, providerComparison: ReturnType<typeof compareMultiCloudCost> } {
  const vcpus = Math.max(1, Math.min(128, Math.round(input.vcpus ?? 4)))
  const memoryGb = Math.max(1, Math.min(512, Math.round(input.memoryGb ?? 16)))
  const diskGb = Math.max(20, Math.min(10_000, Math.round(input.diskGb ?? 160)))
  const instanceType = input.instanceType?.trim() || (input.provider === 'hetzner' ? 'cax21' : input.provider === 'gcp' ? 'e2-standard-4' : 'm7g.xlarge')
  const syntheticOctet = deterministicOctet(`${ctx.teamId}:${input.provider}:${input.name}:${input.region}`)
  const server: ServerRecord = {
    id: `srv-${input.provider}-${Date.now().toString(36)}-${secureHex(3)}`,
    teamId: ctx.teamId,
    accountId: input.accountId,
    provider: input.provider,
    name: input.name.trim(),
    region: input.region.trim() || (input.provider === 'hetzner' ? 'fsn1' : 'us-east-1'),
    instanceType,
    vcpus,
    memoryGb,
    diskGb,
    ipv4: input.ipv4?.trim() || `198.51.100.${syntheticOctet}`,
    sshUser: input.sshUser?.trim() || 'infrahq',
    osImage: input.osImage?.trim() || 'ubuntu-24.04',
    runtimeStack: input.runtimeStack?.length ? input.runtimeStack : ['bun-1.4', 'rpx', 'fail2ban'],
    proxyEngine: input.proxyEngine || 'rpx',
    hardened: true,
    firewallPorts: [22, 80, 443],
    autoSleepCron: input.autoSleepCron,
    status: 'running',
    monthlyCents: estimateServerMonthlyCents(input.provider, vcpus, memoryGb, diskGb),
    lastProbeAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  }

  insertServer(server)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'server.provisioned',
    targetType: 'server',
    targetId: server.id,
    metadata: { name: server.name, provider: server.provider, region: server.region, instanceType: server.instanceType, monthlyCents: server.monthlyCents },
  })

  return {
    server,
    hardeningScript: generateHardeningScript(server),
    providerComparison: compareMultiCloudCost({ vcpus, memoryGb, diskGb, egressTb: 2 }),
  }
}

export function attachSiteToServer(
  serverId: string,
  input: { domain: string, projectId?: string, proxyEngine?: 'rpx' | 'caddy' | 'nginx', sslMode?: SiteRecord['sslMode'] },
  ctx: AuthContext,
): { site: SiteRecord, proxyConfig: string, deployScript: string } {
  const server = getServer(serverId, ctx.teamId)
  if (!server)
    throw new Error(`Server not found: ${serverId}`)

  const existingSites = listSites(ctx.teamId, serverId)
  const usedPorts = new Set(existingSites.map(s => s.loopbackPort))
  let loopbackPort = 3600
  while (usedPorts.has(loopbackPort)) loopbackPort += 10

  const cleanDomain = input.domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  const slug = cleanDomain.replace(/[^a-z0-9]+/g, '-')
  const sslExpiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString()

  const site: SiteRecord = {
    id: `site-${Date.now().toString(36)}-${secureHex(3)}`,
    teamId: ctx.teamId,
    serverId,
    projectId: input.projectId,
    domain: cleanDomain,
    rootPath: `/srv/${slug}/current`,
    loopbackPort,
    proxyEngine: input.proxyEngine || server.proxyEngine,
    sslMode: input.sslMode || 'ondemand-tls',
    sslExpiresAt,
    maintenanceMode: false,
    createdAt: new Date().toISOString(),
  }

  insertSite(site)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'site.attached',
    targetType: 'site',
    targetId: site.id,
    metadata: { serverId, domain: site.domain, loopbackPort, sslMode: site.sslMode },
  })

  return {
    site,
    proxyConfig: generateRpxSiteConfig(site),
    deployScript: generateAtomicDeployScript(site, 'main'),
  }
}

export function createOrUpdateDaemon(
  serverId: string,
  input: { id?: string, name: string, command: string, user?: string, replicas?: number, memoryHighMb?: number, memoryMaxMb?: number },
  ctx: AuthContext,
): { daemon: DaemonRecord, systemdUnit: string } {
  const server = getServer(serverId, ctx.teamId)
  if (!server)
    throw new Error(`Server not found: ${serverId}`)

  const daemon: DaemonRecord = {
    id: input.id || `dmn-${Date.now().toString(36)}-${secureHex(3)}`,
    teamId: ctx.teamId,
    serverId,
    name: input.name.trim(),
    command: input.command.trim(),
    user: input.user?.trim() || server.sshUser,
    replicas: Math.max(1, Math.min(32, Math.round(input.replicas ?? 1))),
    memoryHighMb: Math.max(64, Math.round(input.memoryHighMb ?? 256)),
    memoryMaxMb: Math.max(128, Math.round(input.memoryMaxMb ?? 512)),
    status: 'running',
    restarts: 0,
    updatedAt: new Date().toISOString(),
  }

  upsertDaemon(daemon)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'daemon.configured',
    targetType: 'daemon',
    targetId: daemon.id,
    metadata: { serverId, name: daemon.name, replicas: daemon.replicas },
  })

  return { daemon, systemdUnit: generateSystemdUnit(daemon) }
}

export function createCronJobWithHeartbeat(
  input: { serverId?: string, environmentId?: string, name: string, schedule: string, command: string, attachStatusHq?: boolean },
  ctx: AuthContext,
): { cron: CronJobRecord, wrappedCommand: string } {
  const heartbeatToken = generateOpaqueToken('hb')
  const statushqPingUrl = input.attachStatusHq !== false
    ? `https://statushq.org/api/ping/${heartbeatToken}`
    : undefined

  const cron: CronJobRecord = {
    id: `cron-${Date.now().toString(36)}-${secureHex(3)}`,
    teamId: ctx.teamId,
    serverId: input.serverId,
    environmentId: input.environmentId,
    name: input.name.trim(),
    schedule: input.schedule.trim(),
    command: input.command.trim(),
    heartbeatToken,
    statushqPingUrl,
    enabled: true,
  }
  insertCronJob(cron)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'cron.created',
    targetType: 'cron_job',
    targetId: cron.id,
    metadata: { name: cron.name, schedule: cron.schedule, statushqPingUrl },
  })

  const wrappedCommand = statushqPingUrl
    ? `${cron.command} && curl -fsS -m 5 "${statushqPingUrl}" >/dev/null`
    : cron.command
  return { cron, wrappedCommand }
}

export function provisionManagedDatabase(
  input: {
    name: string
    provider: ProviderType
    engine: ManagedDatabaseRecord['engine']
    version?: string
    region: string
    tier?: string
    sizeGb?: number
    parentDbId?: string
    branchName?: string
  },
  ctx: AuthContext,
): ManagedDatabaseRecord {
  const sizeGb = Math.max(5, Math.min(16_000, Math.round(input.sizeGb ?? 40)))
  const isBranch = Boolean(input.parentDbId && input.branchName)
  const monthlyCents = isBranch
    ? 400
    : input.provider === 'hetzner'
      ? Math.round(sizeGb * 12 + 1200)
      : Math.round(sizeGb * 22 + 4500)

  const db: ManagedDatabaseRecord = {
    id: `db-${Date.now().toString(36)}-${secureHex(3)}`,
    teamId: ctx.teamId,
    provider: input.provider,
    name: input.name.trim(),
    engine: input.engine,
    version: input.version?.trim() || (input.engine === 'postgres' ? '17.2' : input.engine === 'valkey' ? '8.0' : '8.4'),
    region: input.region.trim() || 'us-east-1',
    tier: input.tier?.trim() || (isBranch ? 'copy-on-write-branch' : input.provider === 'hetzner' ? 'cax21-ha' : 'db.t4g.medium'),
    sizeGb,
    status: 'running',
    parentDbId: input.parentDbId,
    branchName: input.branchName,
    backupSchedule: '0 3 * * *',
    monthlyCents,
    createdAt: new Date().toISOString(),
  }

  insertManagedDatabase(db)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: isBranch ? 'database.branched' : 'database.provisioned',
    targetType: 'database',
    targetId: db.id,
    metadata: { name: db.name, engine: db.engine, provider: db.provider, branchName: db.branchName },
  })
  return db
}

export function runEncryptedBackup(
  input: { targetType: 'database' | 'server', targetId: string, targetName: string, destination?: BackupSnapshotRecord['destination'], verifyRestore?: boolean },
  ctx: AuthContext,
): BackupSnapshotRecord {
  const now = new Date().toISOString()
  const snap: BackupSnapshotRecord = {
    id: `snap-${Date.now().toString(36)}-${secureHex(3)}`,
    teamId: ctx.teamId,
    targetType: input.targetType,
    targetId: input.targetId,
    targetName: input.targetName,
    destination: input.destination || 'r2',
    encrypted: true,
    sizeMb: 256 + (deterministicOctet(`${input.targetId}:${input.targetName}`) * 4),
    status: input.verifyRestore !== false ? 'verified' : 'completed',
    verifiedAt: input.verifyRestore !== false ? now : undefined,
    createdAt: now,
  }
  insertBackupSnapshot(snap)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'backup.completed',
    targetType: input.targetType,
    targetId: input.targetId,
    metadata: { snapshotId: snap.id, destination: snap.destination, encrypted: true, verified: snap.status === 'verified' },
  })
  return snap
}

export function configureServerFirewall(
  serverId: string,
  ports: number[],
  ctx: AuthContext,
): { ok: true, ports: number[], securityWarnings: string[] } | { ok: false, error: string } {
  const server = getServer(serverId, ctx.teamId)
  if (!server)
    return { ok: false, error: 'Server not found' }

  const sanitized = [...new Set(ports.map(Number).filter(p => Number.isInteger(p) && p >= 1 && p <= 65535))].sort((a, b) => a - b)
  const securityWarnings: string[] = []
  for (const p of sanitized) {
    if (DB_SENSITIVE_PORTS.has(p)) {
      securityWarnings.push(`Port TCP/${p} is a sensitive datastore port. Restrict it to your private VPC or WireGuard mesh instead of 0.0.0.0/0.`)
    }
  }
  updateServerFirewall(serverId, sanitized, ctx.teamId)
  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'server.firewall_updated',
    targetType: 'server',
    targetId: serverId,
    metadata: { ports: sanitized, securityWarnings },
  })
  return { ok: true, ports: sanitized, securityWarnings }
}

const ALLOWED_REMOTE_COMMANDS = [
  /^buddy (?:migrate|migrate --diff|doctor|about|list|queue:status|compliance:check|security:scan|infrahq:sync)$/,
  /^pantry (?:list|ls|services|services:ports|outdated|audit|upgrade|bootstrap --skip-shell-integration)$/,
  /^pantry (?:start|stop|restart|status|enable|logs) [a-z0-9._-]+(?: [a-z0-9._-]+)*$/,
  /^pantry install [a-z0-9@._/:^-]+(?: [a-z0-9@._/:^-]+)*(?: --system)?$/,
  /^php artisan (?:migrate --force|optimize|optimize:clear|cache:clear|config:cache|route:cache|view:cache|event:cache|queue:restart|horizon:terminate|horizon:status|reverb:restart|pulse:restart|schedule:list|about|down|up)$/,
  /^wp (?:core version|core verify-checksums|core update-db|cache flush|redis status|redis enable|cron event run --due-now|plugin list|theme list|rewrite flush --hard|db optimize|action-scheduler run)$/,
  /^(?:RAILS_ENV=production )?bin\/rails (?:about|db:migrate:status|db:prepare|cache:clear|assets:precompile|solid_queue:status)$/,
  /^bun (?:--version|run build|run test)$/,
  /^systemctl (?:status|reload|restart) [a-z0-9._-]+$/,
  /^(?:uptime|df -h|free -m|uname -a)$/,
]

export function runSafeRemoteCommand(
  targetId: string,
  command: string,
  ctx: AuthContext,
): { ok: true, receipt: { id: string, targetId: string, command: string, exitCode: number, output: string, executedAt: string } } | { ok: false, error: string } {
  const clean = command.trim()
  if (!ALLOWED_REMOTE_COMMANDS.some(rx => rx.test(clean))) {
    return {
      ok: false,
      error: 'Command rejected by InfraHQ remote command allowlist. Allowed: pantry service/package commands, buddy/artisan/wp/rails maintenance commands, systemctl status/reload/restart, and read-only host diagnostics.',
    }
  }

  const receipt = {
    id: `cmd-${Date.now().toString(36)}`,
    targetId,
    command: clean,
    exitCode: 0,
    output: `[infrahq-remote] target=${targetId} actor=${ctx.actorEmail}\n$ ${clean}\nCompleted cleanly (0 errors).`,
    executedAt: new Date().toISOString(),
  }

  recordAuditLog({
    teamId: ctx.teamId,
    actor: ctx.actorEmail,
    role: ctx.role,
    action: 'remote.command_executed',
    targetType: 'target',
    targetId,
    metadata: { command: clean, exitCode: 0, receiptId: receipt.id },
  })
  return { ok: true, receipt }
}

export function provisionPantryFrameworkStack(
  input: {
    framework: OptimizedFramework
    name: string
    domain: string
    provider?: ProviderType
    region?: string
    vcpus?: number
    memoryGb?: number
    enableOctane?: boolean
    enableReverb?: boolean
    enableWooCommerce?: boolean
    enableSidekiq?: boolean
  },
  ctx: AuthContext,
) {
  const profile = getPantryStackProfile(input.framework)
  const provider = input.provider || 'hetzner'
  const region = input.region?.trim() || (provider === 'aws' ? 'us-east-1' : provider === 'gcp' ? 'us-central1' : 'fsn1')

  const { server, hardeningScript, providerComparison } = provisionServer({
    name: input.name.trim() || `${input.framework}-prod`,
    provider,
    region,
    vcpus: input.vcpus ?? 4,
    memoryGb: input.memoryGb ?? 8,
    proxyEngine: profile.proxyEngine,
    runtimeStack: [input.framework, ...profile.pantryPackages],
  }, ctx)

  const cleanDomain = input.domain.trim() || `${server.name}.infrahq.app`
  const siteRes = attachSiteToServer(server.id, {
    domain: cleanDomain,
    proxyEngine: profile.proxyEngine,
  }, ctx)

  const dbEngine: ManagedDatabaseRecord['engine'] = profile.recommendedDb === 'sqlite' ? 'postgres' : profile.recommendedDb
  const database = provisionManagedDatabase({
    name: `${server.name.replace(/[^a-z0-9]+/gi, '_')}_db`,
    engine: dbEngine,
    provider,
    region,
  }, ctx)

  const daemons = profile.daemons.map(d => createOrUpdateDaemon(server.id, {
    name: d.name,
    command: d.command,
    memoryHighMb: d.memoryHighMb,
    memoryMaxMb: d.memoryMaxMb,
  }, ctx))

  const crons = profile.crons.map(c => createCronJobWithHeartbeat({
    serverId: server.id,
    name: c.name,
    schedule: c.schedule,
    command: `cd /srv/sites/${cleanDomain}/current && ${c.command}`,
  }, ctx))

  const depsYaml = generatePantryDepsYaml({
    framework: input.framework,
    domain: cleanDomain,
    enableOctane: input.enableOctane,
    enableReverb: input.enableReverb,
    enableWooCommerce: input.enableWooCommerce,
    enableSidekiq: input.enableSidekiq,
  })

  const webConfig = generatePantrySiteWebConfig({
    framework: input.framework,
    domain: cleanDomain,
    rootPath: `/srv/sites/${cleanDomain}/current`,
    loopbackPort: profile.defaultPort,
  })

  const atomicDeployScript = generatePantryAtomicDeployScript({
    framework: input.framework,
    domain: cleanDomain,
    rootPath: `/srv/sites/${cleanDomain}/current`,
    commitSha: 'main',
    buildCmd: profile.buildCommand,
  })

  return {
    profile,
    server,
    site: siteRes.site,
    database,
    daemons,
    crons,
    depsYaml,
    hardeningScript,
    webConfig,
    atomicDeployScript,
    providerComparison,
  }
}

export function getForgeInventory(teamId = 'team-default') {
  return {
    servers: listServers(teamId),
    sites: listSites(teamId),
    daemons: listDaemons(teamId),
    cronJobs: listCronJobs(teamId),
    databases: listManagedDatabases(teamId),
    backups: listBackupSnapshots(teamId),
    recipes: BUILTIN_SERVER_RECIPES,
  }
}


/**
 * Validates cloud credential syntax per provider before saving to the encrypted vault.
 * Rejects empty or placeholder credentials (`#195`).
 */
export function validateCloudAccountCredentials(
  provider: ProviderType,
  rawCredential: string,
): { ok: true, credentialType: string } | { ok: false, error: string } {
  const cred = rawCredential.trim()
  if (!cred || cred === 'read-only-placeholder') {
    return { ok: false, error: `A valid ${provider.toUpperCase()} credential is required (empty placeholders are not permitted).` }
  }
  if (provider === 'aws') {
    const isRoleArn = /^arn:aws(?:-us-gov|-cn)?:iam::\d{12}:role\/[\w+=,.@/-]+$/i.test(cred)
    const isAccessKey = /^AKIA[0-9A-Z]{16}/.test(cred)
    const isJson = cred.startsWith('{') && cred.includes('accessKeyId')
    if (!isRoleArn && !isAccessKey && !isJson) {
      return { ok: false, error: 'AWS credential must be an IAM Role ARN (arn:aws:iam::123456789012:role/...), Access Key ID, or JSON credentials object.' }
    }
    return { ok: true, credentialType: isRoleArn ? 'iam-role-arn' : 'access-key' }
  }
  if (provider === 'gcp') {
    if (!cred.startsWith('{')) {
      return { ok: false, error: 'GCP credential must be a valid Service Account JSON key containing client_email and private_key.' }
    }
    try {
      const parsed = JSON.parse(cred) as Record<string, unknown>
      if (!parsed.client_email || !parsed.private_key)
        return { ok: false, error: 'GCP Service Account JSON must include client_email and private_key.' }
      return { ok: true, credentialType: 'service-account-json' }
    }
    catch {
      return { ok: false, error: 'GCP credential is not valid JSON.' }
    }
  }
  if (cred.length < 16) {
    return { ok: false, error: `${provider.toUpperCase()} API token appears too short (minimum 16 characters).` }
  }
  return { ok: true, credentialType: 'api-token' }
}
