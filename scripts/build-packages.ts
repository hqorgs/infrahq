/**
 * Builds the two packages that are published to npm, each into its own
 * `dist`:
 *
 *   @infrahq/sdk        JavaScript for Node and Bun, with type declarations
 *   @infrahq/forge-cli  one file with the SDK inside it, run by Node 20 or later
 *
 *   bun scripts/build-packages.ts
 *
 * Inside this repository both are used from source; `dist` exists only for
 * what goes to npm. `scripts/check-packages.ts` then installs the packed
 * result somewhere empty and runs it.
 */
import { chmodSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..')
const sdk = join(ROOT, 'packages/sdk')
const cli = join(ROOT, 'packages/forge-cli')

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

async function bundle(options: Parameters<typeof Bun.build>[0]): Promise<void> {
  const built = await Bun.build(options)
  if (!built.success)
    fail(built.logs.map(log => String(log)).join('\n'))
}

// --- @infrahq/sdk --------------------------------------------------------------
rmSync(join(sdk, 'dist'), { recursive: true, force: true })
await bundle({
  entrypoints: [join(sdk, 'src/index.ts'), join(sdk, 'src/forge/index.ts')],
  root: join(sdk, 'src'),
  outdir: join(sdk, 'dist'),
  target: 'node',
  format: 'esm',
  // The two entry points share the Forge client instead of each carrying a copy.
  splitting: true,
})
const types = Bun.spawnSync([
  'bunx',
  'tsc',
  '--ignoreConfig',
  join(sdk, 'src/index.ts'),
  join(sdk, 'src/forge/index.ts'),
  '--declaration',
  '--emitDeclarationOnly',
  '--outDir',
  join(sdk, 'dist'),
  '--rootDir',
  join(sdk, 'src'),
  '--target',
  'esnext',
  '--module',
  'esnext',
  '--moduleResolution',
  'bundler',
  '--skipLibCheck',
  '--types',
  'node',
], { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' })
if (types.exitCode !== 0)
  fail(`Could not write the SDK's type declarations:\n${types.stdout}${types.stderr}`)

// A declaration's relative imports get the extension Node's own resolution
// asks for, so the types load whichever way the consumer resolves modules.
function withExtensions(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory())
      withExtensions(path)
    else if (entry.name.endsWith('.d.ts'))
      writeFileSync(path, readFileSync(path, 'utf8').replace(/(from\s+|import\(\s*)(['"])(\.{1,2}\/[^'"]+?)(?<!\.js)\2/g, '$1$2$3.js$2'))
  }
}
withExtensions(join(sdk, 'dist'))

// --- @infrahq/forge-cli --------------------------------------------------------
rmSync(join(cli, 'dist'), { recursive: true, force: true })
await bundle({
  entrypoints: [join(cli, 'src/cli.ts')],
  outdir: join(cli, 'dist'),
  naming: 'forge.js',
  target: 'node',
  format: 'esm',
})
const binary = join(cli, 'dist/forge.js')
writeFileSync(binary, `#!/usr/bin/env node\n${readFileSync(binary, 'utf8').replace(/^#!.*\n/, '')}`)
chmodSync(binary, 0o755)

for (const [name, dir] of [['@infrahq/sdk', sdk], ['@infrahq/forge-cli', cli]] as const) {
  const files = readdirSync(join(dir, 'dist'), { recursive: true }).length
  console.log(`built ${name} ${JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version}: ${files} files in dist`)
}
