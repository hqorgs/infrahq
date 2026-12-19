import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'ApiToken',
  table: 'api_tokens',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    label: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    token_hash: { type: 'string', fillable: true, required: true, unique: true, hidden: true, validation: { rule: schema.string() } },
    role: { type: 'string', fillable: true, required: true, default: "operator", validation: { rule: schema.string() } },
    scopes_json: { type: 'text', fillable: true, required: true, default: "[\"*\"]", validation: { rule: schema.string() } },
    expires_at: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    revoked_at: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    last_used_at: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
