import process from 'node:process'

const DEMO_ENVIRONMENTS = new Set(['local', 'development', 'dev', 'test', 'testing'])

/**
 * Whether this install shows the sample workspace: its fake accounts, servers
 * and deployments, and the well known tokens that go with them.
 *
 * On by default where people develop and test, and off everywhere else, which
 * includes an install that names no environment. `INFRAHQ_DEMO_DATA=1` or `0`
 * decides it outright.
 */
export function isDemoDataEnabled(): boolean {
  if (process.env.INFRAHQ_DEMO_DATA === '1')
    return true
  if (process.env.INFRAHQ_DEMO_DATA === '0')
    return false
  const environment = (process.env.APP_ENV || process.env.NODE_ENV || '').trim().toLowerCase()
  return DEMO_ENVIRONMENTS.has(environment)
}
