import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'KvOverride',
  table: 'kv_overrides',
  primaryKey: ["team_id","namespace","item_key"] as unknown as string,
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    namespace: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    item_key: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    value: { type: 'text', fillable: true, required: true, validation: { rule: schema.string() } },
    updated_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
