import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'PolicyRunbook',
  table: 'policy_runbooks',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    name: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    trigger_metric: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    threshold: { type: 'float', fillable: true, required: true, validation: { rule: schema.number() } },
    action_kind: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    cooldown_minutes: { type: 'integer', fillable: true, required: true, default: 15, validation: { rule: schema.number() } },
    enabled: { type: 'integer', fillable: true, required: true, default: 1, validation: { rule: schema.number() } },
    last_triggered_at: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
