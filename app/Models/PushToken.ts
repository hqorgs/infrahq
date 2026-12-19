import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'PushToken',
  table: 'push_tokens',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    user_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    platform: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    token: { type: 'string', fillable: true, required: true, unique: true, validation: { rule: schema.string() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
