import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'CliConnectSession',
  table: 'cli_connect_sessions',
  primaryKey: 'code',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
  },
  attributes: {
    code: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    confirm_code: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    app_name: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    status: { type: 'string', fillable: true, required: true, default: "pending", validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    project_slug: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    issued_key: { type: 'text', fillable: true, nullable: true, hidden: true, validation: { rule: schema.string().optional() } },
    issued_read_key: { type: 'text', fillable: true, nullable: true, hidden: true, validation: { rule: schema.string().optional() } },
    expires_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
