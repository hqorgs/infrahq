import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'IdempotencyKey',
  table: 'idempotency_keys',
  primaryKey: 'id',
  autoIncrement: false,
  indexes: [
    { name: 'idempotency_keys_scope_unique', columns: ["team_id","route_key","idempotency_key"], unique: true },
  ],
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    route_key: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    idempotency_key: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    status_code: { type: 'integer', fillable: true, required: true, validation: { rule: schema.number() } },
    response_json: { type: 'text', fillable: true, required: true, validation: { rule: schema.string() } },
    expires_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
