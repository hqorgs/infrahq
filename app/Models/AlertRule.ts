import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'AlertRule',
  table: 'alert_rules',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    name: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    provider: { type: 'string', fillable: true, required: true, default: "all", validation: { rule: schema.string() } },
    metric: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    operator: { type: 'string', fillable: true, required: true, default: "gt", validation: { rule: schema.string() } },
    threshold: { type: 'float', fillable: true, required: true, validation: { rule: schema.number() } },
    window_minutes: { type: 'integer', fillable: true, required: true, default: 5, validation: { rule: schema.number() } },
    enabled: { type: 'integer', fillable: true, required: true, default: 1, validation: { rule: schema.number() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
