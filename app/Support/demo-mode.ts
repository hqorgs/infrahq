import process from 'node:process'
import { isLocalEnvironment } from './environment'

/**
 * Whether this install shows the sample workspace: its fake accounts, servers
 * and deployments, and the well known tokens that go with them.
 *
 * On by default where people develop and test, and off everywhere else.
 * `INFRAHQ_DEMO_DATA=1` or `0` decides it outright.
 */
export function isDemoDataEnabled(): boolean {
  if (process.env.INFRAHQ_DEMO_DATA === '1')
    return true
  if (process.env.INFRAHQ_DEMO_DATA === '0')
    return false
  return isLocalEnvironment()
}
