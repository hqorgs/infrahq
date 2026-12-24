import type { Database } from 'bun:sqlite'
import { isDemoDataEnabled } from './demo-mode'

/** Tokens written in this file, so anyone can read them. They open nothing outside a demo install. */
const PUBLISHED_TOKENS = new Set(['hook_infrahq_main_demo', 'hook_stacks_api_demo', 'hb_fleet_poll_demo'])

export function isRetiredDemoToken(token: string): boolean {
  return PUBLISHED_TOKENS.has(token) && !isDemoDataEnabled()
}

/**
 * Takes the workspace back from the made-up owner earlier versions seeded everywhere.
 *
 * Someone who already signed up with that address has been using the workspace
 * as its owner and keeps it. Nobody can claim it by signing up later.
 */
export function retireDemoOwner(db: Database): void {
  db.prepare(`
    UPDATE team_members SET user_id = (SELECT id FROM app_users WHERE LOWER(app_users.email) = LOWER(team_members.email))
    WHERE user_id = 'local-user' AND EXISTS (SELECT 1 FROM app_users WHERE LOWER(app_users.email) = LOWER(team_members.email))
  `).run()
  db.prepare(`DELETE FROM team_members WHERE id = 'tm-owner-1' AND user_id = 'local-user'`).run()
}

