import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'BackupSnapshot',
  table: 'backup_snapshots',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    target_type: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    target_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    target_name: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    destination: { type: 'string', fillable: true, required: true, default: "r2", validation: { rule: schema.string() } },
    encrypted: { type: 'integer', fillable: true, required: true, default: 1, validation: { rule: schema.number() } },
    size_mb: { type: 'integer', fillable: true, required: true, default: 0, validation: { rule: schema.number() } },
    status: { type: 'string', fillable: true, required: true, default: "completed", validation: { rule: schema.string() } },
    verified_at: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
