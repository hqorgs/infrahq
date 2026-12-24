/**
 * Pantry-native framework optimization engine for Laravel, WordPress, Ruby on Rails, and Stacks.
 *
 * Uses authentic `~/Code/pantry` (`https://pantry.dev`) CLI commands, catalog package names
 * (`php`, `composer`, `ruby-lang`, `rubygems`, `bun`, `node`, `postgresql`, `mysql`, `MariaDB`,
 * `redis`, `valkey`, `sqlite3`, `nginx`, `caddy`, `imagemagick`, `meilisearch`, `mailpit`,
 * `wireguard-tools`), `pantry start/enable/restart/status/logs` service control, and `deps.yaml`
 * project manifests for zero-conflict, reproducible server setups and zero-downtime deployments.
 */

export type OptimizedFramework =
  | 'laravel'
  | 'wordpress'
  | 'rails'
  | 'stacks'
  | 'nextjs'
  | 'nuxt'
  | 'astro'
  | 'django'
  | 'fastapi'
  | 'go'
  | 'rust'
  | 'phoenix'

export interface PantryDaemonPreset {
  name: string
  command: string
  memoryHighMb: number
  memoryMaxMb: number
  description: string
}

export interface PantryCronPreset {
  name: string
  schedule: string
  command: string
  description: string
}

export interface PantryStackProfile {
  framework: OptimizedFramework
  label: string
  tagline: string
  replaces: string[]
  pantryPackages: string[]
  pantryServices: string[]
  recommendedDb: 'postgres' | 'mysql' | 'sqlite'
  recommendedCache: 'redis' | 'valkey' | 'none'
  proxyEngine: 'rpx' | 'nginx' | 'caddy'
  defaultPort: number
  installCommand: string
  buildCommand: string
  outputDir: string
  tuningHighlights: string[]
  securityHardening: string[]
  daemons: PantryDaemonPreset[]
  crons: PantryCronPreset[]
}

export interface GenerateDepsYamlInput {
  framework: OptimizedFramework
  domain?: string
  runtimeVersion?: string
  database?: 'postgres' | 'mysql' | 'mariadb' | 'sqlite'
  cache?: 'redis' | 'valkey' | 'none'
  proxy?: 'nginx' | 'caddy' | 'rpx'
  includeSearch?: boolean
  includeMailpit?: boolean
  enableOctane?: boolean
  enableReverb?: boolean
  enableWooCommerce?: boolean
  enableSidekiq?: boolean
}

export const PANTRY_BOOTSTRAP_SCRIPT = [
  'export PANTRY_INSTALL_DIR=/usr/local/bin',
  'if ! command -v pantry >/dev/null 2>&1; then',
  '  curl -fsSL https://pantry.dev | bash',
  'fi',
  'pantry bootstrap --skip-shell-integration',
].join('\n')

