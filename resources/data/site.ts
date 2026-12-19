/**
 * InfraHQ site identity, navigation, marketing copy, comparisons, templates, and JSON-LD.
 * Written following stacks-marketing + stacks-unslop rules:
 * - Zero em-dashes or separator en-dashes in user-visible prose
 * - Concrete technical claims backed by real features in this repo
 * - Single source of truth for pricing via app/Billing/limits.ts
 */

export const site = {
  name: 'InfraHQ',
  host: 'infrahq.org',
  url: 'https://infrahq.org',
  repo: 'https://github.com/hqorgs/infrahq',
  headline: 'Deploy, provision, and monitor across AWS, GCP, and Hetzner from one fast UI.',
  subheadline: 'Git-push PR previews and instant rollbacks like Vercel, BYOC server and database management like Forge, serverless scale-to-zero like Vapor and Laravel Cloud, plus built-in FinOps hard caps, SOC 2 posture, and the full HQ Suite.',
  description: 'Open-source multi-cloud deployment, BYOC server management, serverless control plane, FinOps guardrails, and security posture across AWS, Google Cloud, Hetzner, and Cloudflare.',
}

export const navLinks = [
  { label: 'Dashboard', href: '/dashboard' },
  { label: 'Marketplace', href: '/dashboard/marketplace' },
  { label: 'Pricing', href: '/pricing' },
  { label: 'Docs', href: '/docs' },
  { label: 'Apps', href: '/download' },
]

export interface DashboardNavItem {
  id: string
  label: string
  href: string
  icon: string
  matches: string[]
}

export interface SectionTabItem {
  label: string
  href: string
}

/**
 * Simplified 7-item, single-word primary sidebar navigation (`#686`).
 * Every secondary view remains 1 click away via `<SectionTabs />` and `Cmd+K`.
 */
export const dashboardNav: DashboardNavItem[] = [
  { id: 'overview', label: 'Overview', href: '/dashboard', icon: 'i-hugeicons-dashboard-square-01', matches: ['/dashboard', '/dashboard/fleet', '/dashboard/topology'] },
  { id: 'deploys', label: 'Deploys', href: '/dashboard/deployments', icon: 'i-hugeicons-rocket-01', matches: ['/dashboard/deployments', '/dashboard/jobs'] },
  { id: 'servers', label: 'Servers', href: '/dashboard/servers', icon: 'i-hugeicons-server-stack-02', matches: ['/dashboard/servers', '/dashboard/compute', '/dashboard/ops'] },
  { id: 'data', label: 'Data', href: '/dashboard/studio', icon: 'i-hugeicons-database-01', matches: ['/dashboard/studio'] },
  { id: 'spend', label: 'Spend', href: '/dashboard/spend', icon: 'i-hugeicons-analytics-02', matches: ['/dashboard/spend', '/dashboard/ai-gateway', '/dashboard/billing'] },
  { id: 'security', label: 'Security', href: '/dashboard/posture', icon: 'i-hugeicons-shield-02', matches: ['/dashboard/posture', '/dashboard/security', '/dashboard/governance', '/dashboard/audit'] },
  { id: 'apps', label: 'Apps', href: '/dashboard/marketplace', icon: 'i-hugeicons-store-01', matches: ['/dashboard/marketplace', '/dashboard/integrations'] },
]

export const settingsNavItem: DashboardNavItem = {
  id: 'settings',
  label: 'Settings',
  href: '/dashboard/settings',
  icon: 'i-hugeicons-settings-02',
  matches: ['/dashboard/settings', '/dashboard/accounts', '/dashboard/team', '/dashboard/agency'],
}

export const dashboardSectionTabs: Record<string, SectionTabItem[]> = {
  overview: [
    { label: 'Overview', href: '/dashboard' },
    { label: 'Topology', href: '/dashboard/topology' },
  ],
  deploys: [
    { label: 'Deploys', href: '/dashboard/deployments' },
    { label: 'Jobs', href: '/dashboard/jobs' },
  ],
  servers: [
    { label: 'Servers', href: '/dashboard/servers' },
    { label: 'Compute', href: '/dashboard/compute' },
    { label: 'Ops & GPU', href: '/dashboard/ops' },
  ],
  data: [
    { label: 'Studio & PITR', href: '/dashboard/studio' },
  ],
  spend: [
    { label: 'Cloud Spend', href: '/dashboard/spend' },
    { label: 'AI & DORA', href: '/dashboard/ai-gateway' },
    { label: 'Billing', href: '/dashboard/billing' },
  ],
  security: [
    { label: 'Posture', href: '/dashboard/posture' },
    { label: 'Governance', href: '/dashboard/governance' },
    { label: 'Audit & Keys', href: '/dashboard/audit' },
  ],
  apps: [
    { label: 'Marketplace', href: '/dashboard/marketplace' },
    { label: 'HQ Suite', href: '/dashboard/integrations' },
  ],
  settings: [
    { label: 'General', href: '/dashboard/settings' },
    { label: 'Clouds', href: '/dashboard/accounts' },
    { label: 'Team', href: '/dashboard/team' },
    { label: 'Agency', href: '/dashboard/agency' },
  ],
}

