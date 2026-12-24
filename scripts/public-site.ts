import { renderString } from '@stacksjs/stx'
import { build, defaultConfig } from '@stacksjs/ts-css/engine'
import { APP_VERSION } from '../app/Support/version'
import { formatUsdCents, INFRA_PLAN_LIST } from '../app/Billing/limits'
import {
  renderDailySpendChart,
  renderFleetTelemetryChart,
  renderFleetWorldMap,
  renderSpendSankey,
} from '../app/Services/ChartsAndMapsService'
import { getFleetSnapshot } from '../app/Services/InfraInventoryService'
import { hqSwitcherApps, site } from '../resources/data/site'

/**
 * Make standalone SVGs loaded via `<img src="/....svg">` crisp on dark surfaces
 * without relying on parent CSS variables or inherited `currentColor` (which
 * browsers reset to `#000` inside `<img>` documents).
 */
function toStandaloneDarkSvg(svg: string): string {
  return svg
    .replaceAll('var(--ihq-color-surface-raised, #1e293b)', '#1e293b')
    .replaceAll('var(--ihq-color-surface-raised)', '#1e293b')
    .replaceAll('var(--ihq-color-line-strong, #334155)', '#334155')
    .replaceAll('var(--ihq-color-line-strong)', '#334155')
    .replaceAll('var(--ihq-color-panel, #0f172a)', '#0f172a')
    .replaceAll('var(--ihq-color-panel)', '#0f172a')
    .replaceAll('fill="currentColor"', 'fill="#cbd5e1"')
    .replaceAll('stroke="currentColor"', 'stroke="#94a3b8"')
    .replace('<svg ', '<svg font-family="-apple-system, BlinkMacSystemFont, Inter, system-ui, sans-serif" ')
}

// Only public content and sample data go into Pages. The workspace and APIs stay private.
const template = 'resources/marketing/public.stx'
const target = 'storage/framework/runtime/public-site'

if (process.env.HETZNER_API_TOKEN || process.env.GCP_SERVICE_ACCOUNT_JSON || process.env.INFRAHQ_LIVE_AWS === '1')
  throw new Error('Build the public site without cloud credentials')

const fleet = await getFleetSnapshot({ sample: true })
if (fleet.source !== 'baseline')
  throw new Error('Refusing to publish live inventory')

const releaseVersion = APP_VERSION
const dmgUrl = `https://github.com/hqorgs/infrahq/releases/download/v${releaseVersion}/InfraHQ-${releaseVersion}-darwin-arm64.dmg`

const plans = INFRA_PLAN_LIST.map(plan => ({
  id: plan.slug === 'self-host' ? 'free' : plan.slug === 'starter' ? 'pro' : plan.slug,
  name: plan.name,
  badge: plan.highlighted ? 'Most popular' : '',
  cost: plan.monthlyCents ? `$${plan.monthlyCents / 100}` : 'Free',
  cadence: plan.monthlyCents ? '/month' : 'forever',
  detail: plan.monthlyCents
    ? `${plan.maxCloudAccounts} cloud accounts · ${plan.maxResources.toLocaleString('en-US')} resources · ${plan.metricRetentionDays} days of metrics`
    : 'Run on your own infrastructure under the MIT licence.',
  highlights: plan.monthlyCents
    ? [
        `Up to ${plan.maxTeamMembers} team members (flat rate)`,
        `${plan.maxServers} BYOC servers & ${plan.maxPreviewEnvironments} PR previews`,
        plan.complianceExports ? 'SOC 2 evidence bundles & deploy freezes' : 'Posture checks & hard spend caps',
        plan.sso ? 'Single sign-on (OIDC) + 20-tool MCP server' : '20-tool DevOps MCP server included',
      ]
    : [
        'Unlimited cloud accounts & team members',
        'Full Git previews, BYOC servers & Lambda',
        'SOC 2 posture exports & deploy freezes',
        'Apple-notarized Mac app + 20-tool MCP',
      ],
}))