export const PANTRY_STACK_PROFILES: Record<OptimizedFramework, PantryStackProfile> = {
  laravel: {
    framework: 'laravel',
    label: 'Laravel (Pantry PHP 8.4 + Horizon + Octane)',
    tagline: 'Zero-downtime atomic releases with Pantry PHP 8.4, Composer, OPcache JIT, Horizon queues, Reverb WebSockets, and automated Artisan scheduler.',
    replaces: ['Laravel Forge', 'Laravel Vapor', 'Laravel Cloud'],
    pantryPackages: ['php@8.4', 'composer@2.8', 'bun@1.3', 'postgresql@17', 'redis@8', 'nginx'],
    pantryServices: ['php-fpm', 'postgres', 'redis', 'nginx'],
    recommendedDb: 'postgres',
    recommendedCache: 'redis',
    proxyEngine: 'nginx',
    defaultPort: 9074,
    installCommand: 'pantry install && composer install --no-dev --prefer-dist --optimize-autoloader --no-interaction && bun install --frozen-lockfile',
    buildCommand: 'bun run build && php artisan optimize',
    outputDir: 'public/build',
    tuningHighlights: [
      'PHP 8.4 OPcache JIT tracing enabled with validate_timestamps=0 in production',
      'Pantry-managed php-fpm (port 9074), postgres, and redis with systemd health checks',
      'Atomic config:cache, route:cache, view:cache, and event:cache during release cutover',
      'Graceful Horizon termination (horizon:terminate) and Octane worker reload on deploy',
    ],
    securityHardening: [
      'Deny public access to .env, storage/, vendor/, and bootstrap/cache/',
      'Strict TLS 1.3 + HSTS preload + rate-limiting on /login, /register, and /api',
      'Non-root deploy user with private WireGuard mesh DB binding (no public 5432/6379)',
    ],
    daemons: [
      {
        name: 'laravel-horizon',
        command: 'php artisan horizon',
        memoryHighMb: 512,
        memoryMaxMb: 768,
        description: 'Supervises Redis-backed Laravel Horizon queue workers with graceful SIGTERM drain.',
      },
      {
        name: 'laravel-reverb',
        command: 'php artisan reverb:start --host=127.0.0.1 --port=8080',
        memoryHighMb: 256,
        memoryMaxMb: 512,
        description: 'First-party high-throughput WebSocket server behind RPX/Nginx TLS.',
      },
      {
        name: 'laravel-pulse',
        command: 'php artisan pulse:check',
        memoryHighMb: 128,
        memoryMaxMb: 256,
        description: 'Streams host CPU, memory, and queue telemetry into Laravel Pulse.',
      },
    ],
    crons: [
      {
        name: 'laravel-scheduler',
        schedule: '* * * * *',
        command: 'php artisan schedule:run >> /dev/null 2>&1',
        description: 'Runs Laravel scheduled tasks every minute without overlapping.',
      },
      {
        name: 'laravel-horizon-snapshot',
        schedule: '*/5 * * * *',
        command: 'php artisan horizon:snapshot >> /dev/null 2>&1',
        description: 'Captures Horizon throughput metrics every 5 minutes.',
      },
    ],
  },
  wordpress: {
    framework: 'wordpress',
    label: 'WordPress High-Speed (Pantry PHP 8.3 + Redis + WP-CLI)',
    tagline: 'WP Engine-grade FastCGI page cache, Redis Object Cache, real system cron (DISABLE_WP_CRON), WP-CLI automation, and strict XML-RPC/uploads hardening.',
    replaces: ['WP Engine', 'Kinsta', 'SpinupWP', 'GridPane'],
    pantryPackages: ['php@8.3', 'composer@2.8', 'mysql@8.4', 'redis@8', 'nginx', 'imagemagick'],
    pantryServices: ['php-fpm', 'mysql', 'redis', 'nginx'],
    recommendedDb: 'mysql',
    recommendedCache: 'redis',
    proxyEngine: 'nginx',
    defaultPort: 9074,
    installCommand: 'pantry install && (test -f composer.json && composer install --no-dev --optimize-autoloader --no-interaction || true)',
    buildCommand: 'wp core verify-checksums --allow-root || true',
    outputDir: 'web',
    tuningHighlights: [
      'Nginx FastCGI micro-caching with automatic WooCommerce cart and logged-in cookie bypass',
      'Pantry-managed Redis Object Cache enabled automatically via wp redis enable',
      'ImageMagick via Pantry for crisp WebP/AVIF media thumbnails and responsive srcset',
      'DISABLE_WP_CRON=true paired with real 5-minute system cron so page loads never block',
    ],
    securityHardening: [
      'Block xmlrpc.php, wp-config.php, readme.html, and license.txt at the Nginx edge',
      'Disable PHP script execution inside wp-content/uploads/ and wp-includes/',
      'Per-project isolated Pantry MySQL data directory and socket with zero public port 3306',
    ],
    daemons: [
      {
        name: 'wp-action-scheduler',
        command: 'wp action-scheduler run --batches=0',
        memoryHighMb: 256,
        memoryMaxMb: 512,
        description: 'Background WooCommerce / Action Scheduler runner keeping checkout latency sub-100ms.',
      },
    ],
    crons: [
      {
        name: 'wp-real-cron',
        schedule: '*/5 * * * *',
        command: 'wp cron event run --due-now >> /var/log/infrahq/wp-cron.log 2>&1',
        description: 'Replaces pseudo wp-cron.php traffic hits with deterministic system cron execution.',
      },
      {
        name: 'wp-db-optimize',
        schedule: '0 4 * * 0',
        command: 'wp db optimize >> /var/log/infrahq/wp-db.log 2>&1',
        description: 'Weekly MySQL table optimization and transient cleanup.',
      },
    ],
  },
  rails: {
    framework: 'rails',
    label: 'Ruby on Rails 8 (Pantry Ruby 3.4 + YJIT + Puma + Solid Queue)',
    tagline: 'Kamal-free native server deploys powered by Pantry Ruby 3.4 with YJIT enabled, Bootsnap precompile, phased Puma restarts, and Solid Queue/Sidekiq workers.',
    replaces: ['Heroku', 'Render', 'Fly.io', 'Hatchbox'],
    pantryPackages: ['ruby-lang@3.4', 'rubygems', 'postgresql@17', 'redis@8', 'bun@1.3', 'nginx', 'imagemagick'],
    pantryServices: ['postgres', 'redis', 'nginx'],
    recommendedDb: 'postgres',
    recommendedCache: 'redis',
    proxyEngine: 'rpx',
    defaultPort: 3000,
    installCommand: 'pantry install && bundle config set --local deployment true && bundle config set --local without "development test" && bundle install --jobs 4 --retry 3',
    buildCommand: 'RUBY_YJIT_ENABLE=1 RAILS_ENV=production SECRET_KEY_BASE_DUMMY=1 bundle exec bootsnap precompile --gemfile app/ lib/ && RAILS_ENV=production SECRET_KEY_BASE_DUMMY=1 bin/rails assets:precompile',
    outputDir: 'public/assets',
    tuningHighlights: [
      'RUBY_YJIT_ENABLE=1 + MALLOC_ARENA_MAX=2 tuned for high throughput and low RSS memory',
      'Bootsnap bytecode cache precompiled during release build for sub-second worker boot',
      'Supports Rails 8 Solid Trifecta (Solid Queue, Solid Cache, Solid Cable) or Redis + Sidekiq',
      'Zero-downtime Puma phased restart (SIGUSR1) + Thruster HTTP/2 asset acceleration',
    ],
    securityHardening: [
      'Encrypted Rails master.key stored in shared/config/master.key with 0600 permissions',
      'Force SSL + HSTS preload + strict host authorization behind RPX/Nginx',
      'Isolated Pantry PostgreSQL cluster bound to loopback / WireGuard private mesh',
    ],
    daemons: [
      {
        name: 'rails-puma',
        command: 'RUBY_YJIT_ENABLE=1 MALLOC_ARENA_MAX=2 RAILS_ENV=production bundle exec puma -C config/puma.rb',
        memoryHighMb: 768,
        memoryMaxMb: 1280,
        description: 'Multi-worker Puma app server with YJIT and zero-downtime phased restarts.',
      },
      {
        name: 'rails-solid-queue',
        command: 'RUBY_YJIT_ENABLE=1 RAILS_ENV=production bin/jobs',
        memoryHighMb: 384,
        memoryMaxMb: 768,
        description: 'Rails 8 Solid Queue background job supervisor (zero Redis required when using PG/SQLite).',
      },
    ],
    crons: [
      {
        name: 'rails-solid-queue-prune',
        schedule: '0 3 * * *',
        command: 'RAILS_ENV=production bin/rails runner "SolidQueue::Job.clear_finished_in_batches" >> /dev/null 2>&1',
        description: 'Nightly cleanup of completed Solid Queue job records.',
      },
    ],
  },
  stacks: {
    framework: 'stacks',
    label: 'Stacks (Pantry Bun + SQLite/Postgres + RPX)',
    tagline: 'Full-stack TypeScript on Bun managed end-to-end via Pantry packages, RPX HTTP/3 TLS proxy, and Litestream continuous backup.',
    replaces: ['Vercel', 'Laravel Cloud', 'Railway'],
    pantryPackages: ['bun@1.3', 'sqlite3', 'redis@8'],
    pantryServices: ['redis'],
    recommendedDb: 'sqlite',
    recommendedCache: 'redis',
    proxyEngine: 'rpx',
    defaultPort: 3000,
    installCommand: 'pantry install && bun install --frozen-lockfile',
    buildCommand: 'bun run build',
    outputDir: 'dist',
    tuningHighlights: [
      'Native Bun runtime installed and version-pinned via Pantry deps.yaml',
      'RPX HTTP/3 reverse proxy with automatic Let\'s Encrypt TLS',
      'SQLite WAL + Litestream R2 replication or Pantry-managed PostgreSQL',
    ],
    securityHardening: [
      'Strict CSP + HSTS + zig-waf in-process request filtering',
      'Non-root execution with systemd cgroup memory caps',
    ],
    daemons: [
      {
        name: 'stacks-queue',
        command: 'bun --smol node_modules/@stacksjs/buddy/dist/cli.js queue:work',
        memoryHighMb: 256,
        memoryMaxMb: 512,
        description: 'Stacks background queue worker with graceful drain.',
      },
    ],
    crons: [
      {
        name: 'stacks-scheduler',
        schedule: '* * * * *',
        command: 'bun node_modules/@stacksjs/buddy/dist/cli.js schedule:run >> /dev/null 2>&1',
        description: 'Runs Stacks Scheduler tasks every minute.',
      },
    ],
  },
  nextjs: {
    framework: 'nextjs',
    label: 'Next.js (Bun / Node Standalone)',
    tagline: 'Standalone SSR + static asset CDN + zero-downtime ISR cache invalidation via Pantry.',
    replaces: ['Vercel Pro', 'Netlify'],
    pantryPackages: ['node', 'bun', 'valkey', 'caddy'],
    pantryServices: ['valkey', 'caddy'],
    recommendedDb: 'postgres',
    recommendedCache: 'valkey',
    proxyEngine: 'caddy',
    defaultPort: 3000,
    installCommand: 'bun install --frozen-lockfile',
    buildCommand: 'bun run build',
    outputDir: '.next/standalone',
    tuningHighlights: ['Standalone server.js trace output', 'Immutable /_next/static 1y CDN caching', 'Valkey ISR tag revalidation'],
    securityHardening: ['Strict CSP & HSTS headers', 'Non-root systemd DynamicUser'],
    daemons: [{ name: 'nextjs-ssr', command: 'PORT=3000 HOSTNAME=127.0.0.1 node .next/standalone/server.js', memoryHighMb: 768, memoryMaxMb: 1280, description: 'Next.js standalone SSR server' }],
    crons: [],
  },
  nuxt: {
    framework: 'nuxt',
    label: 'Nuxt / Nitro (Bun / Node)',
    tagline: 'Nitro universal SSR server with Valkey route cache and Caddy HTTP/3.',
    replaces: ['Vercel', 'NuxtHub'],
    pantryPackages: ['node', 'bun', 'valkey', 'caddy'],
    pantryServices: ['valkey', 'caddy'],
    recommendedDb: 'postgres',
    recommendedCache: 'valkey',
    proxyEngine: 'caddy',
    defaultPort: 3000,
    installCommand: 'bun install --frozen-lockfile',
    buildCommand: 'bun run build',
    outputDir: '.output',
    tuningHighlights: ['Nitro cluster preset', 'Brotli & Zstd asset compression'],
    securityHardening: ['Non-root systemd unit', 'Origin rate limiting'],
    daemons: [{ name: 'nuxt-nitro', command: 'NITRO_PORT=3000 bun .output/server/index.mjs', memoryHighMb: 512, memoryMaxMb: 1024, description: 'Nuxt Nitro server' }],
    crons: [],
  },
  astro: {
    framework: 'astro',
    label: 'Astro (Hybrid / Static + SSR)',
    tagline: 'Edge-cached static pages with optional Bun/Node SSR islands.',
    replaces: ['Netlify', 'Vercel', 'Cloudflare Pages'],
    pantryPackages: ['bun', 'caddy'],
    pantryServices: ['caddy'],
    recommendedDb: 'sqlite',
    recommendedCache: 'none',
    proxyEngine: 'caddy',
    defaultPort: 4321,
    installCommand: 'bun install --frozen-lockfile',
    buildCommand: 'bun run build',
    outputDir: 'dist',
    tuningHighlights: ['Zero-JS static islands', 'Caddy HTTP/3 static file server'],
    securityHardening: ['Immutable asset headers', 'Automated TLS'],
    daemons: [],
    crons: [],
  },
  django: {
    framework: 'django',
    label: 'Django (Python + uv + Gunicorn)',
    tagline: 'Fast uv virtualenvs, Gunicorn/Uvicorn workers, PostgreSQL 17, and Valkey.',
    replaces: ['Heroku', 'Render', 'Railway'],
    pantryPackages: ['python', 'uv', 'postgresql', 'valkey', 'caddy'],
    pantryServices: ['postgresql', 'valkey', 'caddy'],
    recommendedDb: 'postgres',
    recommendedCache: 'valkey',
    proxyEngine: 'caddy',
    defaultPort: 8000,
    installCommand: 'uv sync --frozen --no-dev',
    buildCommand: 'uv run python manage.py collectstatic --noinput',
    outputDir: 'staticfiles',
    tuningHighlights: ['uv deterministic lockfiles', 'Gunicorn gthread + preload_app', 'WhiteNoise/Caddy static serving'],
    securityHardening: ['SECURE_SSL_REDIRECT & HSTS', 'Isolated virtualenv'],
    daemons: [{ name: 'django-gunicorn', command: 'uv run gunicorn config.wsgi:application --bind 127.0.0.1:8000 --workers 4', memoryHighMb: 768, memoryMaxMb: 1280, description: 'Django Gunicorn application server' }],
    crons: [{ name: 'django-clearsessions', schedule: '0 3 * * *', command: 'uv run python manage.py clearsessions', description: 'Prune expired Django sessions' }],
  },
  fastapi: {
    framework: 'fastapi',
    label: 'FastAPI (Python + uv + Uvicorn)',
    tagline: 'Async ASGI Python APIs managed by uv and Pantry with zero-downtime reloads.',
    replaces: ['Render', 'Fly.io', 'Railway'],
    pantryPackages: ['python', 'uv', 'postgresql', 'valkey', 'caddy'],
    pantryServices: ['postgresql', 'valkey', 'caddy'],
    recommendedDb: 'postgres',
    recommendedCache: 'valkey',
    proxyEngine: 'caddy',
    defaultPort: 8000,
    installCommand: 'uv sync --frozen --no-dev',
    buildCommand: 'uv run python -m compileall -q app',
    outputDir: 'app',
    tuningHighlights: ['uvloop + httptools ASGI', 'Graceful SIGTERM worker drain'],
    securityHardening: ['ReadOnlyPaths systemd sandboxing', 'Per-route rate limiting'],
    daemons: [{ name: 'fastapi-uvicorn', command: 'uv run uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 4', memoryHighMb: 512, memoryMaxMb: 1024, description: 'FastAPI ASGI worker pool' }],
    crons: [],
  },
  go: {
    framework: 'go',
    label: 'Go (Static Binary + Pantry)',
    tagline: 'Single statically-linked Go binary with sub-50MB RAM footprint and Caddy HTTP/3.',
    replaces: ['Fly.io', 'Render', 'AWS ECS'],
    pantryPackages: ['go', 'postgresql', 'valkey', 'caddy'],
    pantryServices: ['caddy'],
    recommendedDb: 'postgres',
    recommendedCache: 'valkey',
    proxyEngine: 'caddy',
    defaultPort: 8080,
    installCommand: 'go mod download',
    buildCommand: 'CGO_ENABLED=0 go build -ldflags="-s -w" -o bin/server ./cmd/server',
    outputDir: 'bin',
    tuningHighlights: ['Zero runtime dependency binary', 'GOMEMLIMIT auto-tuned to cgroup'],
    securityHardening: ['NoNewPrivileges & ProtectSystem=strict', 'Minimal attack surface'],
    daemons: [{ name: 'go-server', command: './bin/server', memoryHighMb: 256, memoryMaxMb: 512, description: 'Go production binary' }],
    crons: [],
  },
  rust: {
    framework: 'rust',
    label: 'Rust (Release Binary + Pantry)',
    tagline: 'LTO-optimized Rust binary with minimal memory footprint and atomic systemd reload.',
    replaces: ['Fly.io', 'Shuttle', 'AWS ECS'],
    pantryPackages: ['rust', 'postgresql', 'valkey', 'caddy'],
    pantryServices: ['caddy'],
    recommendedDb: 'postgres',
    recommendedCache: 'valkey',
    proxyEngine: 'caddy',
    defaultPort: 8080,
    installCommand: 'cargo fetch --locked',
    buildCommand: 'cargo build --release --locked',
    outputDir: 'target/release',
    tuningHighlights: ['Zero GC pauses', 'LTO + strip binary optimization'],
    securityHardening: ['Memory-safe runtime', 'Strict systemd capability drop'],
    daemons: [{ name: 'rust-server', command: './target/release/server', memoryHighMb: 256, memoryMaxMb: 512, description: 'Rust release server' }],
    crons: [],
  },
  phoenix: {
    framework: 'phoenix',
    label: 'Elixir / Phoenix (Mix Release)',
    tagline: 'BEAM OTP release with distributed Erlang clustering over WireGuard mesh.',
    replaces: ['Fly.io', 'Gigalixir', 'Render'],
    pantryPackages: ['elixir', 'erlang', 'postgresql', 'caddy'],
    pantryServices: ['postgresql', 'caddy'],
    recommendedDb: 'postgres',
    recommendedCache: 'none',
    proxyEngine: 'caddy',
    defaultPort: 4000,
    installCommand: 'mix deps.get --only prod',
    buildCommand: 'MIX_ENV=prod mix assets.deploy && MIX_ENV=prod mix release --overwrite',
    outputDir: '_build/prod/rel',
    tuningHighlights: ['BEAM hot-concurrency WebSockets/LiveView', 'Native WireGuard node distribution'],
    securityHardening: ['Encrypted release cookies', 'Zero external Redis needed via ETS/PubSub'],
    daemons: [{ name: 'phoenix-release', command: '_build/prod/rel/app/bin/app start', memoryHighMb: 512, memoryMaxMb: 1024, description: 'Phoenix OTP release daemon' }],
    crons: [],
  },
}

