import { afterAll, describe, expect, test } from 'bun:test'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { UPGRADE_STEPS } from '../../app/Commands/InfraUpgrade'
import { APP_VERSION } from '../../app/Support/version'
import { assetName, renderHomebrewFormula, TARGETS, type StandaloneTarget } from '../../scripts/build-standalone'
import { syncVersion } from '../../scripts/sync-version'

const ROOT = resolve(import.meta.dir, '../..')
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8')
const copy = mkdtempSync(join(tmpdir(), 'infrahq-release-'))
afterAll(() => rmSync(copy, { recursive: true, force: true }))

describe('versions', () => {
  test('one version is carried into every deployment file', () => {
    for (const file of ['package.json', 'deploy', 'packages/terraform-provider', 'resources/native', '.github/workflows'])
      cpSync(join(ROOT, file), join(copy, file), { recursive: true })
    writeFileSync(join(copy, 'package.json'), JSON.stringify({ version: '9.8.7-rc.1' }))

    const files = ['deploy/helm/infrahq/Chart.yaml', 'deploy/podman/infrahq.container', 'packages/terraform-provider/schema.json', 'resources/native/Main.stx', 'resources/native/desktop-sync.ts', '.github/workflows/desktop-release.yml']
    expect(syncVersion({ root: copy, check: true })).toEqual(files)
    expect(readFileSync(join(copy, files[0]!), 'utf8')).not.toContain('9.8.7')
    expect(syncVersion({ root: copy })).toEqual(files)
    expect(syncVersion({ root: copy, check: true })).toEqual([])
    expect(readFileSync(join(copy, files[0]!), 'utf8')).toContain('version: 9.8.7-rc.1\nappVersion: "9.8.7-rc.1"')
    expect(readFileSync(join(copy, files[1]!), 'utf8')).toContain('Image=ghcr.io/hqorgs/infrahq:9.8.7-rc.1\n')
    expect(JSON.parse(readFileSync(join(copy, files[2]!), 'utf8')).version).toBe('9.8.7-rc.1')
    expect(readFileSync(join(copy, files[3]!), 'utf8')).toContain('v9.8.7-rc.1 · Read-Only Default')
    expect(readFileSync(join(copy, files[4]!), 'utf8')).toContain('9.8.7-rc.1')
  })

  test('the app reports the version in package.json', () => {
    expect(APP_VERSION).toBe(JSON.parse(read('package.json')).version)
  })
})

describe('what a release offers', () => {
  test('the Homebrew formula names the file and checksum of each platform', () => {
    const sums = Object.fromEntries(TARGETS.map((target, i) => [target, String(i).repeat(64)])) as Record<StandaloneTarget, string>
    const formula = renderHomebrewFormula('2.0.0', sums)
    for (const target of TARGETS)
      expect(formula).toContain(`releases/download/v2.0.0/${assetName(target)}"\n      sha256 "${sums[target]}"`)
  })

  test('the container runs the production server as a user, not as root', () => {
    const dockerfile = read('Dockerfile')
    expect(dockerfile).toContain('CMD ["bun", "scripts/serve-production.ts"]')
    expect(dockerfile).toMatch(/^USER 1000:1000$/m)
    expect(dockerfile).not.toContain('"dev"')
  })

  test('the Helm chart runs one pod on one volume', () => {
    const deployment = read('deploy/helm/infrahq/templates/deployment.yaml')
    expect(deployment).toMatch(/^ {2}replicas: 1$/m)
    expect(deployment).toContain('type: Recreate')
    expect(read('deploy/helm/infrahq/values.yaml')).not.toMatch(/replicaCount|autoscaling|postgres/)
  })

  test('the installer is valid, asks for root and starts the production server', () => {
    const script = join(ROOT, 'scripts/install.sh')
    expect(Bun.spawnSync(['bash', '-n', script]).exitCode).toBe(0)
    expect(read('scripts/install.sh')).toContain('scripts/serve-production.ts')
    expect(read('scripts/install.sh').trimEnd()).toEndWith('main "$@"')
    if (process.platform !== 'linux')
      expect(Bun.spawnSync(['bash', script], { stderr: 'pipe' }).stderr.toString()).toContain('This installs on Linux')
  })

  test('the upgrade steps back the data up first', () => {
    expect(UPGRADE_STEPS.server[0]).toStartWith('cp -a /var/lib/infrahq')
  })
})
