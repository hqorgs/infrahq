/**
 * Automated Disaster Recovery & Key-Rotation Drill (`#378`).
 * Verifies end-to-end: fresh SQLite schema init -> seed tenant data -> encrypt credentials
 * & secrets -> rotate APP_KEY from k1 to k2 -> verify 100% decryption -> verify unbroken
 * SHA-256 audit log hash chain. Exits non-zero on any anomaly.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProject, setProjectSecret, triggerDeployment } from '../app/Services/DeploymentEngineService'
import { provisionServer } from '../app/Services/ForgeServerService'
import { decryptString, encryptSecretJson } from '../app/Support/crypto'
import {
  insertStoredAccount,
  listEnvSecrets,
  resetStateStoreForTests,
  rotateAllEncryptedEnvelopes,
  verifyAuditLogChain,
} from '../app/Support/state-store'

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'infrahq-dr-drill-'))
  const oldKey = 'dr-drill-initial-key-0123456789abcdef'
  const newKey = 'dr-drill-rotated-key-fedcba9876543210'
  try {
    process.env.INFRAHQ_STATE_DB = join(dir, 'dr-drill.sqlite')
    process.env.APP_KEY = oldKey
    resetStateStoreForTests()

    const ctx = {
      authenticated: true,
      userId: 'dr-drill',
      actorEmail: 'dr@infrahq.org',
      teamId: 'team-dr',
      role: 'owner' as const,
      authMethod: 'local-dev' as const,
      scopes: ['*'],
    }

    insertStoredAccount({
      id: 'acc-dr-1',
      teamId: 'team-dr',
      provider: 'hetzner',
      label: 'dr-eu',
      region: 'fsn1',
      allowWriteActions: true,
      encryptedCreds: encryptSecretJson({ token: 'hcloud_dr_token_0123456789' }, oldKey, 'k1'),
      status: 'connected',
      createdAt: new Date().toISOString(),
    })

    const srv = provisionServer({ name: 'dr-node-1', provider: 'hetzner', region: 'fsn1' }, ctx)
    const { project } = createProject({ name: 'DR Web App', repoUrl: 'https://github.com/hqorgs/dr-app' }, ctx)
    setProjectSecret(project.id, 'production', 'DATABASE_URL', 'postgres://dr:secret@10.99.0.2/app', ctx)
    const dep = triggerDeployment({ projectId: project.id, commitSha: 'd4001122' }, ctx)
    if (!dep.ok)
      throw new Error(`DR drill deploy failed: ${dep.error}`)

    const rotation = rotateAllEncryptedEnvelopes(oldKey, newKey, 'k2')
    if (!rotation.ok || !rotation.rotated.cloud_accounts || !rotation.rotated.env_secrets || !rotation.rotated.env_secret_versions)
      throw new Error(`Key rotation left values behind: ${JSON.stringify(rotation)}`)
    if (rotateAllEncryptedEnvelopes(newKey, newKey, 'k2').ok !== true)
      throw new Error('Some values do not open with the new key')
    const rotatedSecrets = listEnvSecrets(project.id, 'team-dr', 'production')
    const decrypted = decryptString(rotatedSecrets[0]!.valueEncrypted, newKey)
    if (decrypted !== 'postgres://dr:secret@10.99.0.2/app') {
      throw new Error('Decryption mismatch after APP_KEY rotation!')
    }

    const chain = verifyAuditLogChain('team-dr')
    if (!chain.valid) {
      throw new Error(`Audit log hash chain broken at ${chain.brokenAtId}`)
    }

    console.log(JSON.stringify({
      ok: true,
      server: srv.server.id,
      deployment: dep.deployment.id,
      rotation,
      auditChain: chain,
    }, null, 2))
  }
  finally {
    resetStateStoreForTests()
    rmSync(dir, { recursive: true, force: true })
  }
}

await main()