export function getPantryStackProfile(framework: string): PantryStackProfile {
  const key = framework.trim().toLowerCase() as OptimizedFramework
  if (Object.prototype.hasOwnProperty.call(PANTRY_STACK_PROFILES, key))
    return PANTRY_STACK_PROFILES[key]
  return PANTRY_STACK_PROFILES.stacks
}

export function listPantryStackProfiles(): PantryStackProfile[] {
  return Object.values(PANTRY_STACK_PROFILES)
}

export function generatePantryDepsYaml(input: GenerateDepsYamlInput): string {
  const fw = input.framework
  const db = input.database || (fw === 'wordpress' ? 'mysql' : fw === 'stacks' ? 'sqlite' : 'postgres')
  const cache = input.cache || 'redis'
  const proxy = input.proxy || (fw === 'laravel' || fw === 'wordpress' ? 'nginx' : 'rpx')
  const deps: string[] = []
  const autoStart: string[] = []
  const customLines: string[] = []

  if (fw === 'laravel') {
    deps.push(`  php: ${input.runtimeVersion || '^8.4.11'}`)
    deps.push('  composer: ^2.8.10')
    deps.push('  bun: ^1.3.0')
    autoStart.push('php-fpm')
    if (input.enableOctane) {
      autoStart.push('laravel-octane')
      customLines.push(
        '    laravel-octane:',
        '      command: "php artisan octane:start --host=127.0.0.1 --port=8000 --workers=auto"',
        '      port: 8000',
        '      healthCheck: "curl -sf http://127.0.0.1:8000/up"',
        '      workingDirectory: "."',
      )
    }
    autoStart.push('laravel-horizon')
    customLines.push(
      '    laravel-horizon:',
      '      command: "php artisan horizon"',
      '      workingDirectory: "."',
    )
    if (input.enableReverb) {
      autoStart.push('laravel-reverb')
      customLines.push(
        '    laravel-reverb:',
        '      command: "php artisan reverb:start --host=127.0.0.1 --port=8080"',
        '      port: 8080',
        '      workingDirectory: "."',
      )
    }
  }
  else if (fw === 'wordpress') {
    deps.push(`  php: ${input.runtimeVersion || '^8.3.16'}`)
    deps.push('  composer: ^2.8.10')
    deps.push('  imagemagick: latest')
    autoStart.push('php-fpm')
    if (input.enableWooCommerce) {
      autoStart.push('wp-action-scheduler')
      customLines.push(
        '    wp-action-scheduler:',
        '      command: "wp action-scheduler run --batches=0"',
        '      workingDirectory: "."',
      )
    }
  }
  else if (fw === 'rails') {
    deps.push(`  ruby-lang: ${input.runtimeVersion || '^3.4.1'}`)
    deps.push('  rubygems: latest')
    deps.push('  bun: ^1.3.0')
    deps.push('  imagemagick: latest')
    autoStart.push('rails-puma')
    customLines.push(
      '    rails-puma:',
      '      command: "RUBY_YJIT_ENABLE=1 MALLOC_ARENA_MAX=2 RAILS_ENV=production bundle exec puma -C config/puma.rb"',
      '      port: 3000',
      '      healthCheck: "curl -sf http://127.0.0.1:3000/up"',
      '      workingDirectory: "."',
    )
    if (input.enableSidekiq) {
      autoStart.push('rails-sidekiq')
      customLines.push(
        '    rails-sidekiq:',
        '      command: "RUBY_YJIT_ENABLE=1 RAILS_ENV=production bundle exec sidekiq -C config/sidekiq.yml"',
        '      workingDirectory: "."',
      )
    }
    else {
      autoStart.push('rails-solid-queue')
      customLines.push(
        '    rails-solid-queue:',
        '      command: "RUBY_YJIT_ENABLE=1 RAILS_ENV=production bin/jobs"',
        '      workingDirectory: "."',
      )
    }
  }
  else if (fw === 'stacks') {
    deps.push(`  bun: ${input.runtimeVersion || '^1.3.0'}`)
    autoStart.push('stacks-queue')
    customLines.push(
      '    stacks-queue:',
      '      command: "bun --smol node_modules/@stacksjs/buddy/dist/cli.js queue:work"',
      '      workingDirectory: "."',
    )
  }
  else {
    const profile = PANTRY_STACK_PROFILES[fw]
    for (const pkg of profile.pantryPackages) {
      const [name, ver] = pkg.split('@')
      if (name === 'postgresql' || name === 'mysql' || name === 'redis' || name === 'valkey' || name === 'sqlite3')
        continue
      deps.push(`  ${name}: ${ver ? `^${ver}` : 'latest'}`)
    }
    for (const d of profile.daemons) {
      autoStart.push(d.name)
      customLines.push(
        `    ${d.name}:`,
        `      command: "${d.command.replace(/"/g, '\\"')}"`,
        '      workingDirectory: "."',
      )
    }
  }

  if (db === 'postgres') {
    deps.push('  postgresql: ^17.2.0')
    autoStart.push('postgres')
  }
  else if (db === 'mysql') {
    deps.push('  mysql: ^8.4.0')
    autoStart.push('mysql')
  }
  else if (db === 'mariadb') {
    deps.push('  MariaDB: ^11.4.0')
    autoStart.push('mariadb')
  }
  else {
    deps.push('  sqlite3: latest')
  }

  if (cache === 'redis') {
    deps.push('  redis: ^8.0.4')
    autoStart.push('redis')
  }
  else if (cache === 'valkey') {
    deps.push('  valkey: ^8.0.0')
    autoStart.push('valkey')
  }

  if (proxy === 'nginx') {
    deps.push('  nginx: latest')
    autoStart.push('nginx')
  }
  else if (proxy === 'caddy') {
    deps.push('  caddy: latest')
    autoStart.push('caddy')
  }

  if (input.includeSearch) {
    deps.push('  meilisearch: latest')
    autoStart.push('meilisearch')
  }
  if (input.includeMailpit) {
    deps.push('  mailpit: latest')
    autoStart.push('mailpit')
  }

  const lines: string[] = [
    `# Generated by InfraHQ + Pantry (${fw.toUpperCase()}${input.domain ? ` - ${input.domain}` : ''})`,
    `# Install & activate on any server or workstation: pantry install && pantry start`,
    'dependencies:',
    ...deps,
    '',
    'services:',
    '  enabled: true',
    '  autoStart:',
    ...autoStart.map(s => `    - ${s}`),
  ]

  if (customLines.length > 0) {
    lines.push('', '  custom:', ...customLines)
  }

  return `${lines.join('\n')}\n`
}

