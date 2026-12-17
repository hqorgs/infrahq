/**
 * InfraHQ site identity, navigation, marketing copy, comparisons, and structured JSON-LD.
 * Written following stacks-marketing + stacks-unslop rules:
 * - Zero em-dashes or en-dashes in prose
 * - Concrete technical claims backed by real features in this repo
 * - Single source of truth for pricing via app/Billing/limits.ts
 */

export const site = {
  name: 'InfraHQ',
  host: 'infrahq.org',
  url: 'https://infrahq.org',
  repo: 'https://github.com/hqorgs/infrahq',
  headline: 'Monitor AWS, Google Cloud, and Hetzner from one fast UI.',
  subheadline: 'Stop switching between three cloud consoles, four billing dashboards, and a dozen SSH windows. InfraHQ discovers your compute, databases, buckets, firewalls, and monthly spend in one open-source cockpit.',
  description: 'Unified multi-cloud infrastructure monitoring, live telemetry, security posture, and spend tracking for AWS, Google Cloud, and Hetzner. Built on ts-cloud and Stacks.',
}

export const navLinks = [
  { label: 'Cockpit', href: '/dashboard' },
  { label: 'Cloud Cost Tool', href: '/tools/cloud-cost-compare' },
  { label: 'Compare', href: '/compare/datadog' },
  { label: 'Pricing', href: '/pricing' },
  { label: 'Mac App', href: '/download' },
]

export const dashboardNav = [
  { label: 'Fleet Overview', href: '/dashboard', icon: 'i-hugeicons-dashboard-square-01' },
  { label: 'Compute & Nodes', href: '/dashboard/compute', icon: 'i-hugeicons-server-stack-01' },
  { label: 'Spend & Waste', href: '/dashboard/spend', icon: 'i-hugeicons-analytics-02' },
  { label: 'Security Posture', href: '/dashboard/posture', icon: 'i-hugeicons-shield-02' },
  { label: 'Alerts & Accounts', href: '/dashboard/accounts', icon: 'i-hugeicons-cloud-server' },
]

export const corePillars = [
  {
    icon: 'i-hugeicons-global',
    title: 'One live map across three clouds',
    body: 'See every AWS EC2 instance, Google Cloud VM, Cloud Run service, and Hetzner box plotted by region on a zero-tile SVG world map. Click any datacenter pin to filter the fleet.',
  },
  {
    icon: 'i-hugeicons-activity-01',
    title: 'Agentless metrics powered by ts-cloud',
    body: 'Connect read-only AWS IAM roles, GCP service accounts, and Hetzner tokens. InfraHQ polls CloudWatch, Cloud Monitoring, and Hetzner metrics with zero daemon install required.',
  },
  {
    icon: 'i-hugeicons-dollar-circle',
    title: 'Unified spend and waste detection',
    body: 'Track AWS, GCP, and Hetzner bills in one USD timeline with Sankey cost flows. Spot unattached volumes, idle staging boxes, and egress surprises before the invoice closes.',
  },
  {
    icon: 'i-hugeicons-shield-02',
    title: 'Cross-cloud security posture',
    body: 'Catch open 0.0.0.0/0 database ports, unencrypted volumes, and missing automated backups across every provider in one checklist, gated by Stacks team RBAC.',
  },
  {
    icon: 'i-hugeicons-apple',
    title: 'Native macOS app built on AppKit',
    body: 'Compiled with Craft and STX directly against macOS AppKit with zero Electron or WebView. Auto-discovers local ~/.aws, ~/.config/gcloud, and Hetzner tokens and launches SSH or AWS SSM in one click.',
  },
  {
    icon: 'i-hugeicons-source-code',
    title: 'Open source, MIT licensed, MCP ready',
    body: 'Self-host on a single box with Postgres or SQLite, or use the hosted workspace. Includes an authenticated MCP endpoint so coding agents can inspect fleet health and spend.',
  },
]

export const datadogComparison = [
  { capability: 'AWS + Google Cloud + Hetzner in one UI', infrahq: 'Native via ts-cloud', datadog: 'AWS & GCP strong; Hetzner requires manual agents' },
  { capability: 'Agentless read-only onboarding', infrahq: 'Works in under 2 minutes', datadog: 'Requires Datadog Agent per host for full view' },
  { capability: 'Pricing model', infrahq: 'Flat team tier or free MIT self-host', datadog: 'Per-host + per-metric + per-GB ingestion billing' },
  { capability: 'Native macOS desktop app', infrahq: 'Included (Notarized Craft AppKit, zero Electron)', datadog: 'Browser only' },
  { capability: 'Built-in MCP server for AI agents', infrahq: 'Included (/api/mcp)', datadog: 'Separate add-on' },
  { capability: 'Cross-HQ integration (LogHQ, BugHQ, StatusHQ, StorageHQ)', infrahq: 'First-class deep links', datadog: 'Proprietary suite lock-in' },
]

export function structuredDataJson(): string {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'SoftwareApplication',
        'name': 'InfraHQ',
        'applicationCategory': 'DeveloperApplication',
        'operatingSystem': 'Web, macOS',
        'url': site.url,
        'description': site.description,
        'license': 'https://opensource.org/license/mit',
      },
    ],
  })
}
