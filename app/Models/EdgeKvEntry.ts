import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'EdgeKvEntry',
  table: 'edge_kv_entries',
  primaryKey: 'id',
  autoIncrement: false,
  indexes: [
    { name: 'edge_kv_entries_scope_unique', columns: ["team_id","project_id","namespace","key"], unique: true },
  ],
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    project_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    namespace: { type: 'string', fillable: true, required: true, default: "default", validation: { rule: schema.string() } },
    key: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    value_json: { type: 'text', fillable: true, required: true, validation: { rule: schema.string() } },
    updated_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
