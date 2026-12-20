import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createProject, detectFrameworkDefaults, triggerDeployment } from '../app/Services/DeploymentEngineService'
import { SELF_HOSTED_MARKETPLACE_BLUEPRINTS } from '../app/Services/EnterpriseAndEcosystemService'
import {
  BUILTIN_SERVER_RECIPES,
  generateAtomicDeployScript,
  generateHardeningScript,
  provisionPantryFrameworkStack,
  runSafeRemoteCommand,
} from '../app/Services/ForgeServerService'
import {
  generatePantryDepsYaml,
  generatePantrySiteWebConfig,
  getPantryStackProfile,
  listPantryStackProfiles,
} from '../app/Services/PantryStackOptimizerService'
import type { AuthContext } from '../app/Support/team-permissions'

const CTX: AuthContext = {
  teamId: 'team-pantry-test',
  actorEmail: 'ops@infrahq.org',
  role: 'owner',
  source: 'session',
}

describe('Pantry-Powered Laravel, WordPress & Rails Stack Optimizations', () => {
  test('lists Pantry stack profiles with authentic Pantry catalog packages and services', () => {
    const profiles = listPantryStackProfiles()
    expect(profiles.map(p => p.framework)).toEqual(expect.arrayContaining(['laravel', 'wordpress', 'rails', 'stacks']))

    const laravel = getPantryStackProfile('laravel')
    expect(laravel.pantryPackages).toContain('php@8.4')
    expect(laravel.pantryPackages).toContain('composer@2.8')
    expect(laravel.pantryServices).toContain('php-fpm')
    expect(laravel.daemons.some(d => d.name === 'laravel-horizon')).toBe(true)
    expect(laravel.crons.some(c => c.command.includes('php artisan schedule:run'))).toBe(true)

    const wp = getPantryStackProfile('wordpress')
    expect(wp.pantryPackages).toContain('php@8.3')
    expect(wp.pantryPackages).toContain('mysql@8.4')
    expect(wp.pantryPackages).toContain('imagemagick')
    expect(wp.pantryServices).toEqual(['php-fpm', 'mysql', 'redis', 'nginx'])
    expect(wp.crons.some(c => c.command.includes('wp cron event run --due-now'))).toBe(true)

    const rails = getPantryStackProfile('rails')
    expect(rails.pantryPackages).toContain('ruby-lang@3.4')
    expect(rails.pantryPackages).toContain('rubygems')
    expect(rails.pantryPackages).toContain('postgresql@17')
    expect(rails.daemons.some(d => d.command.includes('RUBY_YJIT_ENABLE=1'))).toBe(true)
    expect(rails.daemons.some(d => d.name === 'rails-solid-queue')).toBe(true)
  })

  test('generates authentic Pantry deps.yaml manifests for Laravel, WordPress, and Rails', () => {
    const laravelYaml = generatePantryDepsYaml({ framework: 'laravel', domain: 'app.acme.dev', enableOctane: true, enableReverb: true })
    expect(laravelYaml).toContain('php: ^8.4.11')
    expect(laravelYaml).toContain('composer: ^2.8.10')
    expect(laravelYaml).toContain('postgresql: ^17.2.0')
    expect(laravelYaml).toContain('laravel-octane:')
    expect(laravelYaml).toContain('laravel-horizon:')
    expect(laravelYaml).toContain('laravel-reverb:')

    const wpYaml = generatePantryDepsYaml({ framework: 'wordpress', domain: 'shop.acme.dev', enableWooCommerce: true })
    expect(wpYaml).toContain('php: ^8.3.16')
    expect(wpYaml).toContain('mysql: ^8.4.0')
    expect(wpYaml).toContain('redis: ^8.0.4')
    expect(wpYaml).toContain('wp-action-scheduler:')

    const railsYaml = generatePantryDepsYaml({ framework: 'rails', domain: 'api.acme.dev', enableSidekiq: false })
    expect(railsYaml).toContain('ruby-lang: ^3.4.1')
    expect(railsYaml).toContain('RUBY_YJIT_ENABLE=1')
    expect(railsYaml).toContain('rails-solid-queue:')
  })

  test('hardens servers via Pantry bootstrap/install/start and builds framework-aware atomic deploy scripts & web configs', () => {
    const script = generateHardeningScript({
      name: 'wp-edge-1',
      sshUser: 'infrahq',
      proxyEngine: 'nginx',
      runtimeStack: ['wordpress', 'php@8.3', 'mysql@8.4', 'redis@8'],
      firewallPorts: [22, 80, 443],
    })
    expect(script).toContain('https://pantry.dev')
    expect(script).toContain('pantry bootstrap --skip-shell-integration')
    expect(script).toContain('pantry install ')
    expect(script).toContain('pantry enable ')
    expect(script).toContain('pantry start ')
    expect(script).toContain('wp-cli.phar')

    const laravelDeploy = generateAtomicDeployScript({ domain: 'lar.test', rootPath: '/srv/sites/lar.test/current' }, 'abc1234', '', 'laravel')
    expect(laravelDeploy).toContain('pantry install')
    expect(laravelDeploy).toContain('php artisan migrate --force')
    expect(laravelDeploy).toContain('php artisan optimize')
    expect(laravelDeploy).toContain('pantry restart php-fpm')
    expect(laravelDeploy).toContain('php artisan horizon:terminate')

    const wpDeploy = generateAtomicDeployScript({ domain: 'wp.test', rootPath: '/srv/sites/wp.test/current' }, 'def5678', '', 'wordpress')
    expect(wpDeploy).toContain('wp-config.php')
    expect(wpDeploy).toContain('wp-content/uploads')
    expect(wpDeploy).toContain('wp redis enable')
    expect(wpDeploy).toContain('wp cache flush')

    const railsDeploy = generateAtomicDeployScript({ domain: 'rails.test', rootPath: '/srv/sites/rails.test/current' }, 'fed9012', '', 'rails')
    expect(railsDeploy).toContain('RUBY_YJIT_ENABLE=1')
    expect(railsDeploy).toContain('bootsnap precompile')
    expect(railsDeploy).toContain('bin/rails assets:precompile')
    expect(railsDeploy).toContain('bin/rails db:prepare')

    const wpNginx = generatePantrySiteWebConfig({ framework: 'wordpress', domain: 'wp.test', rootPath: '/srv/sites/wp.test/current', loopbackPort: 9074 })
    expect(wpNginx).toContain('location = /xmlrpc.php { deny all;')
    expect(wpNginx).toContain('wp-content/uploads/.*\\.php$')
    expect(wpNginx).toContain('woocommerce_items_in_cart')
    expect(wpNginx).toContain('127.0.0.1:9074')
  })

  test('allowlists safe Pantry, Artisan, WP-CLI, and Rails remote commands while blocking shell injection', () => {
    expect(runSafeRemoteCommand('srv-1', 'pantry services', CTX).ok).toBe(true)
    expect(runSafeRemoteCommand('srv-1', 'pantry restart php-fpm redis', CTX).ok).toBe(true)
    expect(runSafeRemoteCommand('srv-1', 'pantry install php@8.4 composer@2.8 --system', CTX).ok).toBe(true)
    expect(runSafeRemoteCommand('srv-1', 'php artisan optimize', CTX).ok).toBe(true)
    expect(runSafeRemoteCommand('srv-1', 'php artisan horizon:terminate', CTX).ok).toBe(true)
    expect(runSafeRemoteCommand('srv-1', 'wp cache flush', CTX).ok).toBe(true)
    expect(runSafeRemoteCommand('srv-1', 'wp cron event run --due-now', CTX).ok).toBe(true)
    expect(runSafeRemoteCommand('srv-1', 'RAILS_ENV=production bin/rails db:prepare', CTX).ok).toBe(true)

    expect(runSafeRemoteCommand('srv-1', 'pantry services; rm -rf /', CTX).ok).toBe(false)
    expect(runSafeRemoteCommand('srv-1', 'wp eval "system(\'id\')"', CTX).ok).toBe(false)
    expect(runSafeRemoteCommand('srv-1', 'bin/rails runner "system(\'id\')"', CTX).ok).toBe(false)
  })

  test('provisions full 1-click Pantry stacks and triggers Laravel, WordPress, and Rails deployments', () => {
    for (const fw of ['laravel', 'wordpress', 'rails'] as const) {
      const out = provisionPantryFrameworkStack({
        framework: fw,
        name: `${fw}-edge`,
        domain: `${fw}.acme.dev`,
        provider: 'hetzner',
      }, CTX)
      expect(out.server.name).toBe(`${fw}-edge`)
      expect(out.site?.domain).toBe(`${fw}.acme.dev`)
      expect(out.daemons.length).toBeGreaterThanOrEqual(1)
      expect(out.crons.length).toBeGreaterThanOrEqual(1)
      expect(out.depsYaml).toContain('dependencies:')
      expect(out.hardeningScript).toContain('pantry install')

      const defaults = detectFrameworkDefaults(fw)
      expect(defaults.install).toContain('pantry install')
      const { project } = createProject({ name: `${fw}-app`, repoUrl: `https://github.com/acme/${fw}-app`, framework: fw }, CTX)
      const dep = triggerDeployment({ projectId: project.id }, CTX)
      expect(dep.ok).toBe(true)
      if (dep.ok)
        expect(dep.deployment.buildLogs.join('\n')).toContain('Pantry')
    }

    // Verify recipes, marketplace blueprints, and dashboard UI wiring
    expect(BUILTIN_SERVER_RECIPES.some(r => r.id === 'recipe-pantry-laravel-octane')).toBe(true)
    expect(BUILTIN_SERVER_RECIPES.some(r => r.id === 'recipe-pantry-wordpress-turbo')).toBe(true)
    expect(BUILTIN_SERVER_RECIPES.some(r => r.id === 'recipe-pantry-rails-yjit')).toBe(true)
    expect(SELF_HOSTED_MARKETPLACE_BLUEPRINTS.some(b => b.slug === 'laravel-production')).toBe(true)
    expect(SELF_HOSTED_MARKETPLACE_BLUEPRINTS.some(b => b.slug === 'rails-8-yjit')).toBe(true)

    const deployUi = readFileSync(join(process.cwd(), 'resources/views/dashboard/deployments.stx'), 'utf8')
    expect(deployUi).toContain('value="wordpress"')
    expect(deployUi).toContain('value="rails"')
    const serversUi = readFileSync(join(process.cwd(), 'resources/views/dashboard/servers.stx'), 'utf8')
    expect(serversUi).toContain('handleProvisionPantryStack')
  })
})
