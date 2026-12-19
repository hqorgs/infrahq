import { defineModel } from '@stacksjs/orm'
import { schema } from '@stacksjs/validation/runtime'

export default defineModel({
  name: 'AppUser',
  table: 'app_users',
  primaryKey: 'id',
  autoIncrement: false,
  traits: {
    useTimestamps: false,
  },
  attributes: {
    id: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    email: { type: 'string', fillable: true, required: true, unique: true, validation: { rule: schema.string() } },
    name: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
    password_hash: { type: 'text', fillable: true, required: true, hidden: true, validation: { rule: schema.string() } },
    totp_secret_encrypted: { type: 'text', fillable: true, nullable: true, hidden: true, validation: { rule: schema.string().optional() } },
    passkey_credential_id: { type: 'string', fillable: true, nullable: true, validation: { rule: schema.string().optional() } },
    created_at: { type: 'string', fillable: true, required: true, validation: { rule: schema.string() } },
  },
})
