import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'DevTunnel',
  table: 'dev_tunnels',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    slug: { type: 'string', fillable: true, required: true, unique: true, validation: { rule: schema.string() } },
    local_port: { type: 'integer', fillable: true, required: true, validation: { rule: schema.number() } },
    public_url: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    require_sso: { type: 'integer', fillable: true, required: true, default: 1, validation: { rule: schema.number() } },
    status: { type: 'string', fillable: true, required: true, default: "active", validation: { rule: schema.string() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
