/** What the sign-in page says when single sign-on did not work. The address carries only the name. */
export const SSO_FAILURES = {
  expired: 'That sign-in took too long or was already finished. Start again.',
  browser: 'That sign-in was started in another browser. Start again here.',
  off: 'Single sign-on was turned off meanwhile. Ask the owner of your workspace.',
  denied: 'Your identity provider did not let you in.',
  provider: 'Your identity provider did not answer as expected. The owner of your workspace can see why in the audit log.',
  email: 'Your identity provider did not send a verified email address. Ask whoever runs it.',
  domain: 'That account does not belong to the company this workspace is for.',
  full: 'Your workspace has no seat left. Ask its owner to add one.',
} as const

export type SsoFailure = keyof typeof SSO_FAILURES

export function ssoFailureMessage(name: string | null | undefined): string {
  return name && Object.hasOwn(SSO_FAILURES, name) ? SSO_FAILURES[name as SsoFailure] : ''
}
