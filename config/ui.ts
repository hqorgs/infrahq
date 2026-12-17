import type { UiConfig } from '@stacksjs/types'
import app from './app'

export default {
  root: 'resources',
  stateDir: 'storage/framework/stx',
  inlineGeneratedCssBytes: 200_000,
  lazyIslandRuntime: true,
  deferScripts: true,
  componentsDir: 'components',
  plugins: ['@stacksjs/defaults/stx-components-plugin.ts'],
  layoutsDir: 'views/layouts',
  partialsDir: 'partials',
  defaultTitle: app.name || 'InfraHQ',
  defaultDescription: 'One fast UI to monitor AWS, Google Cloud, and Hetzner infrastructure, live telemetry, security posture, and monthly spend.',

  app: {
    colorMode: {
      storageKey: 'infrahq-color-mode',
      initialMode: 'auto',
      darkClass: 'dark',
      attribute: null,
    },
    head: {
      title: app.name || 'InfraHQ',
      link: [
        { rel: 'preload', href: '/assets/fonts/geist/geist-latin.woff2', as: 'font', type: 'font/woff2', crossorigin: 'anonymous' },
        { rel: 'stylesheet', href: '/assets/styles/tokens.css' },
        { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
      ],
    },
  },

  skipDefaultSeoTags: true,
} satisfies UiConfig
