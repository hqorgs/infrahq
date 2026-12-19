import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'TeamInvite',
  table: 'team_invites',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    email: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    role: { type: 'string', fillable: true, required: true, default: "operator", validation: { rule: schema.string() } },
    token_hash: { type: 'string', fillable: true, required: true, unique: true, hidden: true, validation: { rule: schema.string() } },
    invited_by: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    status: { type: 'string', fillable: true, required: true, default: "pending", validation: { rule: schema.string() } },
    expires_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
