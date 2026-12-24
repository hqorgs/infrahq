import process from 'node:process'

const LOCAL_ENVIRONMENTS = new Set(['local', 'development', 'dev', 'test', 'testing'])
const PRODUCTION_ENVIRONMENTS = new Set(['production', 'prod'])

/**
 * Whether this process runs where people develop and test.
 *
 * Shortcuts that would be holes on a real install hang on this answer, so an
 * install that names no environment, or names production anywhere, gets "no".
 */
export function isLocalEnvironment(): boolean {
  const names = [process.env.APP_ENV, process.env.NODE_ENV].map(name => (name || '').trim().toLowerCase())
  if (names.some(name => PRODUCTION_ENVIRONMENTS.has(name)))
    return false
  return LOCAL_ENVIRONMENTS.has(names.find(Boolean) || '')
}
