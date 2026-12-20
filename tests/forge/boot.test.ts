/**
 * The app as it really boots: its own route registry, a real port, requests
 * over HTTP and the `forge` binary as a separate process.
 *
 * Run in a process of its own (scripts/forge-smoke.ts), because loading every
 * route the app has is not something to do inside the shared test process.
 */
import { expect, it } from 'bun:test'
import { resolve } from 'node:path'

it('serves the Forge API from the app\'s own registry and answers the forge binary', async () => {
  const child = Bun.spawn([process.execPath, resolve(import.meta.dir, '../../scripts/forge-smoke.ts')], {
    cwd: resolve(import.meta.dir, '../..'),
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    // The script gives up after 90 s by itself; this is the backstop.
    timeout: 120_000,
    killSignal: 'SIGKILL',
  })
  const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
  const failed = out.split('\n').filter(line => line.startsWith('FAIL'))
  expect(failed).toEqual([])
  expect(out).toContain('all good')
  expect(code).toBe(0)
}, 130_000)
