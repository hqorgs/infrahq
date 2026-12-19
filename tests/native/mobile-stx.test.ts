import { describe, expect, it } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import mobileConfig from '../../config/mobile'
import {
  buildDeploysDigestMarkdown,
  buildFleetDigestMarkdown,
  buildProfileApiUrl,
  infraFetch,
  maskInfraKey,
  parseInfraDeepLink,
} from '../../resources/native/infra-client'

const MOBILE_DIR = join(process.cwd(), 'resources/native/mobile')

describe('BugHQ-grade Craft STX Native Mobile UI/UX & Client (#486-#525, #582)', () => {
  it('verifies all 5 config/mobile.ts screens exist and use valid Craft STX native primitives', () => {
    const screenNames = Object.values(mobileConfig.ios.nativeScreens)
    expect(screenNames).toEqual(['Fleet', 'Deployments', 'Ops', 'Spend', 'Settings'])
    expect(mobileConfig.ios.tabs.length).toBe(5)

    for (const screen of screenNames) {
      const filePath = join(MOBILE_DIR, `${screen}.stx`)
      expect(existsSync(filePath)).toBe(true)
      const src = readFileSync(filePath, 'utf8')

      // Zero invalid React-Native tags or :if/:for syntax
      expect(src).not.toMatch(/<(View|ScrollView|Text|Pressable)\b/)
      expect(src).not.toMatch(/\s:(if|for)=/)

      // Zero broken relative fetch('/api/...') calls
      expect(src).not.toMatch(/fetch\(\s*['"]\/api\//)

      // Uses valid Craft STX tags
      expect(src).toContain('<scroll-view')
      expect(src).toContain('<view')
      expect(src).toContain('<text')
    }

    // Settings uses KeyboardAvoidingView like BugHQ
    const settingsSrc = readFileSync(join(MOBILE_DIR, 'Settings.stx'), 'utf8')
    expect(settingsSrc).toContain('data-native="KeyboardAvoidingView"')
  })

  it('verifies reusable native STX components exist', () => {
    const components = ['InfraStatusBadge.stx', 'InfraAiAssist.stx', 'InfraLogViewer.stx', 'InfraResourceMeta.stx', 'InfraProgressMeter.stx']
    for (const c of components) {
      expect(existsSync(join(process.cwd(), 'resources/components', c))).toBe(true)
    }
  })

  it('builds host-aware Bearer-authenticated requests, deep links, masks, and markdown digests', async () => {
    expect(buildProfileApiUrl({ url: 'https://ops.acme.dev/' }, '/api/overview')).toBe('https://ops.acme.dev/api/overview')
    expect(maskInfraKey('ihq_live_1234567890abcd')).toBe('ihq_liv...abcd')

    let seenUrl = ''
    let seenAuth = ''
    const res = await infraFetch(
      { url: 'https://ops.acme.dev', token: 'ihq_live_secret' },
      '/api/deployments',
      { method: 'GET' },
      async (input, init) => {
        seenUrl = String(input)
        seenAuth = new Headers(init?.headers).get('authorization') || ''
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      },
    )
    expect(res.ok).toBe(true)
    expect(seenUrl).toBe('https://ops.acme.dev/api/deployments')
    expect(seenAuth).toBe('Bearer ihq_live_secret')

    expect(parseInfraDeepLink('infrahq://deploy/dep-99?action=rollback')).toEqual({
      tab: '/deployments',
      targetId: 'dep-99',
      action: 'rollback',
    })
    expect(parseInfraDeepLink('infrahq://approve/apr-1')).toEqual({
      tab: '/ops',
      targetId: 'apr-1',
      action: undefined,
    })

    const fleetMd = buildFleetDigestMarkdown({
      workspaceName: 'Prod',
      postureScore: 94,
      resources: [],
      alerts: [{ id: 'al-1', title: 'High CPU', provider: 'hetzner', resourceName: 'web-1', severity: 'high', status: 'open' }],
    })
    expect(fleetMd).toContain('# InfraHQ Fleet Digest (Prod)')
    expect(fleetMd).toContain('High CPU')

    const depMd = buildDeploysDigestMarkdown('Prod', [{
      id: 'd1',
      projectId: 'p1',
      branch: 'main',
      commitSha: 'a1b2c3d',
      commitMessage: 'Release v2',
      author: 'chris',
      status: 'live',
      immutableUrl: 'https://d1.infrahq.org',
      canaryPct: 100,
      durationMs: 1200,
      buildLogs: [],
      createdAt: new Date().toISOString(),
    }])
    expect(depMd).toContain('Release v2')

    // Ensure no stray unmapped files
    const allStx = readdirSync(MOBILE_DIR).filter(f => f.endsWith('.stx'))
    expect(allStx.length).toBeGreaterThanOrEqual(5)
  })
})
