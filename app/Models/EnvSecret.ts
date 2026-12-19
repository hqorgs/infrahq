import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'EnvSecret',
  table: 'env_secrets',
  primaryKey: 'id',
  autoIncrement: false,
  indexes: [
    { name: 'env_secrets_scope_key_unique', columns: ["team_id","project_id","scope","key"], unique: true },
  ],
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    project_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    scope: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    key: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    value_encrypted: { type: 'text', fillable: true, required: true, hidden: true, validation: { rule: schema.string() } },
    masked_value: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    version: { type: 'integer', fillable: true, required: true, default: 1, validation: { rule: schema.number() } },
    updated_by: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    updated_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
