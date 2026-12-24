import { defineCommand } from '@stacksjs/cli'
import { createPasswordResetLink } from '../Services/PasswordResetService'

export default defineCommand({
  name: 'infra:reset-password',
  description: 'Make a link that lets someone choose a new password',
  options: {
    '--email <address>': 'The address they sign in with',
  },
  handle(options) {
    const email = String(options.email || '').trim()
    if (!email) {
      console.error('Say whose: ./buddy infra:reset-password --email you@example.com')
      process.exitCode = 1
      return
    }
    const link = createPasswordResetLink(email)
    if (!link) {
      console.error(`Nobody has an account with ${email} on this install.`)
      process.exitCode = 1
      return
    }
    console.log(`Give this link to ${link.email}. It works once, for ${link.minutes} minutes:\n\n${link.url}`)
  },
})
