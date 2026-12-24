import { beforeEach, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { buildLlmsTxt } from '../app/Support/llms-txt'
import {
  approveCliConnectSession,
  consumeCliConnectKeys,
  getCliConnectSession,
  insertCliConnectSession,
  resetStateStoreForTests,
} from '../app/Support/state-store'
import { detectLocalCapabilities, discoverLocalStacksProjects } from '../app/Desktop/local-discovery'
import { buildAiRemediationPrompt, connectCommandFor, formatMoney, loadWorkspaceProfiles } from '../resources/native/infra-client'

describe('HQ Connect Protocol, Native Client Helpers & Cross-Repo Source Upgrades', () => {
  beforeEach(() => {
    process.env.INFRAHQ_STATE_DB = ':memory:'
    resetStateStoreForTests()
  })

  it('executes full @stacksjs/hq/service cli/connect lifecycle with single-delivery key consumption', () => {
    const code = 'ihqconn_test_123'
    insertCliConnectSession({
      code,
      confirmCode: 'AB12CD',
      appName: 'My Stacks SaaS',
      status: 'pending',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      createdAt: new Date().toISOString(),
    })

    const pending = getCliConnectSession(code)
    expect(pending?.status).toBe('pending')

    const approved = approveCliConnectSession(code, 'team-default', 'my-stacks-saas', 'ihq_live_abc', 'ihq_read_xyz')
    expect(approved).toBe(true)

    const ready = getCliConnectSession(code)
    expect(ready?.status).toBe('approved')
    expect(ready?.issuedKey).toBe('ihq_live_abc')
    expect(ready?.issuedReadKey).toBe('ihq_read_xyz')

    // Keys are consumed once delivered to CLI
    consumeCliConnectKeys(code)
    const afterConsume = getCliConnectSession(code)
    expect(afterConsume?.issuedKey).toBeUndefined()
    expect(afterConsume?.issuedReadKey).toBeUndefined()
  })

  it('builds root llms.txt discovery file and validates native desktop client helpers', () => {
    const llms = buildLlmsTxt()
    expect(llms).toContain('https://infrahq.org/api/mcp')
    expect(llms).toContain('https://infrahq.org/api/cli/connect')
    expect(llms).toContain('https://infrahq.org/tools/config-converter')
    expect(llms).not.toMatch(/[—–]/)

    const profiles = loadWorkspaceProfiles()
    expect(profiles.profiles.length).toBeGreaterThanOrEqual(1)
    expect(formatMoney(80800)).toContain('808')

    // AWS SSM uses externalId (not compound resource id)
    const ssm = connectCommandFor({
      id: 'aws:stacks-prod:ec2:us-east-1:i-08a4f91e',
      externalId: 'i-08a4f91e',
      provider: 'aws',
      region: 'us-east-1',
      name: 'hq-production-app',
    })
    expect(ssm).toBe('aws ssm start-session --target i-08a4f91e --region us-east-1')

    const aiPrompt = buildAiRemediationPrompt({
      id: 'p1',
      provider: 'gcp',
      severity: 'critical',
      title: 'Public Postgres port 5432',
      remediation: 'Restrict firewall to private VPC',
    })
    expect(aiPrompt).toContain('Public Postgres port 5432')

    const caps = detectLocalCapabilities()
    expect(Array.isArray(caps.clis)).toBe(true)
    const localProjects = discoverLocalStacksProjects([join(homedir(), 'Code', 'Apps')])
    expect(Array.isArray(localProjects)).toBe(true)
  })

  it('verifies HQ federation route files exist across InfraHQ and any local sibling HQ apps', () => {
    const root = process.cwd()
    expect(existsSync(join(root, 'routes', 'hq.ts'))).toBe(true)
    expect(existsSync(join(root, 'resources', 'native', 'desktop', 'Main.stx'))).toBe(true)
    expect(existsSync(join(root, 'resources', 'native', 'desktop', 'Settings.stx'))).toBe(true)
    expect(existsSync(join(root, 'resources', 'native', 'mobile', 'Fleet.stx'))).toBe(true)
    expect(existsSync(join(root, 'config', 'mobile.ts'))).toBe(true)

    const appsRoot = join(homedir(), 'Code', 'Apps')
    for (const app of ['bughq', 'loghq', 'searchhq', 'storagehq', 'projectshq']) {
      if (existsSync(join(appsRoot, app)))
        expect(existsSync(join(appsRoot, app, 'routes', 'hq.ts'))).toBe(true)
    }
  })
})
