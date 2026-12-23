import type { DesktopConfig } from '@stacksjs/types'
import process from 'node:process'

const envVars = typeof Bun !== 'undefined' ? Bun.env : process.env

/**
 * InfraHQ native desktop application (Craft + STX, matching bughq HQ standard).
 *
 * - `macos`: Pure native Craft AppKit host (`resources/native/desktop/Main.stx` + `Settings.stx`)
 *   for Mac App Store, TestFlight, and direct notarized DMG distribution (`org.infrahq.app`).
 * - `webview`: Cross-platform Craft webview agent for Linux & Pantry distribution.
 */
const config: DesktopConfig = {
  macos: {
    appName: 'InfraHQ',
    bundleId: 'org.infrahq.app',
    teamId: envVars.APPLE_TEAM_ID || '3JJRNQW6B7',
    version: (envVars.MACOS_APP_VERSION || '1.0.0').replace(/-.*$/, ''),
    buildNumber: envVars.APPLE_BUILD_NUMBER || '2',
    minimumSystemVersion: '13.0',
    category: 'public.app-category.developer-tools',
    url: envVars.INFRAHQ_URL || 'https://infrahq.org',
    nativeScreens: ['Main', 'Settings'],
    nativeScreensDir: 'resources/native/desktop',
    initialScreen: 'Main',
    ...(envVars.DESKTOP_DISTRIBUTION === 'app-store' || envVars.MACOS_NATIVE_AGENT === '0'
      ? {}
      : {
          agent: {
            entry: 'app/Desktop/NativeAgent.ts',
            appRoutes: false,
            port: 47907,
          },
        }),
    urlSchemes: ['infrahq'],
    ...(envVars.DESKTOP_UPDATE_PUBLIC_KEY
      ? {
          updates: {
            feedUrl: 'https://infrahq.org/api/updates',
            publicKeys: {
              main: envVars.DESKTOP_UPDATE_PUBLIC_KEY,
            },
            channel: 'stable',
            disk: 'local',
            checkEveryHours: 12,
          },
        }
      : {}),
    window: {
      width: 1260,
      height: 800,
      minWidth: 920,
      minHeight: 580,
      titlebarStyle: 'transparent',
      trafficLights: [16, 16],
    },
    icon: 'resources/desktop/icon.png',
    assets: { sidebar: 'resources/desktop/sidebar', 'launch-lockup.png': 'resources/desktop/launch-lockup.png' },
    sandbox: true,
    privacy: {
      tracking: false,
      collectedDataTypes: [],
      accessedApiTypes: [
        {
          type: 'NSPrivacyAccessedAPICategoryUserDefaults',
          reasons: ['CA92.1'],
        },
      ],
    },
  },
  webview: {
    appName: 'InfraHQ',
    appId: 'org.infrahq.desktop',
    version: '1.0.0',
    description: 'Multi-cloud deployments, BYOC servers, serverless control plane, FinOps, and security posture.',
    homepage: 'https://infrahq.org',
    icon: 'resources/desktop/icon.png',
    window: {
      title: 'InfraHQ',
      width: 1280,
      height: 820,
      titlebarHidden: true,
      arguments: [
        '--frame-autosave',
        'infrahq-main',
        '--persistent-storage',
        '--no-web-chrome-controls',
        '--web-sidebar-material',
        '--web-sidebar-width',
        '224',
      ],
    },
    agent: {
      entry: 'app/Desktop/Agent.ts',
      views: 'resources/desktop',
    },
    urlSchemes: ['infrahq'],
    macos: {
      bundleId: 'org.infrahq.desktop',
      minimumSystemVersion: '15.0',
      category: 'public.app-category.developer-tools',
    },
    linux: {
      categories: ['Development'],
    },
  },
}

export default config
