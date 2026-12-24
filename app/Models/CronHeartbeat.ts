import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'CronHeartbeat',
  table: 'cron_heartbeats',
  primaryKey: 'id',
  autoIncrement: false,
  indexes: [
    { name: 'cron_heartbeats_recent_idx', columns: ["team_id","cron_id","received_at"] },
  ],
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    cron_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    status: { type: 'string', fillable: true, required: true, default: "ok", validation: { rule: schema.string() } },
    duration_ms: { type: 'integer', fillable: true, required: true, default: 0, validation: { rule: schema.number() } },
    exit_code: { type: 'integer', fillable: true, required: true, default: 0, validation: { rule: schema.number() } },
    received_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
