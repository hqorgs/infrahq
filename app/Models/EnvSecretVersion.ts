import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'EnvSecretVersion',
  table: 'env_secret_versions',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    project_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    scope: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    key: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    version: { type: 'integer', fillable: true, required: true, validation: { rule: schema.number() } },
    value_encrypted: { type: 'text', fillable: true, required: true, hidden: true, validation: { rule: schema.string() } },
    masked_value: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    updated_by: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
