import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()

describe('Round 9: Zero-CLS Architecture, Native macOS AppKit & Mobile Polish (#826-#877)', () => {
  test('#826-#831 head & dashboard layout eliminate first-paint native chrome, sidebar collapse, font & pill CLS', () => {
    const head = readFileSync(join(ROOT, 'resources/partials/head.stx'), 'utf8')
    expect(head).toContain('rel="preload" href="/assets/fonts/geist/geist-latin.woff2"')
    expect(head).toContain('ihq-native')
    expect(head).toContain('ihq-sidebar-collapsed')
    expect(head).toContain('ihq-theme')

    const tokens = readFileSync(join(ROOT, 'resources/assets/styles/tokens.css'), 'utf8')
    expect(tokens).toContain('scrollbar-gutter: stable')
    expect(tokens).toContain('overscroll-behavior-y: none')
    expect(tokens).toContain('Geist Fallback')

    const layout = readFileSync(join(ROOT, 'resources/views/layouts/dashboard.stx'), 'utf8')
    expect(layout).toContain('id="ihq-layout-seed"')
    expect(layout).toContain('ihq-native-spacer')
    expect(layout).toContain('html.ihq-ready .ihq-sidebar')
    expect(layout).toContain('ihq:toast')
    expect(layout).toContain('h-[48px]')
  })

  test('#832-#837 Overview, Spend & Posture use SSR seeds, table-fixed, pre-hidden overflow rows, and SVG aspect ratios', () => {
    const idx = readFileSync(join(ROOT, 'resources/views/dashboard/index.stx'), 'utf8')
    expect(idx).toContain('id="ihq-overview-seed"')
    expect(idx).toContain('table-fixed')
    expect(idx).toContain('@if(idx >= 8) style="display: none" @endif')
    expect(idx).toContain('aspect-[960/352]')
    expect(idx).toContain('aspect-[720/230]')
    expect(idx).toContain('aspect-[720/220]')
    expect(idx).toContain('opacity-0 group-hover:opacity-100')

    const spend = readFileSync(join(ROOT, 'resources/views/dashboard/spend.stx'), 'utf8')
    expect(spend).toContain('id="ihq-spend-seed"')
    expect(spend).not.toContain('state(808)')
    expect(spend).toContain('ihq:toast')

    const posture = readFileSync(join(ROOT, 'resources/views/dashboard/posture.stx'), 'utf8')
    expect(posture).toContain('id="ihq-posture-seed"')
    expect(posture).not.toContain('state(100)')
    expect(posture).toContain('ihq:toast')
  })

  test('#843-#857 Craft native macOS desktop Main, Settings & TrayPopover eliminate in-flow jumps and wire Ops & persistence', () => {
    const main = readFileSync(join(ROOT, 'resources/native/desktop/Main.stx'), 'utf8')
    expect(main).toContain('w-[224px]')
    expect(main).toContain("activeSection() === 'ops'")
    expect(main).toContain("id: 'nav-ops'")
    expect(main).toContain('absolute left-[12px] top-[88px]')
    expect(main).toContain('absolute bottom-[16px] right-[20px]')
    expect(main).toContain("keptState<NativeFleetResource[]>('ihq.desktop.resources'")
    expect(main).not.toContain('?? 80800')

    const settings = readFileSync(join(ROOT, 'resources/native/desktop/Settings.stx'), 'utf8')
    expect(settings).toContain('activePillStyle(')
    expect(settings).toContain('setPreferredEditor(')
    expect(settings).toContain('setBiometricsEnabled(')
    expect(settings).toContain('setSelfTelemetryEnabled(')
    expect(settings).toContain('scanLocalDiscovery(')

    const tray = readFileSync(join(ROOT, 'resources/native/desktop/TrayPopover.stx'), 'utf8')
    expect(tray).toContain('<View')
    expect(tray).toContain('<Pressable')
    expect(tray).toContain('h-[18px]')
    expect(tray).not.toContain('<view ')
  })

  test('#858-#875 Native mobile screens & components eliminate layout shift, remove mock sparkline, and unify Settings header', () => {
    const fleet = readFileSync(join(ROOT, 'resources/native/mobile/Fleet.stx'), 'utf8')
    expect(fleet).toContain('h-[76px]')
    expect(fleet).toContain('w-[78px]')
    expect(fleet).toContain('absolute bottom-4 left-4 right-4')
    expect(fleet).toContain('absolute left-4 right-4 top-[72px]')
    expect(fleet).toContain('updateMobileTabBadges(')

    const spend = readFileSync(join(ROOT, 'resources/native/mobile/Spend.stx'), 'utf8')
    expect(spend).toContain('dailyBurnPoints')
    expect(spend).not.toContain('[22, 24, 23, 28, 26, 25, 27]')

    const settings = readFileSync(join(ROOT, 'resources/native/mobile/Settings.stx'), 'utf8')
    expect(settings).toContain('bg-gradient-to-br from-[#0C0B0A]')
    expect(settings).toContain('chooseThemeMode(')
    expect(settings).toContain('chooseLockTimeout(')
    expect(settings).toContain('flushQueuedOfflineActions')
    expect(settings).toContain('absolute bottom-4 left-4 right-4')

    const badge = readFileSync(join(ROOT, 'resources/components/InfraStatusBadge.stx'), 'utf8')
    expect(badge).toContain('min-w-[58px]')

    const logViewer = readFileSync(join(ROOT, 'resources/components/InfraLogViewer.stx'), 'utf8')
    expect(logViewer).toContain('min-h-[76px]')
    expect(logViewer).toContain('w-[74px]')
  })
})
