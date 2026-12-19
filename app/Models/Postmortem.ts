import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'Postmortem',
  table: 'postmortems',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    belongsToTenant: true,
    useSearch: { displayable: ["id","title","severity"], searchable: ["title","severity"], sortable: ['id'] },
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    team_id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    title: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    severity: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    window_start: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    window_end: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    markdown: { type: 'text', fillable: true, required: true, validation: { rule: schema.string() } },
    created_by: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