/** Fills a brand new local database with a workspace to look around in. */
export function seedDemoWorkspace(db: Database): void {
  if ((db.query('SELECT COUNT(*) as c FROM teams').get() as { c: number }).c > 0)
    return

  const countAccounts = (db.query('SELECT COUNT(*) as c FROM cloud_accounts').get() as { c: number }).c
  if (countAccounts === 0) {
    const ins = db.prepare('INSERT INTO cloud_accounts (id, team_id, provider, label, region, allow_write_actions, encrypted_creds, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    ins.run('acc-aws-1', 'team-default', 'aws', 'stacks-prod', 'us-east-1', 1, 'v1.vault', 'connected', '2026-12-01T00:00:00Z')
    ins.run('acc-gcp-1', 'team-default', 'gcp', 'stacks-ai', 'us-central1', 0, 'v1.vault', 'connected', '2026-12-04T00:00:00Z')
    ins.run('acc-hetz-1', 'team-default', 'hetzner', 'stacks-eu', 'fsn1', 1, 'v1.vault', 'connected', '2026-12-08T00:00:00Z')
  }

  const countWh = (db.query('SELECT COUNT(*) as c FROM webhook_channels').get() as { c: number }).c
  if (countWh === 0) {
    db.prepare('INSERT INTO webhook_channels (id, team_id, channel, label, target_masked, events_json) VALUES (?, ?, ?, ?, ?, ?)')
      .run('wh-slack-ops', 'team-default', 'slack', '#ops-alerts', 'https://hooks.slack.com/services/T00***/B00***/***', JSON.stringify(['alert.critical', 'budget.80pct', 'deploy.failed']))
  }

  const countProjects = (db.query('SELECT COUNT(*) as c FROM projects').get() as { c: number }).c
  if (countProjects === 0) {
    db.prepare(`
      INSERT INTO projects (id, team_id, slug, name, repo_url, git_provider, default_branch, framework, root_dir, install_command, build_command, output_dir, deploy_target, provider, region, deploy_hook_token, hq_addons_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'proj-infrahq-web',
      'team-default',
      'infrahq-web',
      'InfraHQ Platform',
      'https://github.com/hqorgs/infrahq',
      'github',
      'main',
      'stacks',
      '.',
      'bun install --frozen-lockfile',
      'bun run build',
      'dist',
      'vps',
      'hetzner',
      'fsn1',
      'hook_infrahq_main_demo',
      JSON.stringify(['bughq', 'loghq', 'statushq', 'analyticshq', 'commshq', 'storagehq']),
      '2026-12-01T00:00:00Z',
    )
    db.prepare(`
      INSERT INTO projects (id, team_id, slug, name, repo_url, git_provider, default_branch, framework, root_dir, install_command, build_command, output_dir, deploy_target, provider, region, deploy_hook_token, hq_addons_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'proj-stacks-api',
      'team-default',
      'stacks-api',
      'Stacks Serverless API',
      'https://github.com/hqorgs/stacks-api',
      'github',
      'main',
      'stacks',
      '.',
      'bun install --frozen-lockfile',
      'bun run build',
      'dist',
      'serverless',
      'aws',
      'us-east-1',
      'hook_stacks_api_demo',
      JSON.stringify(['bughq', 'loghq', 'statushq']),
      '2026-12-05T00:00:00Z',
    )

    db.prepare(`
      INSERT INTO environments (id, team_id, project_id, name, kind, branch, pr_number, vanity_url, custom_domain, status, protection_mode, scale_min, scale_max, hibernation_idle_minutes, active_deployment_id, monthly_estimate_cents, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('env-prod-web', 'team-default', 'proj-infrahq-web', 'production', 'production', 'main', null, 'https://infrahq-web.infrahq.app', 'infrahq.org', 'active', 'none', 1, 4, 0, 'dep-9f82a1', 3150, '2026-12-18T10:00:00Z')
    db.prepare(`
      INSERT INTO environments (id, team_id, project_id, name, kind, branch, pr_number, vanity_url, custom_domain, status, protection_mode, scale_min, scale_max, hibernation_idle_minutes, db_branch_name, active_deployment_id, monthly_estimate_cents, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('env-pr-42', 'team-default', 'proj-infrahq-web', 'pr-42', 'preview', 'feat/canary-rollout', 42, 'https://pr-42-infrahq-web.infrahq.app', null, 'active', 'team-sso', 0, 1, 15, 'pg_branch_pr_42', 'dep-7c41e9', 400, '2026-12-18T11:20:00Z')
    db.prepare(`
      INSERT INTO environments (id, team_id, project_id, name, kind, branch, pr_number, vanity_url, custom_domain, status, protection_mode, scale_min, scale_max, hibernation_idle_minutes, active_deployment_id, monthly_estimate_cents, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('env-prod-api', 'team-default', 'proj-stacks-api', 'production', 'production', 'main', null, 'https://stacks-api.infrahq.app', 'api.infrahq.org', 'active', 'none', 0, 20, 5, 'dep-5a20b4', 5400, '2026-12-18T09:15:00Z')

    db.prepare(`
      INSERT INTO deployments (id, team_id, project_id, environment_id, branch, commit_sha, commit_message, author, status, immutable_url, preview_url, canary_pct, duration_ms, build_logs_json, phases_json, simulated, created_at, finished_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(
      'dep-9f82a1',
      'team-default',
      'proj-infrahq-web',
      'env-prod-web',
      'main',
      'a8f29c1',
      'feat: ship zero-downtime rpx proxy and automated SSL renewal',
      'chris@stacksjs.com',
      'live',
      'https://dep-9f82a1.infrahq-web.infrahq.app',
      'https://infrahq.org',
      100,
      24800,
      JSON.stringify([
        '[00:00.1] Cloning github.com/hqorgs/infrahq@a8f29c1',
        '[00:04.2] Restored Bun package cache (98% hit rate)',
        '[00:11.6] Built STX views & TypeScript bundle in 7.4s',
        '[00:16.1] Security posture gate: 0 critical regressions',
        '[00:19.8] Applied pending migrations cleanly (0 locks)',
        '[00:22.4] Healthcheck /api/health returned 200 OK (14ms)',
        '[00:24.8] Flipped atomic /current symlink and reloaded rpx (0 dropped requests)',
      ]),
      JSON.stringify([
        { name: 'Clone', status: 'done', durationMs: 4100 },
        { name: 'Install', status: 'done', durationMs: 3200 },
        { name: 'Build', status: 'done', durationMs: 7400 },
        { name: 'Posture Gate', status: 'done', durationMs: 1400 },
        { name: 'Migrate', status: 'done', durationMs: 3700 },
        { name: 'Healthcheck & Flip', status: 'done', durationMs: 5000 },
      ]),
      '2026-12-18T09:59:35Z',
      '2026-12-18T10:00:00Z',
    )

    db.prepare(`
      INSERT INTO deployments (id, team_id, project_id, environment_id, branch, commit_sha, commit_message, author, status, immutable_url, preview_url, canary_pct, duration_ms, build_logs_json, phases_json, simulated, created_at, finished_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(
      'dep-7c41e9',
      'team-default',
      'proj-infrahq-web',
      'env-pr-42',
      'feat/canary-rollout',
      'd31e80b',
      'feat: add 5% canary rollout with BugHQ auto-rollback trigger',
      'chris@stacksjs.com',
      'live',
      'https://dep-7c41e9.infrahq-web.infrahq.app',
      'https://pr-42-infrahq-web.infrahq.app',
      100,
      19400,
      JSON.stringify([
        '[00:00.2] Provisioned ephemeral preview env pr-42 + Postgres branch pg_branch_pr_42',
        '[00:09.1] Built preview bundle with cached Bun modules',
        '[00:15.3] Posted GitHub PR #42 comment with preview URL and cost estimate ($0.13/day)',
        '[00:19.4] Preview live behind Team SSO deployment protection',
      ]),
      JSON.stringify([
        { name: 'Clone & DB Branch', status: 'done', durationMs: 4200 },
        { name: 'Build', status: 'done', durationMs: 8900 },
        { name: 'Deploy Preview', status: 'done', durationMs: 6300 },
      ]),
      '2026-12-18T11:19:40Z',
      '2026-12-18T11:20:00Z',
    )

    db.prepare(`
      INSERT INTO deployments (id, team_id, project_id, environment_id, branch, commit_sha, commit_message, author, status, immutable_url, preview_url, canary_pct, duration_ms, build_logs_json, phases_json, simulated, created_at, finished_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(
      'dep-5a20b4',
      'team-default',
      'proj-stacks-api',
      'env-prod-api',
      'main',
      'f04c72a',
      'perf: enable Lambda warm concurrency and R2 asset sync',
      'chris@stacksjs.com',
      'live',
      'https://dep-5a20b4.stacks-api.infrahq.app',
      'https://api.infrahq.org',
      100,
      31200,
      JSON.stringify([
        '[00:00.1] Packaging Vapor-mode Lambda HTTP + Queue + CLI functions via ts-cloud',
        '[00:14.8] Synced static assets to S3 + invalidated CloudFront distribution',
        '[00:26.0] Executed remote CLI hook: buddy migrate',
        '[00:31.2] Activated Lambda alias live -> version 42',
      ]),
      JSON.stringify([
        { name: 'Package Lambda', status: 'done', durationMs: 14800 },
        { name: 'CloudFormation Diff & Apply', status: 'done', durationMs: 11200 },
        { name: 'Remote Migrate & Activate', status: 'done', durationMs: 5200 },
      ]),
      '2026-12-18T09:14:28Z',
      '2026-12-18T09:15:00Z',
    )
  }

  const countServers = (db.query('SELECT COUNT(*) as c FROM servers').get() as { c: number }).c
  if (countServers === 0) {
    db.prepare(`
      INSERT INTO servers (id, team_id, account_id, provider, name, region, instance_type, vcpus, memory_gb, disk_gb, ipv4, ssh_user, os_image, runtime_stack_json, proxy_engine, hardened, firewall_ports_json, auto_sleep_cron, status, monthly_cents, last_probe_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('srv-hetz-fsn1', 'team-default', 'acc-hetz-1', 'hetzner', 'eu-edge-fsn1-a', 'fsn1', 'cax41', 16, 32, 320, '49.13.84.210', 'infrahq', 'ubuntu-24.04', JSON.stringify(['bun-1.4', 'rpx', 'postgres-17', 'valkey-8', 'fail2ban']), 'rpx', 1, JSON.stringify([22, 80, 443]), null, 'running', 3150, '2026-12-18T11:50:00Z', '2026-12-08T00:00:00Z')
    db.prepare(`
      INSERT INTO servers (id, team_id, account_id, provider, name, region, instance_type, vcpus, memory_gb, disk_gb, ipv4, ssh_user, os_image, runtime_stack_json, proxy_engine, hardened, firewall_ports_json, auto_sleep_cron, status, monthly_cents, last_probe_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('srv-aws-hq', 'team-default', 'acc-aws-1', 'aws', 'hq-production-app', 'us-east-1', 'r8g.xlarge', 4, 32, 160, '184.197.11.148', 'ubuntu', 'ubuntu-24.04', JSON.stringify(['bun-1.4', 'rpx', 'postgres-17', 'fail2ban']), 'rpx', 1, JSON.stringify([22, 80, 443]), null, 'running', 18400, '2026-12-18T11:50:00Z', '2026-12-01T00:00:00Z')

    db.prepare(`
      INSERT INTO sites (id, team_id, server_id, project_id, domain, root_path, loopback_port, proxy_engine, ssl_mode, ssl_expires_at, current_release_sha, maintenance_mode, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('site-infrahq', 'team-default', 'srv-aws-hq', 'proj-infrahq-web', 'infrahq.org', '/srv/infrahq/current', 3570, 'rpx', 'ondemand-tls', '2027-03-15T00:00:00Z', 'a8f29c1', 0, '2026-12-01T00:00:00Z')

    db.prepare(`
      INSERT INTO daemons (id, team_id, server_id, name, command, user, replicas, memory_high_mb, memory_max_mb, status, restarts, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('dmn-queue-1', 'team-default', 'srv-aws-hq', 'infrahq-queue-worker', 'bun --smol node_modules/@stacksjs/buddy/dist/cli.js queue:work', 'infrahq', 2, 192, 384, 'running', 0, '2026-12-18T10:00:00Z')

    db.prepare(`
      INSERT INTO cron_jobs (id, team_id, server_id, environment_id, name, schedule, command, heartbeat_token, statushq_ping_url, enabled, last_run_at, last_exit_code)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('cron-fleet-poll', 'team-default', 'srv-aws-hq', 'env-prod-web', 'Poll Multi-Cloud Fleet & Spend', '*/5 * * * *', './buddy infrahq:sync', 'hb_fleet_poll_demo', 'https://statushq.org/api/ping/hb_fleet_poll_demo', 1, '2026-12-18T11:55:00Z', 0)

    db.prepare(`
      INSERT INTO managed_databases (id, team_id, provider, name, engine, version, region, tier, size_gb, status, backup_schedule, last_backup_at, monthly_cents, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('db-pg-primary', 'team-default', 'aws', 'stacks-pg-primary', 'postgres', '17.2', 'us-east-1', 'db.r8g.large', 250, 'running', '0 3 * * *', '2026-12-18T03:00:00Z', 16200, '2026-12-01T00:00:00Z')

    db.prepare(`
      INSERT INTO backup_snapshots (id, team_id, target_type, target_id, target_name, destination, encrypted, size_mb, status, verified_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('snap-pg-001', 'team-default', 'database', 'db-pg-primary', 'stacks-pg-primary', 'r2', 1, 1480, 'verified', '2026-12-18T03:12:00Z', '2026-12-18T03:00:00Z')
  }

  const countHq = (db.query('SELECT COUNT(*) as c FROM hq_connections').get() as { c: number }).c
  if (countHq === 0) {
    const insHq = db.prepare('INSERT INTO hq_connections (id, team_id, service, url, project_slug, status, connected_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    insHq.run('hq-bughq', 'team-default', 'bughq', 'https://bughq.org', 'infrahq', 'connected', '2026-12-10T00:00:00Z')
    insHq.run('hq-loghq', 'team-default', 'loghq', 'https://loghq.org', 'infrahq', 'connected', '2026-12-10T00:00:00Z')
    insHq.run('hq-statushq', 'team-default', 'statushq', 'https://statushq.org', 'infrahq', 'connected', '2026-12-10T00:00:00Z')
    insHq.run('hq-storagehq', 'team-default', 'storagehq', 'https://storagehq.org', 'infrahq', 'connected', '2026-12-10T00:00:00Z')
  }

  const countTeams = (db.query('SELECT COUNT(*) as c FROM teams').get() as { c: number }).c
  if (countTeams === 0) {
    db.prepare('INSERT INTO teams (id, slug, name, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('team-default', 'stacks-hq', 'Stacks HQ', 'local-user', '2026-12-01T00:00:00Z')
    db.prepare('INSERT INTO team_members (id, team_id, user_id, email, role, joined_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('tm-owner-1', 'team-default', 'local-user', 'chris@infrahq.org', 'owner', '2026-12-01T00:00:00Z')
  }

  const countSubs = (db.query('SELECT COUNT(*) as c FROM team_subscriptions').get() as { c: number }).c
  if (countSubs === 0) {
    db.prepare('INSERT INTO team_subscriptions (team_id, plan, status, currency, seats_limit, build_minutes_used, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('team-default', 'team', 'active', 'USD', 15, 142, '2026-12-18T00:00:00Z')
  }

  const countRules = (db.query('SELECT COUNT(*) as c FROM alert_rules').get() as { c: number }).c
  if (countRules === 0) {
    db.prepare('INSERT INTO alert_rules (id, team_id, name, provider, metric, operator, threshold, window_minutes, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('rule-cpu-85', 'team-default', 'Sustained High CPU (> 85%)', 'all', 'cpu_pct', 'gt', 85, 5, 1, '2026-12-01T00:00:00Z')
    db.prepare('INSERT INTO alert_rules (id, team_id, name, provider, metric, operator, threshold, window_minutes, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('rule-mem-90', 'team-default', 'High Memory Pressure (> 90%)', 'all', 'mem_pct', 'gt', 90, 5, 1, '2026-12-01T00:00:00Z')
  }
}
