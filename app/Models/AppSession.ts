import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'AppSession',
  table: 'app_sessions',
  primaryKey: 'id',
  autoIncrement: false,
  indexes: [
    { name: 'app_sessions_expiry_idx', columns: ["expires_at"] },
  ],
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    user_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    token_hash: { type: 'string', fillable: true, required: true, unique: true, hidden: true, validation: { rule: schema.string() } },
    step_up_verified_at: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    expires_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
