import type { DesktopConfig } from '@stacksjs/types'
import process from 'node:process'

const envVars = typeof Bun !== 'undefined' ? Bun.env : process.env

/**
 * InfraHQ native macOS desktop application (Craft AppKit + STX).
 * Pure native AppKit host (zero WebView) with embedded local agent and
 * automatic ~/.aws, ~/.config/gcloud, and Hetzner profile discovery.
 */
export default {
  macos: {
    appName: 'InfraHQ',
    bundleId: 'org.infrahq.app',
    teamId: envVars.APPLE_TEAM_ID || '3JJRNQW6B7',
    version: (envVars.MACOS_APP_VERSION || '1.0.0').replace(/-.*$/, ''),
    buildNumber: envVars.APPLE_BUILD_NUMBER || '1',
    minimumSystemVersion: '13.0',
    category: 'public.app-category.developer-tools',
    url: envVars.INFRAHQ_URL || 'https://infrahq.org',
    agent: true,
    nativeScreens: ['Main'],
    urlSchemes: ['infrahq'],
    window: {
      width: 1260,
      height: 800,
      minWidth: 920,
      minHeight: 580,
      titlebarStyle: 'transparent',
      trafficLights: [16, 16],
    },
    icon: 'resources/desktop/icon.png',
    sandbox: true,
  },
} satisfies DesktopConfig
