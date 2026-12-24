import type { CloudConfig } from '@stacksjs/types'
import type { CloudConfig as TsCloudConfig } from '@stacksjs/ts-cloud'
import { env } from '@stacksjs/env'

const APP_SLUG = 'infrahq'
const APP_DOMAIN = env.APP_DOMAIN || 'infrahq.org'
const DATA_DIR = `/var/lib/${APP_SLUG}`

// ProjectsHQ already uses 3570 and 3578 on the shared HQ host.
const WEB_PORT = 3590
const API_PORT = 3598
const publicOnly = process.env.HQ_PUBLIC_SITE_ONLY === '1'

// Buddy owns migrateOnDeploy. This server needs no database or app secrets.
const publicRuntime = { scheduler: false, inheritEnv: false, migrateOnDeploy: false } as const

export const tsCloud: TsCloudConfig = {
  project: {
    name: APP_SLUG,
    slug: APP_SLUG,
    region: 'us-east-1',
  },

  stateDir: 'storage/cloud',

  cloud: {
    provider: 'ssh',
    attachTo: 'hq',
  },

  ssh: {
    hosts: [{ host: env.TS_CLOUD_SSH_HOST || '184.197.11.148', user: 'ubuntu' }],
    hostKey: 'accept-new',
    sudo: true,
  },

  mode: 'server',

  environments: {
    production: {
      type: 'production',
      deployBranch: 'main',
      region: 'us-east-1',
      variables: {
        APP_ENV: 'production',
        NODE_ENV: 'production',
        LOG_LEVEL: 'info',
        DB_CONNECTION: 'postgres',
      },
    },
  },

  infrastructure: {
    dns: {
      provider: 'cloudflare',
      domain: 'infrahq.org',
    },

    compute: {
      instances: 1,
      size: 'small',
      disk: {
        size: 20,
        type: 'ssd',
        encrypted: true,
      },
      webServer: 'rpx',
      proxy: {
        engine: 'rpx',
        onDemandTls: true,
      },
    },
  },

  // Deploy only the public build until the hosted workspace is ready.
  sites: publicOnly ? {
    main: {
      root: 'storage/framework/runtime/public-release',
      domain: APP_DOMAIN,
      start: 'bun --smol serve-public.ts',
      port: WEB_PORT,
      ...publicRuntime,
      // serve-public.ts boots no framework: it serves none of its routes and
      // dispatches no jobs, so this site needs no queue worker. Saying so is
      // what tells the deploy not to ask for one.
      env: { PORT: String(WEB_PORT), API_URL: `https://${APP_DOMAIN}`, STACKS_DEFAULT_ROUTES: 'none' },
      memoryHigh: '64M',
      memoryMax: '128M',
    },
    wwwMain: {
      domain: `www.${APP_DOMAIN}`,
      redirect: `https://${APP_DOMAIN}`,
    },
  } : {
    main: {
      root: '.',
      path: '/',
      domain: APP_DOMAIN,
      start: 'bun --smol node_modules/@stacksjs/buddy/dist/serve-entry.js',
      port: WEB_PORT,
      // The default ceiling for a scheduler is 2G. This one runs InfraHQ's
      // polling in process, like the API it sits beside, so it gets the same
      // order of ceiling rather than one sized for a process nobody measured.
      scheduler: { memoryHigh: '512M', memoryMax: '1G' },
      // In production the framework queues what it dispatches (password reset
      // and other auth mail included) to the `jobs` table. This worker runs it,
      // with a ceiling sized for sending mail rather than the 2G default.
      queues: [{ connection: 'database', queue: 'emails,default', memoryHigh: '384M', memoryMax: '768M' }],
      memoryHigh: '256M',
      memoryMax: '512M',
      preStart: [
        'bun install --frozen-lockfile',
        `mkdir -p ${DATA_DIR}/db-snapshot`,
        'bun node_modules/@stacksjs/buddy/dist/cli.js migrate',
        // Creates the framework's queue tables if they are missing. Idempotent.
        'bun node_modules/@stacksjs/buddy/dist/cli.js queue:table',
      ],
      env: {
        HOST: '127.0.0.1',
        APP_ENV: 'production',
        NODE_ENV: 'production',
        APP_NAME: 'InfraHQ',
        APP_URL: APP_DOMAIN,
        APP_KEY: env.APP_KEY || '',
        PORT_API: String(API_PORT),
        API_URL: `http://127.0.0.1:${API_PORT}`,
        STACKS_DEFAULT_ROUTES: 'auth',
        DB_CONNECTION: 'postgres',
        DB_HOST: '127.0.0.1',
        DB_PORT: '5432',
        DB_DATABASE: APP_SLUG,
        DB_USERNAME: APP_SLUG,
        DB_SNAPSHOT_PATH: `${DATA_DIR}/db-snapshot`,
      },
    },

    wwwMain: {
      domain: `www.${APP_DOMAIN}`,
      redirect: `https://${APP_DOMAIN}`,
    },

    api: {
      root: '.',
      start: 'bun --smol node_modules/@stacksjs/actions/dist/serve/api.js',
      port: API_PORT,
      memoryHigh: '192M',
      memoryMax: '384M',
      preStart: ['bun install --frozen-lockfile'],
      env: {
        HOST: '127.0.0.1',
        APP_ENV: 'production',
        NODE_ENV: 'production',
        APP_NAME: 'InfraHQ',
        APP_URL: APP_DOMAIN,
        APP_KEY: env.APP_KEY || '',
        STACKS_DEFAULT_ROUTES: 'auth',
        DB_CONNECTION: 'postgres',
        DB_HOST: '127.0.0.1',
        DB_PORT: '5432',
        DB_DATABASE: APP_SLUG,
        DB_USERNAME: APP_SLUG,
      },
    },
  },
}

const config: CloudConfig = {
  // These sit in .env.production for the release workflow. No server signs an app, so none of them gets these.
  deployOnlyEnv: [
    'APPLE_APPLICATION_CERTIFICATE',
    'APPLE_CERTIFICATE_PASSWORD',
    'APP_STORE_CONNECT_API_KEY_ID',
    'APP_STORE_CONNECT_API_ISSUER_ID',
    'APP_STORE_CONNECT_API_KEY',
  ],
}

export default config