const totals = {
  resources: fleet.totals.resources,
  running: fleet.totals.running,
  degraded: fleet.totals.degraded,
  mtd: formatUsdCents(fleet.totals.mtdSpendCents),
  projected: formatUsdCents(fleet.totals.projectedSpendCents),
  savings: formatUsdCents(fleet.totals.potentialSavingsCents),
  postureScore: fleet.totals.postureScore,
  openAlerts: fleet.totals.openAlerts,
}

const comparisonRows = [
  {
    capability: 'AWS + Google Cloud + Hetzner',
    infrahq: 'Native in one UI via ts-cloud',
    datadog: 'AWS & GCP; Hetzner needs agents',
    vercel: 'Managed edge only',
    forge: 'VPS provisioning only',
  },
  {
    capability: 'Git PR previews + DB branches',
    infrahq: 'Included with Postgres branching',
    datadog: 'Not included',
    vercel: 'Previews (no native DB branch)',
    forge: 'Manual site setup',
  },
  {
    capability: 'BYOC servers & AWS Lambda',
    infrahq: 'Ubuntu 24.04 + rpx + Lambda',
    datadog: 'Monitoring only',
    vercel: 'Serverless/edge only',
    forge: 'VPS only (Vapor is separate)',
  },
  {
    capability: 'Bandwidth & egress model',
    infrahq: '20 TB free/Hetzner box + hard caps',
    datadog: 'Per-host + per-GB ingestion',
    vercel: '1 TB included, then $150/TB',
    forge: 'BYOC provider rates',
  },
  {
    capability: 'Pricing & self-hosting',
    infrahq: '$0 MIT self-host or flat $29-$79/mo',
    datadog: 'Per-host + per-metric billing',
    vercel: '$20/seat/mo + add-on fees',
    forge: 'Closed-source SaaS only',
  },
  {
    capability: 'Native Mac app & AI MCP',
    infrahq: 'Craft AppKit Mac app + 20 MCP tools',
    datadog: 'Web only + paid AI add-on',
    vercel: 'Web & CLI only',
    forge: 'Web & CLI only',
  },
]

const faqs = [
  {
    q: 'Can I self-host InfraHQ for free on my own server?',
    a: 'Yes. InfraHQ is MIT-licensed open source. Clone github.com/hqorgs/infrahq, run bun install, and deploy to your own Hetzner, AWS, or Google Cloud box with ./buddy deploy for $0 in license fees.',
  },
  {
    q: 'How does InfraHQ handle AWS, Google Cloud, and Hetzner credentials?',
    a: 'In the self-hosted web app, credentials are encrypted at rest with HKDF-SHA256 and AES-256-GCM envelope encryption. In the native macOS app, InfraHQ reads ~/.aws/credentials, ~/.config/gcloud, and ~/.config/hcloud/cli.toml locally without uploading raw secrets.',
  },
  {
    q: 'What happens when I reach my spend cap?',
    a: 'When projected spend hits 100% of a workspace budget cap, InfraHQ sends a webhook alert and sets your preview environments to hibernating. It does not switch off machines, and production is left alone.',
  },
  {
    q: 'Does InfraHQ replace Vercel, Laravel Forge, or Datadog?',
    a: 'For hybrid teams running AWS, Google Cloud, and Hetzner together, InfraHQ combines Git-push PR previews, BYOC Ubuntu server management, AWS Lambda deploys via ts-cloud, daily spend charts, and security posture checks in one workspace.',
  },
  {
    q: 'Is the macOS desktop app signed and notarized by Apple?',
    a: 'Yes. InfraHQ.app is compiled natively with Craft AppKit for Apple Silicon (no Electron or Chromium WebView), signed with Developer ID Application (Team 3JJRNQW6B7), notarized and stapled by Apple, and malware-scanned on Pantry via zav.',
  },
  {
    q: 'How does the Stacks 20% HQ bundle discount work?',
    a: 'When you subscribe to two or more eligible monthly HQ plans (such as InfraHQ + BugHQ or StorageHQ), you save 20% on base fees for 12 months. Run buddy hq:connect bughq, enable the bundle check, and confirm in your billing inbox.',
  },
]

const html = await renderString(
  await Bun.file(template).text(),
  { site, plans, totals, comparisonRows, faqs, hqApps: hqSwitcherApps, releaseVersion, dmgUrl },
  { options: { router: { enabled: false } }, processClientScripts: false },
)
const { css } = await build({ ...defaultConfig, content: [template] })

