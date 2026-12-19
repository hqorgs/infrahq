import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'CloudAccount',
  table: 'cloud_accounts',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
    useSearch: { displayable: ["id","label","provider","region"], searchable: ["label","provider","region"], sortable: ['id'] },
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    provider: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    label: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    region: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    allow_write_actions: { type: 'integer', fillable: true, required: true, default: 0, validation: { rule: schema.number() } },
    encrypted_creds: { type: 'text', fillable: true, required: true, hidden: true, validation: { rule: schema.string() } },
    status: { type: 'string', fillable: true, required: true, default: "connected", validation: { rule: schema.string() } },
    last_error: { type: 'text', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    last_synced_at: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