export function generatePantrySiteWebConfig(input: {
  framework: OptimizedFramework
  domain: string
  rootPath: string
  loopbackPort: number
}): string {
  const { framework, domain, rootPath, loopbackPort } = input
  if (framework === 'wordpress') {
    return [
      `# InfraHQ + Pantry Hardened WordPress FastCGI + Redis Site Config (${domain})`,
      `server {`,
      `  listen 80;`,
      `  server_name ${domain};`,
      `  root ${rootPath};`,
      `  index index.php index.html;`,
      ``,
      `  # Security hardening: block XML-RPC, config files, and PHP execution in uploads`,
      `  location = /xmlrpc.php { deny all; access_log off; log_not_found off; }`,
      `  location ~* /(?:wp-config\\.php|readme\\.html|license\\.txt|\\.env) { deny all; }`,
      `  location ~* ^/wp-content/uploads/.*\\.php$ { deny all; }`,
      ``,
      `  # Bypass FastCGI cache for WooCommerce carts & logged-in admins`,
      `  set $skip_cache 0;`,
      `  if ($http_cookie ~* "comment_author|wordpress_[a-f0-9]+|wp-postpass|wordpress_logged_in|woocommerce_items_in_cart") { set $skip_cache 1; }`,
      ``,
      `  location / { try_files $uri $uri/ /index.php?$args; }`,
      `  location ~ \\.php$ {`,
      `    include fastcgi_params;`,
      `    fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;`,
      `    fastcgi_pass 127.0.0.1:9074; # Pantry php-fpm service`,
      `    fastcgi_cache_bypass $skip_cache;`,
      `    fastcgi_no_cache $skip_cache;`,
      `  }`,
      `}`,
    ].join('\n')
  }

  if (framework === 'laravel') {
    return [
      `# InfraHQ + Pantry Optimized Laravel Production Config (${domain})`,
      `server {`,
      `  listen 80;`,
      `  server_name ${domain};`,
      `  root ${rootPath}/public;`,
      `  index index.php;`,
      `  add_header X-Frame-Options "SAMEORIGIN" always;`,
      `  add_header X-Content-Type-Options "nosniff" always;`,
      ``,
      `  location ~ /\\.(?!well-known).* { deny all; }`,
      `  location / { try_files $uri $uri/ /index.php?$query_string; }`,
      `  location ~ \\.php$ {`,
      `    include fastcgi_params;`,
      `    fastcgi_param SCRIPT_FILENAME $realpath_root$fastcgi_script_name;`,
      `    fastcgi_pass 127.0.0.1:9074; # Pantry php-fpm (switch to 127.0.0.1:8000 for Octane)`,
      `  }`,
      `}`,
    ].join('\n')
  }

  if (framework === 'rails') {
    return [
      `# InfraHQ + Pantry Optimized Rails 8 Puma / Thruster Config (${domain})`,
      `server {`,
      `  listen 80;`,
      `  server_name ${domain};`,
      `  root ${rootPath}/public;`,
      ``,
      `  location ^~ /assets/ { gzip_static on; expires max; add_header Cache-Control "public, immutable"; }`,
      `  location / {`,
      `    proxy_pass http://127.0.0.1:${loopbackPort};`,
      `    proxy_set_header Host $host;`,
      `    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`,
      `    proxy_set_header X-Forwarded-Proto $scheme;`,
      `    proxy_http_version 1.1;`,
      `    proxy_set_header Upgrade $http_upgrade;`,
      `    proxy_set_header Connection "upgrade";`,
      `  }`,
      `}`,
    ].join('\n')
  }

  return [
    `# InfraHQ + Pantry RPX HTTP/3 Proxy Config (${domain})`,
    JSON.stringify({
      domain,
      upstream: `http://127.0.0.1:${loopbackPort}`,
      tls: 'letsencrypt',
      http3: true,
    }, null, 2),
  ].join('\n')
}

