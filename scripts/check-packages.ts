/**
 * Packs the two npm packages as `npm publish` would, installs the tarballs
 * into an empty folder, and runs them with Node: the proof that what would
 * be published works for someone who has nothing of this repository.
 *
 *   bun scripts/build-packages.ts && bun scripts/check-packages.ts
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..')
const tmp = mkdtempSync(join(tmpdir(), 'infrahq-packages-'))
const failures: string[] = []

function check(what: string, ok: boolean, got?: unknown): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${String(got).slice(0, 600)}`}`)
  if (!ok)
    failures.push(what)
}

function run(command: string[], cwd: string): { code: number, out: string, stdout: string } {
  // npm is given its own cache and no user configuration, so nothing of the
  // machine this runs on (a registry token, a proxy) takes part.
  const result = Bun.spawnSync(command, { cwd, stdout: 'pipe', stderr: 'pipe', env: { PATH: process.env.PATH ?? '', HOME: tmp, npm_config_cache: join(tmp, 'cache'), npm_config_userconfig: join(tmp, 'npmrc'), NO_COLOR: '1' } })
  return { code: result.exitCode, out: `${result.stdout}${result.stderr}`, stdout: String(result.stdout) }
}

try {
  const tarballs: Record<string, string> = {}
  for (const name of ['sdk', 'forge-cli']) {
    const dir = join(ROOT, 'packages', name)
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    const packed = run(['npm', 'pack', '--json', '--pack-destination', tmp], dir)
    // npm 12 reports an object keyed by package name; earlier versions, a list.
    const parsed = packed.code === 0 ? JSON.parse(packed.stdout) : null
    const report = parsed && (Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0]) as { filename: string, files: Array<{ path: string }> } | null
    const files = (report?.files ?? []).map(file => file.path)
    check(`${manifest.name} packs`, packed.code === 0, packed.out)
    check(`${manifest.name} ships its build, its readme and nothing from src`, files.includes('README.md') && files.some(file => file.startsWith('dist/')) && !files.some(file => file.startsWith('src/')), files.join(', '))
    // Both are ports of MIT code, whose notice has to travel with every copy.
    const licence = files.includes('LICENSE') ? readFileSync(join(dir, 'LICENSE'), 'utf8') : ''
    check(`${manifest.name} ships its licence with Laravel's notice`, licence.includes('Copyright (c) 2026 InfraHQ') && licence.includes('Copyright (c) Taylor Otwell'), files.join(', '))
    tarballs[name] = join(tmp, report?.filename ?? '')
  }

  const app = join(tmp, 'app')
  mkdirSync(app)
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'consumer', private: true, type: 'module' }))
  const installed = run(['npm', 'install', '--no-audit', '--no-fund', '--offline', tarballs.sdk!, tarballs['forge-cli']!], app)
  // Neither package has a dependency, so the install needs no network at all.
  check('both install into an empty project with no network', installed.code === 0, installed.out)

  writeFileSync(join(app, 'use.mjs'), `
import { Forge, InfraHqClient, verifyStandardWebhookV2Signature } from '@infrahq/sdk'
import { CursorPaginator, Server, ValidationException } from '@infrahq/sdk/forge'
const seen = []
const forge = new Forge('token', { baseUrl: 'https://infrahq.example/api/forge', fetch: async (url, init) => {
  seen.push([init.method, String(url), init.headers.Authorization ?? init.headers.authorization])
  return new Response(JSON.stringify({ data: [{ id: '7', type: 'servers', attributes: { name: 'web-1', ip_address: '203.0.113.7' } }], links: {}, meta: {} }), { headers: { 'content-type': 'application/vnd.api+json' } })
} })
const servers = await forge.servers('acme')
console.log(JSON.stringify({ seen, paginator: servers instanceof CursorPaginator, server: servers.items()[0] instanceof Server, name: servers.items()[0].name, ip: servers.items()[0].ipAddress, others: [typeof InfraHqClient, typeof verifyStandardWebhookV2Signature, typeof ValidationException], serialised: JSON.stringify(servers.items()[0]) + JSON.stringify(forge) + JSON.stringify(new InfraHqClient({ apiKey: 'token' })) }))
`)
  const used = run(['node', 'use.mjs'], app)
  let result: any = null
  try {
    result = JSON.parse(used.stdout)
  }
  catch {}
  check('Node imports the SDK and its Forge client makes the request', result?.seen?.[0]?.[0] === 'GET' && result.seen[0][1].startsWith('https://infrahq.example/api/forge/orgs/acme/servers') && result.seen[0][2] === 'Bearer token', used.out)
  check('the response comes back as the SDK\'s own classes', result?.paginator === true && result.server === true && result.name === 'web-1' && result.ip === '203.0.113.7', used.out)
  check('no resource or client carries the token into JSON', typeof result?.serialised === 'string' && !result.serialised.includes('token'), result?.serialised)

  // A CommonJS project, and require(), find the package through its default condition.
  writeFileSync(join(app, 'use.cjs'), `
const sdk = require('@infrahq/sdk')
const forge = require('@infrahq/sdk/forge')
console.log(typeof sdk.Forge, typeof forge.Server)
`)
  const required = run(['node', 'use.cjs'], app)
  check('require() loads both entry points', required.code === 0 && required.stdout.trim() === 'function function', required.out)

  writeFileSync(join(app, 'types.ts'), `
import type { Server } from '@infrahq/sdk/forge'
import { Forge } from '@infrahq/sdk'
const forge = new Forge('token')
const first: Server | undefined = (await forge.servers('acme')).items()[0]
export const name: string | null | undefined = first?.name
// @ts-expect-error a server has no such method
forge.noSuchMethod()
`)
  for (const resolution of ['bundler', 'nodenext']) {
    const typed = Bun.spawnSync(['bunx', 'tsc', '--ignoreConfig', '--noEmit', '--strict', '--skipLibCheck', '--target', 'esnext', '--module', resolution === 'nodenext' ? 'nodenext' : 'esnext', '--moduleResolution', resolution, '--types', 'node', '--typeRoots', join(ROOT, 'node_modules/@types'), join(app, 'types.ts')], { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' })
    check(`its types resolve and check under ${resolution} resolution`, typed.exitCode === 0, `${typed.stdout}${typed.stderr}`)
  }

  const version = JSON.parse(readFileSync(join(ROOT, 'packages/forge-cli/package.json'), 'utf8')).version
  const binary = run(['node', join(app, 'node_modules/.bin/forge'), '--version'], app)
  check('the installed forge binary runs under Node and reports the package version', binary.code === 0 && binary.out.trim() === `InfraHQ Forge CLI ${version}`, binary.out)
  const alias = run(['node', join(app, 'node_modules/.bin/infrahq-forge'), 'organization:list'], app)
  check('infrahq-forge is the same program, and asks for a login first', alias.code === 1 && alias.out.includes('Please authenticate using the \'login\' command before proceeding.'), alias.out)
}
finally {
  rmSync(tmp, { recursive: true, force: true })
}

console.log(failures.length ? `\n${failures.length} failed` : '\nall good')
process.exit(failures.length ? 1 : 0)
