import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'Daemon',
  table: 'daemons',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    server_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    name: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    command: { type: 'text', fillable: true, required: true, validation: { rule: schema.string() } },
    user: { type: 'string', fillable: true, required: true, default: "infrahq", validation: { rule: schema.string() } },
    replicas: { type: 'integer', fillable: true, required: true, default: 1, validation: { rule: schema.number() } },
    memory_high_mb: { type: 'integer', fillable: true, required: true, default: 256, validation: { rule: schema.number() } },
    memory_max_mb: { type: 'integer', fillable: true, required: true, default: 512, validation: { rule: schema.number() } },
    status: { type: 'string', fillable: true, required: true, default: "running", validation: { rule: schema.string() } },
    restarts: { type: 'integer', fillable: true, required: true, default: 0, validation: { rule: schema.number() } },
    updated_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