export function generatePantryAtomicDeployScript(input: {
  framework: OptimizedFramework
  domain: string
  rootPath: string
  commitSha: string
  buildCmd?: string
}): string {
  // These end up between double quotes in a script that runs as root.
  if (!/^\/[\w./-]+$/.test(input.rootPath) || !/^[\w.*-]+$/.test(input.domain) || !/^[\w.-]+$/.test(input.commitSha))
    throw new Error('The path, domain or commit holds characters a deploy script cannot carry.')
  const baseDir = input.rootPath.replace(/\/current$/, '')
  const releaseDir = `${baseDir}/releases/${input.commitSha}`
  // A shallow clone only has the newest commit, so ask for the one to deploy by name.
  const checkout = [
    `git init --quiet "${releaseDir}" && cd "${releaseDir}"`,
    `git fetch --quiet --depth 1 "$REPO_URL" "${input.commitSha}" && git checkout --quiet --detach FETCH_HEAD`,
  ]
  const unitSlug = input.domain.replace(/[^a-z0-9]+/gi, '-')

  if (input.framework === 'laravel') {
    return [
      '#!/usr/bin/env bash',
      `# InfraHQ + Pantry Zero-Downtime Atomic Laravel Deploy (${input.domain})`,
      'set -euo pipefail',
      `mkdir -p "${baseDir}/releases" "${baseDir}/shared/storage/framework/cache" "${baseDir}/shared/storage/framework/sessions" "${baseDir}/shared/storage/framework/views" "${baseDir}/shared/storage/logs"`,
      ...checkout,
      `ln -sfn "${baseDir}/shared/.env" "${releaseDir}/.env"`,
      `rm -rf "${releaseDir}/storage" && ln -sfn "${baseDir}/shared/storage" "${releaseDir}/storage"`,
      'pantry install',
      'composer install --no-dev --prefer-dist --optimize-autoloader --no-interaction',
      'if [ -f package.json ]; then bun install --frozen-lockfile && bun run build; fi',
      'php artisan storage:link || true',
      'php artisan migrate --force',
      'php artisan optimize',
      `ln -sfn "${releaseDir}" "${baseDir}/current"`,
      'pantry restart php-fpm || true',
      'php artisan horizon:terminate || php artisan queue:restart || true',
      'php artisan octane:reload || true',
      `ls -1dt "${baseDir}"/releases/* | tail -n +6 | xargs -r rm -rf`,
    ].join('\n')
  }

  if (input.framework === 'wordpress') {
    return [
      '#!/usr/bin/env bash',
      `# InfraHQ + Pantry Zero-Downtime Atomic WordPress Deploy (${input.domain})`,
      'set -euo pipefail',
      `mkdir -p "${baseDir}/releases" "${baseDir}/shared/uploads"`,
      ...checkout,
      `ln -sfn "${baseDir}/shared/wp-config.php" "${releaseDir}/wp-config.php"`,
      `mkdir -p "${releaseDir}/wp-content" && rm -rf "${releaseDir}/wp-content/uploads" && ln -sfn "${baseDir}/shared/uploads" "${releaseDir}/wp-content/uploads"`,
      'pantry install',
      'if [ -f composer.json ]; then composer install --no-dev --optimize-autoloader --no-interaction; fi',
      `ln -sfn "${releaseDir}" "${baseDir}/current"`,
      `cd "${baseDir}/current"`,
      'wp core verify-checksums || true',
      'wp core update-db || true',
      'wp redis enable || true',
      'wp cache flush || true',
      'wp rewrite flush --hard || true',
      'pantry restart php-fpm || true',
      `ls -1dt "${baseDir}"/releases/* | tail -n +6 | xargs -r rm -rf`,
    ].join('\n')
  }

  if (input.framework === 'rails') {
    return [
      '#!/usr/bin/env bash',
      `# InfraHQ + Pantry Zero-Downtime Atomic Rails 8 Deploy (${input.domain})`,
      'set -euo pipefail',
      'export RUBY_YJIT_ENABLE=1 MALLOC_ARENA_MAX=2 RAILS_ENV=production',
      `mkdir -p "${baseDir}/releases" "${baseDir}/shared/config" "${baseDir}/shared/storage" "${baseDir}/shared/log" "${baseDir}/shared/tmp/pids"`,
      ...checkout,
      `ln -sfn "${baseDir}/shared/.env" "${releaseDir}/.env"`,
      `if [ -f "${baseDir}/shared/config/master.key" ]; then ln -sfn "${baseDir}/shared/config/master.key" "${releaseDir}/config/master.key"; fi`,
      `rm -rf "${releaseDir}/storage" "${releaseDir}/log" && ln -sfn "${baseDir}/shared/storage" "${releaseDir}/storage" && ln -sfn "${baseDir}/shared/log" "${releaseDir}/log"`,
      'pantry install',
      'bundle config set --local deployment true && bundle config set --local without "development test"',
      'bundle install --jobs 4 --retry 3',
      'bundle exec bootsnap precompile --gemfile app/ lib/ || true',
      'bin/rails assets:precompile',
      'bin/rails db:prepare',
      `ln -sfn "${releaseDir}" "${baseDir}/current"`,
      `systemctl reload-or-restart "infrahq-${unitSlug}.service" || pantry restart rails-puma || true`,
      'pantry restart rails-solid-queue || pantry restart rails-sidekiq || true',
      `ls -1dt "${baseDir}"/releases/* | tail -n +6 | xargs -r rm -rf`,
    ].join('\n')
  }

  return [
    '#!/usr/bin/env bash',
    `# InfraHQ + Pantry Zero-Downtime Atomic Deploy (${input.framework} · ${input.domain})`,
    'set -euo pipefail',
    `mkdir -p "${baseDir}/releases" "${baseDir}/shared/storage"`,
    ...checkout,
    `ln -sfn "${baseDir}/shared/.env" "${releaseDir}/.env"`,
    `ln -sfn "${baseDir}/shared/storage" "${releaseDir}/storage"`,
    'pantry install',
    input.buildCmd || getPantryStackProfile(input.framework).buildCommand,
    `ln -sfn "${releaseDir}" "${baseDir}/current"`,
    `systemctl reload-or-restart "infrahq-${unitSlug}.service"`,
    `ls -1dt "${baseDir}"/releases/* | tail -n +6 | xargs -r rm -rf`,
  ].join('\n')
}

