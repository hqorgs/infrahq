import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'WebhookDelivery',
  table: 'webhook_deliveries',
  primaryKey: 'id',
  autoIncrement: false,
  indexes: [
    { name: 'webhook_deliveries_recent_idx', columns: ["team_id","delivered_at"] },
  ],
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    webhook_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    event: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    status_code: { type: 'integer', fillable: true, required: true, validation: { rule: schema.number() } },
    ok: { type: 'integer', fillable: true, required: true, validation: { rule: schema.number() } },
    latency_ms: { type: 'integer', fillable: true, required: true, validation: { rule: schema.number() } },
    error: { type: 'text', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    delivered_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
