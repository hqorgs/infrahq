import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'FormSubmission',
  table: 'form_submissions',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, default: "team-default", validation: { rule: schema.string() } },
    project_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    form_name: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    payload_json: { type: 'text', fillable: true, required: true, validation: { rule: schema.string() } },
    spam_score: { type: 'float', fillable: true, required: true, default: 0, validation: { rule: schema.number() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