// ---------------------------------------------------------------------------
// #905-#912 Fleet Pantry Drift/CVE Scanner, Rolling Canary Runtime Upgrades,
// Systemd Memory Watchdogs, Local Parity Export & Recipe Marketplace
// ---------------------------------------------------------------------------
const LATEST_STABLE_PANTRY_VERSIONS: Record<string, { latest: string, cveNotice?: string }> = {
  php: { latest: '8.4.5', cveNotice: 'PHP < 8.3.15 contains OpenSSL/FPM patches' },
  ruby: { latest: '3.4.2', cveNotice: 'Ruby < 3.3.6 has REXML DoS advisory' },
  bun: { latest: '1.3.10' },
  node: { latest: '22.14.0' },
  postgresql: { latest: '17.4' },
  valkey: { latest: '8.1.0' },
  nginx: { latest: '1.27.4' },
  caddy: { latest: '2.9.1' },
  python: { latest: '3.13.2' },
}

export function auditFleetPantryDrift(servers: Array<{ id: string, name: string, installed: Record<string, string> }>) {
  const findings: Array<{
    serverId: string
    serverName: string
    pkg: string
    installed: string
    latest: string
    severity: 'high' | 'medium' | 'ok'
    upgradeCommand: string
    advisory?: string
  }> = []

  for (const srv of servers) {
    for (const [pkg, ver] of Object.entries(srv.installed)) {
      const ref = LATEST_STABLE_PANTRY_VERSIONS[pkg.toLowerCase()]
      if (!ref)
        continue
      const drifted = ver.trim() !== ref.latest
      findings.push({
        serverId: srv.id,
        serverName: srv.name,
        pkg,
        installed: ver,
        latest: ref.latest,
        severity: !drifted ? 'ok' : (ref.cveNotice ? 'high' : 'medium'),
        upgradeCommand: `pantry upgrade ${pkg}@${ref.latest}`,
        advisory: drifted ? ref.cveNotice : undefined,
      })
    }
  }

  return {
    scannedServers: servers.length,
    driftedCount: findings.filter(f => f.severity !== 'ok').length,
    highSeverityCount: findings.filter(f => f.severity === 'high').length,
    findings,
  }
}

