import type { MobileConfig } from '@stacksjs/types'
import process from 'node:process'

const envVars = typeof Bun !== 'undefined' ? Bun.env : process.env
const mobileUrl = (envVars.MOBILE_URL || '').trim() || 'https://infrahq.org'

const nativeScreens = {
  '/': 'Fleet',
  '/deployments': 'Deployments',
  '/ops': 'Ops',
  '/spend': 'Spend',
  '/settings': 'Settings',
} as const

const tabs = [
  { id: '/', title: 'Fleet', symbol: 'server.rack' },
  { id: '/deployments', title: 'Deploys', symbol: 'shippingbox.fill' },
  { id: '/ops', title: 'Ops & HQ', symbol: 'bolt.shield.fill' },
  { id: '/spend', title: 'Spend', symbol: 'chart.bar.fill' },
  { id: '/settings', title: 'Settings', symbol: 'gearshape.fill' },
]

export default {
  ios: {
    appName: 'InfraHQ',
    bundleId: envVars.IOS_BUNDLE_ID || 'org.infrahq.app',
    version: (envVars.IOS_APP_VERSION || '1.0.0').replace(/-.*$/, ''),
    buildNumber: envVars.IOS_BUILD_NUMBER || '2',
    deploymentTarget: '16.0',
    teamId: envVars.APPLE_TEAM_ID || '3JJRNQW6B7',
    testFlightGroups: ['Team'],
    renderer: 'native',
    nativeScreensDir: 'resources/native/mobile',
    nativeScreens,
    tabs,
    url: mobileUrl,
    appearance: 'system',
    darkMode: true,
    backgroundColor: '#faf9f7',
    backgroundColorDark: '#0c0b0a',
    tintColor: '#D97706',
    appIcon: 'resources/desktop/icon.png',
    splash: {
      accent: '#D97706',
      size: 96,
      shape: 'rounded',
    },
    orientations: ['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right'],
    urlSchemes: ['infrahq'],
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
    capabilities: {
      haptics: true,
      share: true,
      secureStorage: true,
      clipboard: true,
      deepLinks: true,
      biometric: true,
      pushNotifications: true,
    },
  },
  android: {
    appName: 'InfraHQ',
    packageName: envVars.ANDROID_PACKAGE_NAME || 'org.infrahq.app',
    version: (envVars.ANDROID_APP_VERSION || '1.0.0').replace(/-.*$/, ''),
    versionCode: Number(envVars.ANDROID_VERSION_CODE || '2') || 2,
    minSdk: 26,
    targetSdk: 35,
    renderer: 'native',
    nativeScreensDir: 'resources/native/mobile',
    nativeScreens,
    tabs,
    url: mobileUrl,
    appearance: 'system',
    darkMode: true,
    backgroundColor: '#faf9f7',
    backgroundColorDark: '#0c0b0a',
    appIcon: 'resources/desktop/icon.png',
    splash: {
      accent: '#D97706',
      size: 96,
      shape: 'rounded',
    },
    urlSchemes: ['infrahq'],
    capabilities: {
      haptics: true,
      share: true,
      secureStorage: true,
      clipboard: true,
      deepLinks: true,
      biometric: true,
      pushNotifications: true,
    },
  },
} satisfies MobileConfig
