import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { formatUsdCents } from '../app/Billing/limits'
import { renderFleetWorldMap } from '../app/Services/ChartsAndMapsService'
import {
  buildLiveRemediationCli,
  estimateInstanceMonthlyCents,
  getFleetSnapshot,
  getLocalCloudDiscoveryStatus,
  saveLocalCloudSelection,
  sortResourcesComputeFirst,
} from '../app/Services/InfraInventoryService'
import type { FleetResource } from '../app/Services/InfraInventoryService'
import {
  dashboardNav,
  dashboardSectionTabs,
  getActiveSectionId,
  getBreadcrumbForPath,
  getSectionTabsForPath,
  hqSwitcherApps,
  navLinks,
} from '../resources/data/site'

const ROOT = process.cwd()

describe('Round 7: Radical Sidebar Simplification, Calm UI & Multi-Cloud Ergonomics (#686-#765)', () => {
  test('#686-#695 sidebar has exactly 7 single-word primary items and maps all 19 child routes cleanly', () => {
    expect(dashboardNav.length).toBe(7)
    expect(navLinks.length).toBeLessThanOrEqual(5)
    for (const item of dashboardNav) {
      // Every primary sidebar label must be a single crisp word
      expect(item.label.trim().split(/\s+/).length).toBe(1)
    }

    // All secondary routes resolve to the right parent section and section sub-tabs
    expect(getActiveSectionId('/dashboard/topology')).toBe('overview')
    expect(getActiveSectionId('/dashboard/jobs')).toBe('deploys')
    expect(getActiveSectionId('/dashboard/compute')).toBe('servers')
    expect(getActiveSectionId('/dashboard/ops')).toBe('servers')
    expect(getActiveSectionId('/dashboard/studio')).toBe('data')
    expect(getActiveSectionId('/dashboard/ai-gateway')).toBe('spend')
    expect(getActiveSectionId('/dashboard/billing')).toBe('spend')
    expect(getActiveSectionId('/dashboard/governance')).toBe('security')
    expect(getActiveSectionId('/dashboard/audit')).toBe('security')
    expect(getActiveSectionId('/dashboard/integrations')).toBe('apps')
    expect(getActiveSectionId('/dashboard/accounts')).toBe('settings')
    expect(getActiveSectionId('/dashboard/team')).toBe('settings')
    expect(getActiveSectionId('/dashboard/agency')).toBe('settings')

    expect(getSectionTabsForPath('/dashboard/governance').length).toBe(3)
    expect(getBreadcrumbForPath('/dashboard/governance')).toEqual({ section: 'Security', page: 'Governance' })
    expect(Object.keys(dashboardSectionTabs).length).toBe(8)
    expect(hqSwitcherApps.length).toBeGreaterThanOrEqual(8)
  })

  test('#687-#698 SectionTabs, Settings hub, collapsible rail, and zero dead JSON seed tags', () => {
    expect(existsSync(join(ROOT, 'resources/components/SectionTabs.stx'))).toBe(true)
    expect(existsSync(join(ROOT, 'resources/views/dashboard/settings.stx'))).toBe(true)

    const layout = readFileSync(join(ROOT, 'resources/views/layouts/dashboard.stx'), 'utf8')
    expect(layout).toContain('sidebarCollapsed')
    expect(layout).toContain('hqMenuOpen')
    expect(layout).toContain('<SectionTabs')
    expect(layout).toContain('@view-transition')
    expect(layout).not.toContain('BugHQ Issues')

    // Verify all 4 previously dead `<script type="application/json" ref="...">` tags are removed
    for (const rel of [
      'resources/views/dashboard/index.stx',
      'resources/views/dashboard/spend.stx',
      'resources/views/dashboard/posture.stx',
      'resources/views/dashboard/marketplace.stx',
    ]) {
      const text = readFileSync(join(ROOT, rel), 'utf8')
      expect(text).not.toContain('type="application/json"')
    }
  })

  test('#710 currency formatting consistently prints 2 decimals for fractional amounts ($107.60, $11.70)', () => {
    expect(formatUsdCents(10760)).toBe('$107.60')
    expect(formatUsdCents(1170)).toBe('$11.70')
    expect(formatUsdCents(320)).toBe('$3.20')
    expect(formatUsdCents(200)).toBe('$2')
    expect(formatUsdCents(0)).toBe('$0')
  })

  test('#714 compute-first sorting places running servers above buckets and firewalls', () => {
    const sample = [
      { id: '1', kind: 'bucket', status: 'running', name: 'aaa-bucket' },
      { id: '2', kind: 'firewall', status: 'running', name: 'bbb-fw' },
      { id: '3', kind: 'compute', status: 'stopped', name: 'stopped-box' },
      { id: '4', kind: 'compute', status: 'running', name: 'live-app' },
      { id: '5', kind: 'database', status: 'running', name: 'pg-main' },
    ] as FleetResource[]
    const sorted = sortResourcesComputeFirst(sample)
    expect(sorted.map(r => r.name)).toEqual(['live-app', 'stopped-box', 'pg-main', 'bbb-fw', 'aaa-bucket'])
  })

  test('#731 actionable remediationCli generates runnable AWS and GCP CLI fix commands', () => {
    const awsCmd = buildLiveRemediationCli({
      provider: 'aws',
      resourceName: 'hq-production-app-sg',
      title: 'Security group exposes port 22 to 0.0.0.0/0',
      description: 'hq-production-app-sg in us-east-1 allows unrestricted ingress',
    })
    expect(awsCmd).toContain('aws ec2 revoke-security-group-ingress')
    expect(awsCmd).toContain('--group-name hq-production-app-sg')
    expect(awsCmd).toContain('--port 22')

    const gcpCmd = buildLiveRemediationCli({
      provider: 'gcp',
      resourceName: 'default-allow-rdp',
      title: 'GCP firewall allows 0.0.0.0/0 on port 3389',
      accountLabel: 'gcp-statushq-probes',
    })
    expect(gcpCmd).toContain('gcloud compute firewall-rules update default-allow-rdp')
    expect(gcpCmd).toContain('--project=statushq-probes')
  })

  test('#709 & #762-#763 map decluttering and local cloud discovery/selection persistence work cleanly', async () => {
    const snap = await getFleetSnapshot()
    const svg = renderFleetWorldMap(snap)
    expect(svg).toContain('<svg')
    expect(svg).not.toContain('NaN')

    const saved = saveLocalCloudSelection('team-r7-test', {
      awsProfiles: ['stacks'],
      gcpProjects: ['statushq-probes', 'hq-training-511303'],
    })
    expect(saved.awsProfiles).toEqual(['stacks'])
    expect(saved.gcpProjects).toEqual(['statushq-probes', 'hq-training-511303'])

    // The host's logins are shown only to the teams it names.
    expect(getLocalCloudDiscoveryStatus('team-r7-test').selected.awsProfiles).toEqual([])
    process.env.INFRAHQ_HOST_CLOUD_TEAMS = 'team-default,team-r7-test'
    const status = getLocalCloudDiscoveryStatus('team-r7-test')
    delete process.env.INFRAHQ_HOST_CLOUD_TEAMS
    expect(status.selected.awsProfiles).toEqual(['stacks'])
    expect(status.selected.gcpProjects).toEqual(['statushq-probes', 'hq-training-511303'])
  })

  test('new minimalist logo SVG, 1024px macOS icon, debugbar opt-in config, and EC2/GCE cost estimates', () => {
    expect(existsSync(join(ROOT, 'resources/desktop/icon.png'))).toBe(true)
    expect(existsSync(join(ROOT, 'public/assets/images/app-icon.png'))).toBe(true)
    expect(existsSync(join(ROOT, 'config/debugbar.ts'))).toBe(true)

    const logoStx = readFileSync(join(ROOT, 'resources/components/Logo.stx'), 'utf8')
    expect(logoStx).toContain('<svg')
    expect(logoStx).toContain('#F59E0B')

    const badgeStx = readFileSync(join(ROOT, 'resources/components/ProviderBadge.stx'), 'utf8')
    expect(badgeStx).toContain('whitespace-nowrap')
    expect(badgeStx).toContain("gcp: 'GCP'")

    expect(estimateInstanceMonthlyCents('aws', 'r8g.xlarge', 'running')).toBe(18400)
    expect(estimateInstanceMonthlyCents('gcp', 'e2-micro', 'running')).toBe(611)
    expect(estimateInstanceMonthlyCents('aws', 'c6a.2xlarge', 'stopped')).toBe(0)
  })
})