export function planRollingCanaryRuntimeUpgrade(input: {
  serverIds: string[]
  pkg: string
  targetVersion: string
  healthPath?: string
}) {
  const [canary, ...rest] = input.serverIds
  return {
    pkg: input.pkg,
    targetVersion: input.targetVersion,
    canaryServerId: canary || null,
    waveServerIds: rest,
    steps: [
      { wave: 1, targets: canary ? [canary] : [], command: `pantry upgrade ${input.pkg}@${input.targetVersion} && pantry restart ${input.pkg === 'php' ? 'php-fpm' : input.pkg}`, healthCheck: input.healthPath || '/up' },
      { wave: 2, targets: rest, command: `pantry upgrade ${input.pkg}@${input.targetVersion} && pantry restart ${input.pkg === 'php' ? 'php-fpm' : input.pkg}`, healthCheck: input.healthPath || '/up', gatedOnCanary: true },
    ],
  }
}

export function generateSystemdWatchdogUnit(input: {
  serviceName: string
  execStart: string
  workingDir: string
  hostRamMb: number
  ramSharePct?: number
}): string {
  const share = Math.max(10, Math.min(80, input.ramSharePct ?? 40)) / 100
  const memHigh = Math.max(128, Math.round(input.hostRamMb * share * 0.8))
  const memMax = Math.max(256, Math.round(input.hostRamMb * share))
  return [
    '[Unit]',
    `Description=InfraHQ Pantry Service (${input.serviceName})`,
    'After=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    'User=infrahq',
    `WorkingDirectory=${input.workingDir}`,
    `ExecStart=${input.execStart}`,
    'Restart=on-failure',
    'RestartSec=3',
    `MemoryHigh=${memHigh}M`,
    `MemoryMax=${memMax}M`,
    'OOMScoreAdjust=-200',
    'NoNewPrivileges=yes',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
  ].join('\n')
}

