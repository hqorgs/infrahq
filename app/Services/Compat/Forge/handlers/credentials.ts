/**
 * Cloud credentials and what hangs off them: provider networks and backup
 * storage.
 *
 * A Forge server credential is an InfraHQ connected cloud account. They are
 * connected in InfraHQ, where the credentials are verified and encrypted;
 * this API reads them.
 */
import type { StoredAccountRecord } from '../../../../Support/state-store'
import type { ForgeCall, ForgeItem } from '../engine'
import type { ForgeRow } from '../store'
import { listServers, listStoredAccounts } from '../../../../Support/state-store'
import { forgeProvider, stamp } from '../context'
import { idParam, mustExist, rowList } from '../engine'
import { notFound } from '../http'
import { on } from '../registry'
import { resource } from '../resource'
import { findRecord, handlesFor, insertRecord, listRecords, seal } from '../store'

export interface CredentialCtx {
  id: number
  row: ForgeRow
  account: StoredAccountRecord
  inUse: boolean
}

export function credentialsOf(call: ForgeCall): CredentialCtx[] {
  const teamId = call.org.teamId
  const accounts = listStoredAccounts(teamId)
  if (accounts.length === 0)
    return []
  const handles = handlesFor(teamId, 'credential', accounts.map(account => ({ nativeId: account.id, createdAt: stamp(account.createdAt) ?? undefined })))
  const used = new Set(listServers(teamId).map(server => server.accountId))
  return accounts
    .map((account) => {
      const row = handles.get(account.id)!
      return { id: row.id, row, account, inUse: used.has(account.id) }
    })
    .sort((a, b) => a.id - b.id)
}

export function credentialItem(call: ForgeCall, credential: CredentialCtx): ForgeItem {
  return {
    id: credential.id,
    attrs: {
      name: credential.account.label,
      provider: forgeProvider(credential.account.provider),
      in_use: credential.inUse,
      created_at: stamp(credential.account.createdAt),
      updated_at: stamp(credential.account.lastSyncedAt) ?? credential.row.updatedAt,
    },
    self: `orgs/${call.org.slug}/server-credentials/${credential.id}`,
  }
}

export function credentialOf(call: ForgeCall, id = idParam(call, 'credential')): CredentialCtx {
  return mustExist(credentialsOf(call).find(credential => credential.id === id))
}

on('GET @/server-credentials', call => credentialsOf(call).map(credential => credentialItem(call, credential)))
on('GET @/server-credentials/{credential}', call => credentialItem(call, credentialOf(call)))

// ---------------------------------------------------------------------------
// Provider networks
// ---------------------------------------------------------------------------

function vpcItem(call: ForgeCall, credential: CredentialCtx, row: ForgeRow): ForgeItem {
  return {
    id: row.id,
    attrs: { name: row.name, cidrBlock: row.data.cidrBlock, subnets: row.data.subnets, region: row.data.region },
    self: `orgs/${call.org.slug}/server-credentials/${credential.id}/regions/${row.data.region}/vpcs/${row.id}`,
  }
}

function vpcsOf(call: ForgeCall, credential: CredentialCtx): ForgeRow[] {
  const region = call.params.region
  return listRecords(call.org.teamId, 'vpc', { parentId: credential.row.id }).filter(row => row.data.region === region)
}

on('GET @/server-credentials/{credential}/regions/{region}/vpcs', (call) => {
  const credential = credentialOf(call)
  return rowList(vpcsOf(call, credential), row => vpcItem(call, credential, row))
})

on('POST @/server-credentials/{credential}/regions/{region}/vpcs', (call) => {
  const credential = credentialOf(call)
  // Each network in a region gets the next free /16 of 10.0.0.0/8.
  const taken = vpcsOf(call, credential).length
  const row = insertRecord({
    teamId: call.org.teamId,
    kind: 'vpc',
    parentId: credential.row.id,
    name: call.body.name,
    data: {
      region: call.params.region,
      cidrBlock: `10.${taken % 256}.0.0/16`,
      subnets: [{ id: `subnet-${taken + 1}a`, name: `${call.body.name}-a`, cidrBlock: `10.${taken % 256}.0.0/20` }],
    },
  })
  return vpcItem(call, credential, row)
})

on('GET @/server-credentials/{credential}/regions/{region}/vpcs/{vpcId}', (call) => {
  const credential = credentialOf(call)
  const row = findRecord(call.org.teamId, 'vpc', idParam(call, 'vpcId'))
  if (!row || row.parentId !== credential.row.id || row.data.region !== call.params.region)
    throw notFound()
  return vpcItem(call, credential, row)
})

// ---------------------------------------------------------------------------
// Backup storage
// ---------------------------------------------------------------------------

const STORAGE_NAMES: Record<string, string> = {
  s3: 'Amazon S3',
  spaces: 'DigitalOcean Spaces',
  hetzner: 'Hetzner',
  ovh: 'OVH',
  scaleway: 'Scaleway',
  custom: 'Custom (S3 Compatible)',
}

/** Keys are stored encrypted and never returned. */
function storageData(body: Record<string, any>, previous: Record<string, any> = {}): Record<string, any> {
  return {
    provider: body.provider,
    region: body.region ?? previous.region ?? null,
    bucket: body.bucket ?? previous.bucket ?? null,
    directory: body.directory ?? previous.directory ?? null,
    endpoint: body.endpoint ?? previous.endpoint ?? null,
    assume_role: body.assume_role ?? body.use_ec2_assumed_role ?? previous.assume_role ?? false,
    access_key_sealed: body.access_key ? seal(body.access_key) : previous.access_key_sealed ?? null,
    secret_key_sealed: body.secret_key ? seal(body.secret_key) : previous.secret_key_sealed ?? null,
  }
}

export const storageProviders = resource({
  kind: 'storage-provider',
  route: '@/storage-providers',
  param: 'storageConfiguration',
  ops: 'lcrud',
  create: call => ({ name: call.body.name, data: storageData(call.body) }),
  update: (call, row) => ({ name: call.body.name, data: storageData(call.body, row.data) }),
  attrs: (row, call) => ({
    name: row.name,
    provider: row.data.provider,
    provider_name: STORAGE_NAMES[row.data.provider],
    region: row.data.region,
    bucket: row.data.bucket,
    directory: row.data.directory,
    endpoint: row.data.endpoint,
    assume_role: row.data.assume_role,
    in_use: listRecords(call.org.teamId, 'backup-config').some(config => config.data.storage_provider_id === row.id),
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  }),
})