const map = toStandaloneDarkSvg(renderFleetWorldMap(fleet))
const spend = toStandaloneDarkSvg(renderDailySpendChart(fleet))
const telemetry = toStandaloneDarkSvg(renderFleetTelemetryChart(fleet))
const sankey = toStandaloneDarkSvg(renderSpendSankey(fleet))

if (!html.includes('buddy hq:connect') || !plans.every(p => html.includes(p.name)) || !css.includes('.grid') || html.split('<script')[0]?.includes('{{'))
  throw new Error('Public page did not render completely')

await Bun.write(`${target}/index.html`, html)
await Bun.write(`${target}/pricing/index.html`, html.replace('href="#plans"', 'href="/#plans"'))
await Bun.write(`${target}/site.css`, css)
await Bun.write(`${target}/favicon.svg`, Bun.file('public/favicon.svg'))
await Bun.write(`${target}/favicon.ico`, Bun.file('public/favicon.ico'))
await Bun.write(`${target}/og-image.svg`, Bun.file('public/og-image.svg'))
await Bun.write(`${target}/robots.txt`, Bun.file('public/robots.txt'))
await Bun.write(`${target}/install.sh`, Bun.file('scripts/install.sh'))
await Bun.write(`${target}/map.svg`, map)
await Bun.write(`${target}/spend.svg`, spend)
await Bun.write(`${target}/telemetry.svg`, telemetry)
await Bun.write(`${target}/sankey.svg`, sankey)

const llmsTxt = [
  '# InfraHQ (https://infrahq.org)',
  '',
  `> ${site.description}`,
  '',
  '## Install Apple-Notarized macOS App (Craft AppKit, Zero Electron)',
  '- Pantry: `pantry install infrahq.org`',
  `- macOS DMG (${releaseVersion}): ${dmgUrl}`,
  '- GitHub Releases: https://github.com/hqorgs/infrahq/releases',
  '',
  '## Public Endpoints',
  '- Home: https://infrahq.org/',
  '- Pricing: https://infrahq.org/pricing',
  '- Plans JSON Preview: https://infrahq.org/api/plans',
  `- Source Code (MIT): ${site.repo}`,
].join('\n')

const sitemapXml = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  '  <url><loc>https://infrahq.org/</loc><priority>1.0</priority></url>',
  '  <url><loc>https://infrahq.org/pricing</loc><priority>0.9</priority></url>',
  '  <url><loc>https://infrahq.org/llms.txt</loc><priority>0.7</priority></url>',
  '</urlset>',
].join('\n')

await Bun.write(`${target}/llms.txt`, llmsTxt)
await Bun.write(`${target}/sitemap.xml`, sitemapXml)

// The server entry stays outside the GitHub Pages artifact.
if (process.env.HQ_PUBLIC_SITE_ONLY === '1') {
  const release = 'storage/framework/runtime/public-release'
  await Bun.write(`${release}/plans.json`, JSON.stringify({
    product: site.name,
    currency: 'usd',
    preview: true,
    plans: INFRA_PLAN_LIST.map(({ name, monthlyCents }) => ({ name, monthlyCents })),
  }))
  const filesToCopy = [
    'index.html',
    'pricing/index.html',
    'favicon.svg',
    'favicon.ico',
    'og-image.svg',
    'robots.txt',
    'install.sh',
    'map.svg',
    'spend.svg',
    'telemetry.svg',
    'sankey.svg',
    'site.css',
  ]
  for (const file of filesToCopy)
    await Bun.write(`${release}/${file}`, Bun.file(`${target}/${file}`))
  if (await Bun.file(`${target}/llms.txt`).exists())
    await Bun.write(`${release}/llms.txt`, Bun.file(`${target}/llms.txt`))
  if (await Bun.file(`${target}/sitemap.xml`).exists())
    await Bun.write(`${release}/sitemap.xml`, Bun.file(`${target}/sitemap.xml`))
  await Bun.write(`${release}/serve-public.ts`, Bun.file('scripts/serve-public.ts'))
}
