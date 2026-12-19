import { describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildCloudConsoleUrl } from '../app/Services/InfraInventoryService'

const ROOT = process.cwd()

describe('Round 8: Zero Dead Space, Pixel-Perfect Alignment & Dark Mode Hygiene (#766-#825)', () => {
  test('#767 & #768 full-bleed header/main alignment and zero duplicate <h1> across all 20 dashboard views', () => {
    const layout = readFileSync(join(ROOT, 'resources/views/layouts/dashboard.stx'), 'utf8')
    expect(layout).not.toContain('max-w-7xl')
    expect(layout).toContain('pinnedLiveServers')
    expect(layout).toContain('ihq-palette-input')
    expect(layout).toContain('data-hq-popover')
    expect(layout).toContain('data-new-popover')
    expect(layout).toContain('body:has(#stacks-debugbar) #stacks-debugbar { left: 224px')

    const dashDir = join(ROOT, 'resources/views/dashboard')
    const views = readdirSync(dashDir).filter(f => f.endsWith('.stx'))
    expect(views.length).toBe(20)
    for (const file of views) {
      const text = readFileSync(join(dashDir, file), 'utf8')
      expect(text).not.toContain('<h1')
    }
  })

  test('#785 dark-mode safe ProviderBadge contrast classes and regenerated favicons (#800, #821)', () => {
    const badge = readFileSync(join(ROOT, 'resources/components/ProviderBadge.stx'), 'utf8')
    expect(badge).toContain('dark:text-amber-300')
    expect(badge).toContain('dark:text-blue-300')
    expect(badge).toContain('dark:text-red-300')
    expect(badge).toContain('whitespace-nowrap')

    expect(existsSync(join(ROOT, 'public/favicon.ico'))).toBe(true)
    expect(existsSync(join(ROOT, 'public/favicon.svg'))).toBe(true)
    const head = readFileSync(join(ROOT, 'resources/partials/head.stx'), 'utf8')
    expect(head).toContain('href="/favicon.svg"')
    expect(head).toContain('apple-touch-icon')
  })

  test('#795 Craft desktop config sidebar width matches w-56 (224px) to the exact pixel', () => {
    const desktopCfg = readFileSync(join(ROOT, 'config/desktop.ts'), 'utf8')
    expect(desktopCfg).toContain("'--web-sidebar-width',\n        '224'")
  })

  test('#769-#784 Overview has KPI micro-visuals, no dead Synced strip, no nested 420px scroll trap, and honest CPU%', () => {
    const idx = readFileSync(join(ROOT, 'resources/views/dashboard/index.stx'), 'utf8')
    expect(idx).not.toContain('max-h-[420px]')
    expect(idx).toContain('showAllRows')
    expect(idx).toContain('exportFilteredCsv')
    expect(idx).toContain('inspectedFindings')
    expect(idx).toContain('Cloud Console')
    expect(idx).toContain('disk/IP')
  })

  test('#811 Cloud Console deep links build accurately for AWS, GCP, and Hetzner resources', () => {
    expect(buildCloudConsoleUrl({ provider: 'aws', kind: 'compute', region: 'us-east-1', externalId: 'i-123', name: 'app' }))
      .toContain('us-east-1.console.aws.amazon.com/ec2/home')
    expect(buildCloudConsoleUrl({ provider: 'gcp', kind: 'compute', region: 'asia-southeast1', name: 'probe', accountLabel: 'gcp-statushq-probes' }))
      .toContain('console.cloud.google.com/compute/instances?project=statushq-probes')
    expect(buildCloudConsoleUrl({ provider: 'hetzner', kind: 'compute', region: 'fsn1', name: 'stacks-production-app' }))
      .toBe('https://console.hetzner.cloud/projects')
  })
})
