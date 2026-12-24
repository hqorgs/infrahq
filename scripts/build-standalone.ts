#!/usr/bin/env bun
/**
 * Builds what a release offers for download: the `infrahq-forge` command as one
 * file per platform that needs no Node or Bun, its checksums and the Homebrew
 * formula that installs it.
 *
 *   bun scripts/build-standalone.ts                      every platform, into dist/
 *   bun scripts/build-standalone.ts --target=linux-x64   one of them
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import process from 'node:process'
import { APP_VERSION } from '../app/Support/version'

const ROOT = resolve(import.meta.dir, '..')
export const TARGETS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64'] as const
export type StandaloneTarget = typeof TARGETS[number]

export const assetName = (target: StandaloneTarget) => `infrahq-forge-${target}`

/** Compiles the command for one platform. It ignores the bunfig.toml and .env of the folder it is run in. */
export async function buildStandalone(target: StandaloneTarget, outdir: string): Promise<string> {
  mkdirSync(outdir, { recursive: true })
  const outfile = join(outdir, assetName(target))
  const build = Bun.spawn(['bun', 'build', '--compile', '--minify', '--no-compile-autoload-bunfig', '--no-compile-autoload-dotenv', `--target=bun-${target}`, join(ROOT, 'packages/forge-cli/src/cli.ts'), '--outfile', outfile], { stdout: 'ignore', stderr: 'pipe' })
  if (await build.exited !== 0)
    throw new Error(`Could not build ${assetName(target)}: ${await new Response(build.stderr).text()}`)
  return outfile
}

/** The formula for `brew install`, naming the exact files of this release. */
export function renderHomebrewFormula(version: string, sha256: Record<StandaloneTarget, string>): string {
  const pick = (target: StandaloneTarget) => [
    `      url "https://github.com/hqorgs/infrahq/releases/download/v${version}/${assetName(target)}"`,
    `      sha256 "${sha256[target]}"`,
  ].join('\n')
  const system = (name: string, arm: StandaloneTarget, intel: StandaloneTarget) =>
    `  on_${name} do\n    on_arm do\n${pick(arm)}\n    end\n    on_intel do\n${pick(intel)}\n    end\n  end`
  return `class InfrahqForge < Formula
  desc "Laravel Forge CLI commands for servers managed by InfraHQ"
  homepage "https://infrahq.org"
  version "${version}"
  license "MIT"

${system('macos', 'darwin-arm64', 'darwin-x64')}

${system('linux', 'linux-arm64', 'linux-x64')}

  def install
    bin.install Dir["infrahq-forge-*"].first => "infrahq-forge"
  end

  test do
    system bin/"infrahq-forge", "--version"
  end
end
`
}

const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')

if (import.meta.main) {
  const outdir = join(ROOT, 'dist')
  const only = process.argv.find(arg => arg.startsWith('--target='))?.slice('--target='.length)
  if (only && !TARGETS.includes(only as StandaloneTarget))
    throw new Error(`Unknown target "${only}". Choose one of ${TARGETS.join(', ')}.`)
  const sums = {} as Record<StandaloneTarget, string>
  for (const target of only ? [only as StandaloneTarget] : TARGETS) {
    const file = await buildStandalone(target, outdir)
    sums[target] = sha256(file)
    console.log(`${sums[target]}  ${basename(file)}`)
  }
  if (!only)
    writeFileSync(join(outdir, 'infrahq-forge.rb'), renderHomebrewFormula(APP_VERSION, sums))
}
