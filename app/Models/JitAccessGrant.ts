import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'JitAccessGrant',
  table: 'jit_access_grants',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    actor_email: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    requested_role: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    reason: { type: 'text', fillable: true, required: true, validation: { rule: schema.string() } },
    status: { type: 'string', fillable: true, required: true, default: "pending", validation: { rule: schema.string() } },
    approved_by: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    expires_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
