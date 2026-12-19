import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'TunnelRequest',
  table: 'tunnel_requests',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    tunnel_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    method: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    path: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    headers_json: { type: 'text', fillable: true, required: true, default: "{}", validation: { rule: schema.string() } },
    body_text: { type: 'text', fillable: true, required: true, default: "", validation: { rule: schema.string() } },
    status_code: { type: 'integer', fillable: true, required: true, default: 200, validation: { rule: schema.number() } },
    received_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
