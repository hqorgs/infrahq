import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'User',
  table: 'users',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    name: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    email: { type: 'string', fillable: true, required: true, unique: true, validation: { rule: schema.string() } },
    password: { type: 'string', fillable: true, required: true, hidden: true, validation: { rule: schema.string() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
