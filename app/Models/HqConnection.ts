import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'HqConnection',
  table: 'hq_connections',
  primaryKey: 'id',
  autoIncrement: false,
  indexes: [
    { name: 'hq_connections_team_service_unique', columns: ["team_id","service"], unique: true },
  ],
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    service: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    url: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    project_slug: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    key_encrypted: { type: 'text', fillable: true, nullable: true, hidden: true, validation: { rule: schema.string().optional() } },
    read_key_encrypted: { type: 'text', fillable: true, nullable: true, hidden: true, validation: { rule: schema.string().optional() } },
    status: { type: 'string', fillable: true, required: true, default: "connected", validation: { rule: schema.string() } },
    connected_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
