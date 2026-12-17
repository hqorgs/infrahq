import { Schema } from '@stacksjs/database'

export default async () => {
  await Schema.create('cloud_accounts', (table) => {
    table.id()
    table.bigInteger('team_id').index()
    table.string('provider').index() // aws | gcp | hetzner | cloudflare | ssh
    table.string('label')
    table.string('external_account_id').nullable()
    table.text('credentials_encrypted')
    table.text('regions_json').nullable()
    table.boolean('allow_write_actions').default(false)
    table.string('status').default('connected') // connected | syncing | error
    table.text('last_error').nullable()
    table.timestamp('last_synced_at').nullable()
    table.timestamps()
  })

  await Schema.create('infra_resources', (table) => {
    table.id()
    table.bigInteger('team_id').index()
    table.bigInteger('cloud_account_id').index()
    table.string('external_id').index()
    table.string('provider').index()
    table.string('kind').index()
    table.string('name').index()
    table.string('region').index()
    table.string('status').default('running')
    table.string('instance_type').nullable()
    table.integer('vcpus').nullable()
    table.integer('memory_mb').nullable()
    table.integer('disk_gb').nullable()
    table.string('ipv4').nullable()
    table.string('ipv6').nullable()
    table.integer('monthly_estimate_cents').default(0)
    table.text('tags_json').nullable()
    table.text('metadata_json').nullable()
    table.timestamp('last_seen_at').nullable()
    table.timestamps()
  })

  await Schema.create('metric_samples', (table) => {
    table.id()
    table.bigInteger('infra_resource_id').index()
    table.string('metric').index()
    table.float('value')
    table.float('p95').nullable()
    table.float('max_val').nullable()
    table.timestamp('sampled_at').index()
  })

  await Schema.create('cost_snapshots', (table) => {
    table.id()
    table.bigInteger('team_id').index()
    table.bigInteger('cloud_account_id').index()
    table.string('provider').index()
    table.string('service')
    table.string('region').nullable()
    table.integer('amount_cents').default(0)
    table.integer('projected_month_cents').default(0)
    table.string('currency').default('USD')
    table.string('period_day').index()
    table.timestamps()
  })

  await Schema.create('posture_findings', (table) => {
    table.id()
    table.bigInteger('team_id').index()
    table.string('provider').index()
    table.string('resource_id')
    table.string('resource_name')
    table.string('severity').index() // critical | high | medium | low
    table.string('category') // network | storage | encryption | backup | cost
    table.string('title')
    table.text('description')
    table.text('remediation')
    table.string('status').default('open') // open | resolved | ignored
    table.timestamps()
  })

  await Schema.create('alert_rules', (table) => {
    table.id()
    table.bigInteger('team_id').index()
    table.string('name')
    table.string('provider').default('all')
    table.string('metric')
    table.string('operator').default('gt')
    table.float('threshold')
    table.integer('window_minutes').default(5)
    table.string('channel').default('email')
    table.text('webhook_url').nullable()
    table.boolean('enabled').default(true)
    table.timestamps()
  })

  await Schema.create('incidents', (table) => {
    table.id()
    table.bigInteger('team_id').index()
    table.bigInteger('alert_rule_id').nullable()
    table.string('provider')
    table.string('resource_name')
    table.string('severity').default('high')
    table.string('title')
    table.string('status').default('open') // open | acknowledged | resolved
    table.timestamp('resolved_at').nullable()
    table.timestamps()
  })
}
