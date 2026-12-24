import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'AuditLog',
  table: 'audit_logs',
  primaryKey: 'id',
  autoIncrement: false,
  indexes: [
    { name: 'audit_logs_recent_idx', columns: ["team_id","created_at"] },
  ],
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
    useSearch: { displayable: ["id","actor","action","target_type","target_id"], searchable: ["actor","action","target_type","target_id"], sortable: ['id'] },
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    actor: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    role: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    action: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    target_type: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    target_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    metadata_json: { type: 'text', fillable: true, required: true, default: "{}", validation: { rule: schema.string() } },
    prev_hash: { type: 'string', fillable: true, required: true, default: "GENESIS", validation: { rule: schema.string() } },
    entry_hash: { type: 'string', fillable: true, required: true, default: "", validation: { rule: schema.string() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
