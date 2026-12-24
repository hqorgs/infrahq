/**
 * Hands the keys that sign a Mac release to the later steps of a GitHub job.
 * They are kept encrypted in `.env.production`, and DOTENV_PRIVATE_KEY_PRODUCTION opens it.
 */
import { appendFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { getEnv } from '@stacksjs/env'

/** No Mac app can be signed without these. */
export const REQUIRED_KEYS = ['APPLE_APPLICATION_CERTIFICATE', 'APPLE_CERTIFICATE_PASSWORD'] as const
/** The workflow falls back to a GitHub secret for any of these that is not in the file. */
export const OPTIONAL_KEYS = ['APP_STORE_CONNECT_API_KEY_ID', 'APP_STORE_CONNECT_API_ISSUER_ID', 'APP_STORE_CONNECT_API_KEY', 'PANTRY_TOKEN'] as const

type Values = Record<string, string>

export function readReleaseKeys(file = '.env.production', cwd?: string): Values {
  const all = getEnv(undefined, { file, cwd, format: 'json' })
  if (!all.success || !all.output)
    throw new Error(`${file} cannot be read. DOTENV_PRIVATE_KEY_PRODUCTION has to be the key in .env.keys.`)
  const values = JSON.parse(all.output) as Values
  const found: Values = {}
  for (const name of [...REQUIRED_KEYS, ...OPTIONAL_KEYS]) {
    // A key that went through a dotenv file may have its line breaks written out.
    const value = values[name]?.replaceAll('\\n', '\n').trim()
    if (value?.startsWith('encrypted:'))
      throw new Error(`${name} in ${file} cannot be decrypted. DOTENV_PRIVATE_KEY_PRODUCTION has to be the key in .env.keys.`)
    if (value)
      found[name] = value
  }
  const missing = REQUIRED_KEYS.filter(name => !found[name])
  if (missing.length)
    throw new Error(`${file} has no ${missing.join(' and no ')}.`)
  return found
}

/** GitHub hides whole lines only, so each line of a key is hidden on its own. */
export function maskCommands(values: Values): string[] {
  return Object.values(values).flatMap(value => value.split(/\r?\n/)).filter(line => line.trim()).map(line => `::add-mask::${line}`)
}

export function outputLines(values: Values, boundary: string = randomUUID()): string {
  return Object.entries(values).map(([name, value]) => `${name}<<${boundary}\n${value}\n${boundary}\n`).join('')
}

if (import.meta.main) {
  try {
    const output = process.env.GITHUB_OUTPUT
    if (!output)
      throw new Error('GITHUB_OUTPUT is not set. This runs in a GitHub job.')
    const values = readReleaseKeys()
    for (const command of maskCommands(values))
      console.log(command)
    appendFileSync(output, outputLines(values))
    console.log(`Read from .env.production: ${Object.keys(values).join(', ')}`)
  }
  catch (error) {
    console.log(`::error::${error instanceof Error ? error.message : error}`)
    process.exitCode = 1
  }
}