export function exportLocalDevParityBundle(input: {
  framework: OptimizedFramework
  domain: string
  envKeys: string[]
  database?: 'postgres' | 'mysql' | 'mariadb' | 'sqlite'
}) {
  const depsYaml = generatePantryDepsYaml({
    framework: input.framework,
    domain: input.domain,
    database: input.database,
  })
  const envExample = [
    `# Local Dev Parity .env.example generated by InfraHQ (${input.framework})`,
    ...input.envKeys.map(k => `${k}=`),
  ].join('\n')
  return {
    framework: input.framework,
    depsYaml,
    envExample,
    setupCommand: 'curl -fsSL https://pantry.dev | bash && pantry install',
  }
}

export const PANTRY_RECIPE_MARKETPLACE = [
  { id: 'rcp-laravel-octane-reverb', name: 'Laravel 12 + Octane (FrankenPHP) + Horizon + Reverb + Postgres 17 + Valkey', framework: 'laravel' as const, packages: ['php', 'composer', 'bun', 'postgresql', 'valkey', 'caddy'] },
  { id: 'rcp-wp-bedrock-woo', name: 'WordPress Bedrock + WooCommerce + Action Scheduler + Valkey Object Cache', framework: 'wordpress' as const, packages: ['php', 'composer', 'mysql', 'valkey', 'nginx', 'imagemagick'] },
  { id: 'rcp-rails8-solid', name: 'Rails 8 Solid Trifecta (Solid Queue / Cache / Cable) + Thruster + jemalloc + YJIT', framework: 'rails' as const, packages: ['ruby-lang', 'rubygems', 'sqlite3', 'postgresql', 'caddy'] },
  { id: 'rcp-stacks-bun-full', name: 'Stacks + Bun + SQLite WAL + Valkey + RPX HTTP/3', framework: 'stacks' as const, packages: ['bun', 'sqlite3', 'valkey', 'caddy'] },
  { id: 'rcp-nextjs-standalone', name: 'Next.js Standalone SSR + Valkey ISR Cache + Caddy HTTP/3', framework: 'nextjs' as const, packages: ['node', 'bun', 'valkey', 'caddy'] },
  { id: 'rcp-fastapi-uv', name: 'FastAPI + uv + Uvicorn + PostgreSQL 17 + Valkey', framework: 'fastapi' as const, packages: ['python', 'uv', 'postgresql', 'valkey', 'caddy'] },
]
