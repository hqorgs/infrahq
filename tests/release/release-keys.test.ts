import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { setEnv } from '@stacksjs/env'
import cloud from '../../config/cloud'
import { maskCommands, OPTIONAL_KEYS, outputLines, readReleaseKeys, REQUIRED_KEYS } from '../../scripts/release-keys'

const ROOT = resolve(import.meta.dir, '../..')
const SCRIPT = join(ROOT, 'scripts/release-keys.ts')
const dir = mkdtempSync(join(tmpdir(), 'infrahq-keys-'))
const PEM = '-----BEGIN PRIVATE KEY-----\nbGluZSBvbmU\nbGluZSB0d28\n-----END PRIVATE KEY-----'
let privateKey = ''

beforeAll(() => {
  writeFileSync(join(dir, '.env.production'), '')
  for (const [name, value] of Object.entries({ APPLE_APPLICATION_CERTIFICATE: 'Y2VydA==', APPLE_CERTIFICATE_PASSWORD: 'pass word', APP_STORE_CONNECT_API_KEY: PEM.replaceAll('\n', '\\n'), APP_KEY: 'not for the release' }))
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
    expect(log).toContain('Read from .env.production: APPLE_APPLICATION_CERTIFICATE, APPLE_CERTIFICATE_PASSWORD, APP_STORE_CONNECT_API_KEY')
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

  test('a file without a certificate is refused by name', () => {
    writeFileSync(join(dir, '.env.none'), 'APP_NAME="InfraHQ"\n')
    expect(() => readReleaseKeys('.env.none', dir)).toThrow('.env.none has no APPLE_APPLICATION_CERTIFICATE and no APPLE_CERTIFICATE_PASSWORD.')
  })

  test('several lines survive the way GitHub passes them on', () => {
    expect(outputLines({ A: 'one\ntwo' }, 'END')).toBe('A<<END\none\ntwo\nEND\n')
    expect(maskCommands({ A: 'one\n\ntwo' })).toEqual(['::add-mask::one', '::add-mask::two'])
  })
})

describe('.env.production, which anybody can read', () => {
  const lines = readFileSync(join(ROOT, '.env.production'), 'utf8').split('\n').filter(line => /^\s*(?:export )?\w+=/.test(line))

  test('holds the certificate, and nothing that is not encrypted', () => {
    for (const name of REQUIRED_KEYS)
      expect(lines.some(line => line.startsWith(`${name}=`))).toBe(true)
    expect(lines.filter(line => !/^\w+="?encrypted:/.test(line)).map(line => line.split('=')[0])).toEqual(['DOTENV_PUBLIC_KEY_PRODUCTION'])
  })

  test('no deploy sends the signing keys to a server', () => {
    // Stacks itself holds back the Pantry token.
    expect(cloud.deployOnlyEnv).toEqual([...REQUIRED_KEYS, ...OPTIONAL_KEYS.filter(name => name !== 'PANTRY_TOKEN')])
  })
})