export const hqSwitcherApps = [
  { name: 'BugHQ', hint: 'Errors', href: 'https://bughq.org', icon: 'i-hugeicons-bug-01' },
  { name: 'LogHQ', hint: 'Logs', href: 'https://loghq.org', icon: 'i-hugeicons-file-search' },
  { name: 'StatusHQ', hint: 'Uptime', href: 'https://statushq.org', icon: 'i-hugeicons-activity-01' },
  { name: 'StorageHQ', hint: 'CDN', href: 'https://storagehq.org', icon: 'i-hugeicons-folder-02' },
  { name: 'CommsHQ', hint: 'Mail', href: 'https://commshq.org', icon: 'i-hugeicons-mail-01' },
  { name: 'AnalyticsHQ', hint: 'Traffic', href: 'https://analyticshq.org', icon: 'i-hugeicons-chart-line-data-02' },
  { name: 'SearchHQ', hint: 'Search', href: 'https://searchhq.org', icon: 'i-hugeicons-search-01' },
  { name: 'HQ.support', hint: 'Helpdesk', href: 'https://hq.support', icon: 'i-hugeicons-customer-support' },
]

export function getActiveSectionId(path: string): string {
  const clean = (path || '/dashboard').replace(/\/+$/, '') || '/dashboard'
  if (settingsNavItem.matches.includes(clean))
    return 'settings'
  for (const item of dashboardNav) {
    if (item.matches.includes(clean))
      return item.id
  }
  return 'overview'
}

export function getSectionTabsForPath(path: string): SectionTabItem[] {
  const sectionId = getActiveSectionId(path)
  return dashboardSectionTabs[sectionId] || []
}

export function getBreadcrumbForPath(path: string): { section: string, page: string } {
  const sectionId = getActiveSectionId(path)
  const nav = sectionId === 'settings' ? settingsNavItem : dashboardNav.find(i => i.id === sectionId)
  const tabs = dashboardSectionTabs[sectionId] || []
  const tab = tabs.find(t => t.href === path)
  return {
    section: nav?.label || 'Overview',
    page: tab && tab.label !== nav?.label ? tab.label : '',
  }
}

export const corePillars = [
  {
    icon: 'i-hugeicons-rocket-01',
    title: 'Vercel & Netlify Git DX on your own clouds',
    body: 'Push to Git for automatic PR preview environments, copy-on-write Postgres branches, immutable URLs, instant zero-rebuild rollbacks, deploy freezes, and encrypted environment variable parity checks.',
  },
  {
    icon: 'i-hugeicons-server-stack-02',
    title: 'Forge-grade BYOC servers, sites, and databases',
    body: 'Provision hardened Ubuntu 24.04 boxes on Hetzner, AWS, or GCP with rpx on-demand TLS, atomic zero-downtime releases, systemd queue daemons, StatusHQ cron heartbeats, and encrypted R2/S3 backups.',
  },
  {
    icon: 'i-hugeicons-cloud-server',
    title: 'Vapor & Laravel Cloud serverless control plane',
    body: 'Deploy Bun/Lambda HTTP, Queue, and CLI functions via ts-cloud with visual IaC diffs, NAT Gateway cost warnings, idle hibernation to $0, and 1-click maintenance mode.',
  },
  {
    icon: 'i-hugeicons-dollar-circle',
    title: 'Hard spend caps & zero surprise bills',
    body: 'Track AWS, GCP, and Hetzner invoices in USD, EUR, or GBP with Sankey flows and automatic preview hibernation when budgets hit 100%, eliminating viral bandwidth bill shock.',
  },
  {
    icon: 'i-hugeicons-shield-02',
    title: 'Shift-left security posture & SOC 2 bundles',
    body: 'Catch open 0.0.0.0/0 database ports, unencrypted disks, and idle volumes before promotion, enforce Stacks team RBAC and deploy freezes, and export SOC 2 evidence JSON in one click.',
  },
  {
    icon: 'i-hugeicons-apple',
    title: 'Native macOS & mobile apps + DevOps MCP',
    body: 'Ship with a zero-Electron Craft AppKit macOS app, native iOS/Android pocket ops, 20-tool authenticated MCP server for AI agents, and 1-click HQ Suite wiring (BugHQ, LogHQ, StatusHQ, CommsHQ, StorageHQ).',
  },
]

