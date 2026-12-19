import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'DeployFreeze',
  table: 'deploy_freezes',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    project_id: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    reason: { type: 'text', fillable: true, required: true, validation: { rule: schema.string() } },
    starts_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    ends_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    allow_owner_override: { type: 'integer', fillable: true, required: true, default: 1, validation: { rule: schema.number() } },
    active: { type: 'integer', fillable: true, required: true, default: 1, validation: { rule: schema.number() } },
    created_by: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
