import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'CronJob',
  table: 'cron_jobs',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    server_id: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    environment_id: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    name: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    schedule: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    command: { type: 'text', fillable: true, required: true, validation: { rule: schema.string() } },
    heartbeat_token: { type: 'string', fillable: true, required: true, hidden: true, validation: { rule: schema.string() } },
    statushq_ping_url: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    enabled: { type: 'integer', fillable: true, required: true, default: 1, validation: { rule: schema.number() } },
    last_run_at: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    last_exit_code: { type: 'integer', fillable: true, nullable: true, validation: { rule: schema.number().optional() } },
  },
})
