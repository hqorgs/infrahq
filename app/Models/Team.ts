import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'Team',
  table: 'teams',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
    useSearch: { displayable: ["id","name","slug"], searchable: ["name","slug"], sortable: ['id'] },
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    slug: { type: 'string', fillable: true, required: true, unique: true, validation: { rule: schema.string() } },
    name: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    created_by: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
