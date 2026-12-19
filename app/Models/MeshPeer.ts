import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'MeshPeer',
  table: 'mesh_peers',
  primaryKey: 'id',
  autoIncrement: false,
  indexes: [
    { name: 'mesh_peers_team_server_unique', columns: ["team_id","server_id"], unique: true },
  ],
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    server_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    server_name: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    mesh_ip: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    public_key: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    endpoint: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    status: { type: 'string', fillable: true, required: true, default: "active", validation: { rule: schema.string() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