export const datadogComparison = [
  { capability: 'AWS + Google Cloud + Hetzner in one UI', infrahq: 'Native via ts-cloud', datadog: 'AWS & GCP strong; Hetzner requires manual agents' },
  { capability: 'Git deploys, PR previews & server provisioning', infrahq: 'Built-in (Forge + Vercel + Vapor)', datadog: 'Monitoring only' },
  { capability: 'Pricing model', infrahq: 'Flat team tier or free MIT self-host', datadog: 'Per-host + per-metric + per-GB ingestion billing' },
  { capability: 'Native macOS desktop app', infrahq: 'Included (Notarized Craft AppKit, zero Electron)', datadog: 'Browser only' },
  { capability: 'Built-in DevOps MCP server for AI agents', infrahq: 'Included (/api/mcp, 20 tools)', datadog: 'Separate add-on' },
  { capability: 'Cross-HQ integration (BugHQ, LogHQ, StatusHQ, StorageHQ)', infrahq: 'First-class 1-click add-ons', datadog: 'Proprietary suite lock-in' },
]

export const vercelComparison = [
  { capability: 'Git push & automatic PR previews', infrahq: 'Included + optional Postgres DB branch', competitor: 'Included (no built-in DB branching)' },
  { capability: 'Bandwidth & egress pricing', infrahq: 'BYOC Hetzner (20 TB free/server) or Cloudflare', competitor: '1 TB included on Pro, then $150/TB overage' },
  { capability: 'Team seat tax', infrahq: 'Flat team pricing ($29-$79/mo) or $0 MIT self-host', competitor: '$20/member/month + $150/mo deployment protection' },
  { capability: 'Persistent servers, queues & databases', infrahq: 'First-class BYOC VPS, systemd daemons, Postgres/Valkey', competitor: 'Serverless/edge only; external DB/workers required' },
  { capability: 'Hard spend cap & auto-hibernate', infrahq: 'Built-in circuit breaker auto-hibernates previews', competitor: 'Soft spend alerts; overages still bill' },
  { capability: 'Deployment protection & deploy freezes', infrahq: 'Included on Team + MIT self-host', competitor: 'Paid add-on / Enterprise' },
]

export const forgeComparison = [
  { capability: 'BYOC server provisioning (Hetzner, AWS, GCP, SSH)', infrahq: 'Hardened Ubuntu + rpx/Caddy/Nginx + atomic releases', competitor: 'Strong VPS provisioning across DO/Hetzner/AWS' },
  { capability: 'Automatic PR preview environments', infrahq: 'Built-in with vanity URLs & auto-teardown', competitor: 'Not built-in (manual site setup)' },
  { capability: 'Serverless (AWS Lambda) & Edge targets', infrahq: 'Unified in one UI via ts-cloud', competitor: 'Separate product (Laravel Vapor)' },
  { capability: 'Multi-cloud spend, waste & SOC 2 posture', infrahq: 'Native FinOps, Sankey flows & compliance bundles', competitor: 'Not included' },
  { capability: 'Native macOS + mobile ops app & MCP', infrahq: 'Included (Craft AppKit + /api/mcp)', competitor: 'Web UI only' },
  { capability: 'Open-source MIT self-host option', infrahq: 'Yes (100% MIT)', competitor: 'Closed-source SaaS only' },
]

export const vaporComparison = [
  { capability: 'AWS Lambda HTTP + Queue + CLI deploys', infrahq: 'Native via ts-cloud (Bun, Stacks, Docker, PHP)', competitor: 'Laravel/PHP on AWS Lambda' },
  { capability: 'Multi-cloud & VPS fallback (Hetzner / GCP)', infrahq: 'Mix Lambda + $16/mo Hetzner nodes in one project', competitor: 'AWS-only lock-in' },
  { capability: 'NAT Gateway & IaC cost preview before apply', infrahq: 'Visual plan diff + $36/mo NAT Gateway warning', competitor: 'Easy to trigger unexpected AWS NAT/VPC bills' },
  { capability: 'Multi-cloud monitoring, posture & HQ Suite', infrahq: 'Built-in BugHQ auto-rollback + LogHQ live tail', competitor: 'Basic CloudWatch metrics only' },
]

export const laravelCloudComparison = [
  { capability: 'Git-push deploys, auto-scaling & hibernation', infrahq: 'Included on BYOC or Managed clusters', competitor: 'Polished managed PaaS (hibernation included)' },
  { capability: 'Bring Your Own Cloud (AWS / GCP / Hetzner)', infrahq: 'Full BYOC freedom with zero egress markup', competitor: 'Managed single-vendor hosting only' },
  { capability: 'Framework support', infrahq: 'Stacks, Laravel, Next.js, Nuxt, Astro, Bun, Docker', competitor: 'Laravel-focused' },
  { capability: '1-click Transactional Mail, Error, Log & Uptime Suite', infrahq: 'CommsHQ auto-DNS + BugHQ + LogHQ + StatusHQ', competitor: 'Requires external third-party vendors' },
]

