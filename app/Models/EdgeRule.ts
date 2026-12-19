import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'EdgeRule',
  table: 'edge_rules',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    project_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    kind: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    source_pattern: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    target: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    status_code: { type: 'integer', fillable: true, nullable: true, validation: { rule: schema.number().optional() } },
    config_json: { type: 'text', fillable: true, required: true, default: "{}", validation: { rule: schema.string() } },
    enabled: { type: 'integer', fillable: true, required: true, default: 1, validation: { rule: schema.number() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
