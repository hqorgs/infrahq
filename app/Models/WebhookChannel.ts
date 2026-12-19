import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'WebhookChannel',
  table: 'webhook_channels',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    channel: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    label: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    target_masked: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    url_encrypted: { type: 'text', fillable: true, nullable: true, hidden: true, validation: { rule: schema.string().optional() } },
    signing_secret_encrypted: { type: 'text', fillable: true, nullable: true, hidden: true, validation: { rule: schema.string().optional() } },
    events_json: { type: 'text', fillable: true, required: true, validation: { rule: schema.string() } },
    last_tested_at: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    last_status: { type: 'integer', fillable: true, nullable: true, validation: { rule: schema.number().optional() } },
  },
})