export const netlifyComparison = [
  { capability: 'Static sites, redirects, headers & built-in forms', infrahq: 'Edge rules + honeypot Form Capture included', competitor: 'Strong static DX & Netlify Forms' },
  { capability: 'Full-stack backends, queues & databases', infrahq: 'Native VPS, serverless, Postgres, Valkey & crons', competitor: 'Limited to serverless/edge functions' },
  { capability: 'Bandwidth & seat billing predictability', infrahq: 'BYOC 20 TB Hetzner egress + hard spend caps', competitor: 'Per-seat + metered bandwidth/credit overages' },
  { capability: 'Self-hostable open source', infrahq: 'MIT license', competitor: 'Proprietary SaaS' },
]

export const deployTemplates = [
  {
    id: 'tpl-stacks-saas',
    name: 'Stacks Full-Stack SaaS',
    framework: 'stacks',
    provider: 'hetzner',
    region: 'fsn1',
    deployTarget: 'vps',
    estMonthlyUsd: 16,
    repoUrl: 'https://github.com/stacksjs/stacks',
    description: 'Production Bun + STX + Postgres 17 + rpx on-demand TLS + BugHQ/LogHQ/StatusHQ pre-wired.',
    addons: ['bughq', 'loghq', 'statushq', 'commshq', 'analyticshq'],
  },
  {
    id: 'tpl-laravel-forge',
    name: 'Laravel + Postgres + Horizon',
    framework: 'laravel',
    provider: 'hetzner',
    region: 'ash',
    deployTarget: 'vps',
    estMonthlyUsd: 18,
    repoUrl: 'https://github.com/laravel/laravel',
    description: 'Hardened Ubuntu 24.04 box with atomic releases, Horizon systemd worker, encrypted R2 backups, and zero egress shock.',
    addons: ['bughq', 'loghq', 'statushq', 'storagehq'],
  },
  {
    id: 'tpl-nextjs-zero-egress',
    name: 'Next.js App Router (Zero Egress Tax)',
    framework: 'nextjs',
    provider: 'hetzner',
    region: 'fsn1',
    deployTarget: 'vps',
    estMonthlyUsd: 16,
    repoUrl: 'https://github.com/vercel/next.js',
    description: 'Deploy Next.js with PR previews, 20 TB free egress, cdnhq.org image optimization, and AnalyticsHQ Web Vitals.',
    addons: ['analyticshq', 'storagehq', 'statushq'],
  },
  {
    id: 'tpl-vapor-serverless',
    name: 'Serverless API (AWS Lambda + SQS + CloudFront)',
    framework: 'stacks',
    provider: 'aws',
    region: 'us-east-1',
    deployTarget: 'serverless',
    estMonthlyUsd: 23,
    repoUrl: 'https://github.com/hqorgs/stacks-api',
    description: 'Vapor-style serverless HTTP, Queue, and CLI Lambdas with warm concurrency and S3/CloudFront asset sync.',
    addons: ['bughq', 'loghq', 'statushq'],
  },
  {
    id: 'tpl-bun-edge-api',
    name: 'High-Throughput Bun Microservice + Valkey',
    framework: 'bun',
    provider: 'hetzner',
    region: 'hel1',
    deployTarget: 'vps',
    estMonthlyUsd: 12,
    repoUrl: 'https://github.com/oven-sh/bun',
    description: 'Sub-millisecond Bun API behind rpx HTTP/3 with Valkey cache, zig-waf rate limiting, and StatusHQ monitoring.',
    addons: ['loghq', 'statushq', 'bughq'],
  },
  {
    id: 'tpl-astro-static',
    name: 'Astro Marketing Site + Built-In Forms',
    framework: 'astro',
    provider: 'cloudflare',
    region: 'global',
    deployTarget: 'edge',
    estMonthlyUsd: 0,
    repoUrl: 'https://github.com/withastro/astro',
    description: 'Edge-cached static site with _redirects/_headers rules, honeypot form capture, and AnalyticsHQ beacon.',
    addons: ['analyticshq', 'commshq'],
  },
]

export function structuredDataJson(extraGraph: Record<string, unknown>[] = []): string {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'SoftwareApplication',
        'name': 'InfraHQ',
        'applicationCategory': 'DeveloperApplication',
        'operatingSystem': 'Web, macOS, iOS, Android, Linux',
        'url': site.url,
        'description': site.description,
        'license': 'https://opensource.org/license/mit',
        'offers': {
          '@type': 'AggregateOffer',
          'priceCurrency': 'USD',
          'lowPrice': '0',
          'highPrice': '249',
        },
      },
      ...extraGraph,
    ],
  })
}
