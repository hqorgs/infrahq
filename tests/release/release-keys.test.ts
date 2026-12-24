import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { setEnv } from '@stacksjs/env'
import cloud from '../../config/cloud'
import { maskCommands, outputLines, readReleaseKeys, RELEASE_KEYS } from '../../scripts/release-keys'

const ROOT = resolve(import.meta.dir, '../..')
const SCRIPT = join(ROOT, 'scripts/release-keys.ts')
const dir = mkdtempSync(join(tmpdir(), 'infrahq-keys-'))
const PEM = '-----BEGIN PRIVATE KEY-----\nbGluZSBvbmU\nbGluZSB0d28\n-----END PRIVATE KEY-----'
let privateKey = ''

beforeAll(() => {
  writeFileSync(join(dir, '.env.production'), '')
  for (const [name, value] of Object.entries({ APPLE_APPLICATION_CERTIFICATE: 'Y2VydA==', APPLE_CERTIFICATE_PASSWORD: 'pass word', APP_STORE_CONNECT_API_KEY_ID: 'KEY0000001', APP_STORE_CONNECT_API_ISSUER_ID: 'issuer-1', APP_STORE_CONNECT_API_KEY: PEM.replaceAll('\n', '\\n'), PANTRY_TOKEN: 'pantry-1', APP_KEY: 'not for the release' }))
    expect(setEnv(name, value, { cwd: dir, file: '.env.production' }).success).toBe(true)
  privateKey = readFileSync(join(dir, '.env.keys'), 'utf8').match(/^DOTENV_PRIVATE_KEY_PRODUCTION="?([^"\n]+)/m)![1]!
  rmSync(join(dir, '.env.keys'))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

function run(key: string | undefined) {
  const output = join(dir, 'output')
  writeFileSync(output, '')
  const { DOTENV_PRIVATE_KEY_PRODUCTION: _, DOTENV_PRIVATE_KEY: __, ...env } = process.env
  const done = Bun.spawnSync(['bun', SCRIPT], { cwd: dir, env: { ...env, GITHUB_OUTPUT: output, ...(key ? { DOTENV_PRIVATE_KEY_PRODUCTION: key } : {}) } })
  return { code: done.exitCode, log: done.stdout.toString() + done.stderr.toString(), output: readFileSync(output, 'utf8') }
}

describe('the keys that sign a release', () => {
  test('the private key alone opens them, and each line is hidden from the log', () => {
    const { code, log, output } = run(privateKey)
    expect(log).toContain(`Read from .env.production: ${RELEASE_KEYS.join(', ')}`)
    expect(code).toBe(0)
    expect(output).toMatch(new RegExp(`^APP_STORE_CONNECT_API_KEY<<(\\S+)\\n${PEM}\\n\\1$`, 'm'))
    expect(output).not.toContain('not for the release')
    for (const line of ['Y2VydA==', 'pass word', ...PEM.split('\n')])
      expect(log.split('\n').filter(shown => shown.includes(line))).toEqual([`::add-mask::${line}`])
  })

  test('nothing is handed on without the right private key', () => {
    for (const key of [undefined, 'a'.repeat(64)]) {
      const { code, log, output } = run(key)
      expect(code).toBe(1)
      expect(log).toContain('::error::')
      expect(log).toContain('.env.keys')
      expect(output).toBe('')
    }
  })

  test('what is missing is named', () => {
    writeFileSync(join(dir, '.env.none'), RELEASE_KEYS.slice(2).map(name => `${name}="x"\n`).join(''))
    expect(() => readReleaseKeys('.env.none', dir)).toThrow('.env.none has no APPLE_APPLICATION_CERTIFICATE, APPLE_CERTIFICATE_PASSWORD.')
  })

  test('several lines survive the way GitHub passes them on', () => {
    expect(outputLines({ A: 'one\ntwo' }, 'END')).toBe('A<<END\none\ntwo\nEND\n')
    expect(maskCommands({ A: 'one\n\ntwo' })).toEqual(['::add-mask::one', '::add-mask::two'])
  })
})

describe('.env.production, which anybody can read', () => {
  const lines = readFileSync(join(ROOT, '.env.production'), 'utf8').split('\n').filter(line => /^\s*(?:export )?\w+=/.test(line))

  test('holds every key of a release, and nothing that is not encrypted', () => {
    for (const name of RELEASE_KEYS)
      expect(lines.some(line => line.startsWith(`${name}=`))).toBe(true)
    expect(lines.filter(line => !/^\w+="?encrypted:/.test(line)).map(line => line.split('=')[0])).toEqual(['DOTENV_PUBLIC_KEY_PRODUCTION'])
  })

  test('no deploy sends the signing keys to a server', () => {
    // Stacks itself holds back the Pantry token.
    expect(cloud.deployOnlyEnv).toEqual(RELEASE_KEYS.filter(name => name !== 'PANTRY_TOKEN'))
  })
})
