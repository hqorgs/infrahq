import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'DemoSandbox',
  table: 'demo_sandboxes',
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
    name: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    branch: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    url: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    status: { type: 'string', fillable: true, required: true, default: "active", validation: { rule: schema.string() } },
    expires_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
