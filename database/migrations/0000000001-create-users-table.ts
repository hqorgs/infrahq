import { Schema } from '@stacksjs/database'

export default async () => {
  await Schema.create('users', (table) => {
    table.id()
    table.uuid().nullable().unique()
    table.string('name')
    table.string('email').unique()
    table.string('password')
    table.string('avatar').nullable()
    table.timestamp('email_verified_at').nullable()
    table.rememberToken()
    table.timestamp('password_changed_at').nullable()
    table.timestamp('last_login_at').nullable()
    table.timestamp('disabled_at').nullable()
    table.string('two_factor_secret').nullable()
    table.boolean('two_factor_enabled').default(false)
    table.bigInteger('two_factor_last_used_step').nullable()
    table.timestamps()
  })
}
