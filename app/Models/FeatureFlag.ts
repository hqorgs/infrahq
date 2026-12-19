import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'FeatureFlag',
  table: 'feature_flags',
  primaryKey: 'id',
  autoIncrement: false,
  indexes: [
    { name: 'feature_flags_project_key_unique', columns: ["team_id","project_id","key"], unique: true },
  ],
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    project_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    key: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    enabled: { type: 'integer', fillable: true, required: true, default: 1, validation: { rule: schema.number() } },
    rollout_pct: { type: 'integer', fillable: true, required: true, default: 100, validation: { rule: schema.number() } },
    rules_json: { type: 'text', fillable: true, required: true, default: "[]", validation: { rule: schema.string() } },
    updated_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
