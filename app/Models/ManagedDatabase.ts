import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'ManagedDatabase',
  table: 'managed_databases',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
    useSearch: { displayable: ["id","name","engine","provider","region"], searchable: ["name","engine","provider","region"], sortable: ['id'] },
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    provider: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    name: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    engine: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    version: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    region: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    tier: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    size_gb: { type: 'integer', fillable: true, required: true, default: 20, validation: { rule: schema.number() } },
    status: { type: 'string', fillable: true, required: true, default: "running", validation: { rule: schema.string() } },
    parent_db_id: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    branch_name: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    backup_schedule: { type: 'string', fillable: true, required: true, default: "0 3 * * *", validation: { rule: schema.string() } },
    last_backup_at: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    monthly_cents: { type: 'integer', fillable: true, required: true, default: 0, validation: { rule: schema.number() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
