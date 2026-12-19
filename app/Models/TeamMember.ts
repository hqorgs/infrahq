import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'TeamMember',
  table: 'team_members',
  primaryKey: 'id',
  autoIncrement: false,
  indexes: [
    { name: 'team_members_team_email_unique', columns: ["team_id","email"], unique: true },
  ],
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    user_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    email: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    role: { type: 'string', fillable: true, required: true, default: "viewer", validation: { rule: schema.string() } },
    joined_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
