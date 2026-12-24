import type { ProviderType, StoredAccountRecord, WebhookChannelRecord } from '../../app/Support/state-store'
import { response, route } from '@stacksjs/router'
import { issueApiToken, revokeToken } from '../../app/Services/ApiTokenService'
import { enforceWorkspaceQuota } from '../../app/Services/BillingService'
import { validateCloudAccountCredentials } from '../../app/Services/ForgeServerService'
import { getLocalCloudDiscoveryStatus } from '../../app/Services/InfraInventoryService'
import { createEncryptedWebhookChannel, testWebhookChannel } from '../../app/Services/WebhookService'
import { encryptSecretJson, generateId } from '../../app/Support/crypto'
import { guard, jsonStatus, readBody, readParam, stepUpNeeded } from '../../app/Support/http'
import {
  deleteStoredAccount,
  getCloudCredits,
  insertStoredAccount,
  listApiTokens,
  listAuditLogs,
  listStoredAccounts,
  listWebhookDeliveries,
  listWebhooks,
  recordAuditLog,
  updateStoredAccount,
  verifyAuditLogChain,
} from '../../app/Support/state-store'

// --- Cloud Accounts, Webhooks, Tokens & Audit Trail ---

route.get('/accounts', (request: any) => {
  const g = guard(request, 'inventory.view')
  if (g.denied)
    return g.denied
  return response.json({
    data: listStoredAccounts(g.ctx.teamId).map(acc => ({
      id: acc.id,
      provider: acc.provider,
      label: acc.label,
      region: acc.region,
      allowWriteActions: acc.allowWriteActions,
      status: acc.status,
      lastSyncedAt: acc.lastSyncedAt,
      createdAt: acc.createdAt,
    })),
    localDetected: getLocalCloudDiscoveryStatus(g.ctx.teamId),
    credits: getCloudCredits(g.ctx.teamId),
  })
})

route.post('/accounts', (request: any) => {
  const g = guard(request, 'accounts.manage')
  if (g.denied)
    return g.denied
  const quota = enforceWorkspaceQuota(g.ctx.teamId, 'cloudAccounts')
  if (!quota.allowed)
    return response.json({ ok: false, error: quota.error, upgradeUrl: quota.upgradeUrl }, 402)

  const body = readBody(request)
  const provider = String(body.provider || 'hetzner') as ProviderType
  const label = String(body.label || body.name || `${provider}-account`).trim()
  const region = String(body.region || (provider === 'hetzner' ? 'fsn1' : provider === 'gcp' ? 'us-central1' : 'us-east-1'))
  const rawCredential = String(body.credential || '').trim()
  const credCheck = validateCloudAccountCredentials(provider, rawCredential)
  if (!credCheck.ok)
    return response.json({ ok: false, error: credCheck.error }, 400)

  const encryptedCreds = encryptSecretJson({
    provider,
    credentialType: credCheck.credentialType,
    credential: rawCredential,
  })
  const account: StoredAccountRecord = {
    id: generateId(`acc-${provider}`),
    teamId: g.ctx.teamId,
    provider,
    label,
    region,
    allowWriteActions: Boolean(body.allowWriteActions ?? body.writeEnabled),
    encryptedCreds,
    status: 'connected',
    createdAt: new Date().toISOString(),
  }
  insertStoredAccount(account)
  recordAuditLog({
    teamId: g.ctx.teamId,
    actor: g.ctx.actorEmail,
    role: g.ctx.role,
    action: 'account.connected',
    targetType: 'cloud_account',
    targetId: account.id,
    metadata: { provider: account.provider, label: account.label, credentialType: credCheck.credentialType, allowWriteActions: account.allowWriteActions },
  })
  return response.json({
    ok: true,
    data: {
      id: account.id,
      provider: account.provider,
      label: account.label,
      region: account.region,
      allowWriteActions: account.allowWriteActions,
      status: account.status,
      createdAt: account.createdAt,
    },
  }, 201)
}).rateLimit(20, 'minute')

route.patch('/accounts/{id}', (request: any) => {
  const g = guard(request, 'accounts.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const body = readBody(request)
  const updated = updateStoredAccount(id, g.ctx.teamId, {
    allowWriteActions: body.allowWriteActions !== undefined ? Boolean(body.allowWriteActions) : undefined,
    status: body.status,
  })
  if (!updated)
    return response.json({ ok: false, error: 'Account not found' }, 404)
  recordAuditLog({
    teamId: g.ctx.teamId,
    actor: g.ctx.actorEmail,
    role: g.ctx.role,
    action: 'account.updated',
    targetType: 'cloud_account',
    targetId: id,
    metadata: { allowWriteActions: body.allowWriteActions },
  })
  return response.json({ ok: true, id })
})

route.delete('/accounts/{id}', (request: any) => {
  const g = guard(request, 'accounts.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const deleted = deleteStoredAccount(id, g.ctx.teamId)
  if (!deleted)
    return response.json({ ok: false, error: 'Account not found' }, 404)
  recordAuditLog({ teamId: g.ctx.teamId, actor: g.ctx.actorEmail, role: g.ctx.role, action: 'account.deleted', targetType: 'cloud_account', targetId: id, metadata: {} })
  return response.json({ ok: true, id })
})

route.get('/webhooks', (request: any) => {
  const g = guard(request, 'alerts.view')
  if (g.denied)
    return g.denied
  return response.json({
    data: listWebhooks(g.ctx.teamId).map(wh => ({
      id: wh.id,
      teamId: wh.teamId,
      channel: wh.channel,
      label: wh.label,
      targetMasked: wh.targetMasked,
      events: wh.events,
      lastTestedAt: wh.lastTestedAt,
      lastStatus: wh.lastStatus,
    })),
    deliveries: listWebhookDeliveries(g.ctx.teamId, 20),
  })
})

route.post('/webhooks', (request: any) => {
  const g = guard(request, 'alerts.manage')
  if (g.denied)
    return g.denied
  const body = readBody(request)
  const created = createEncryptedWebhookChannel({
    channel: String(body.channel || 'slack') as WebhookChannelRecord['channel'],
    label: body.label ? String(body.label) : undefined,
    url: String(body.url || ''),
    events: Array.isArray(body.events) ? body.events.map(String) : undefined,
  }, g.ctx)
  if (!created.ok)
    return response.json({ ok: false, error: created.error }, 400)
  return response.json({ ok: true, data: created.data, signingSecret: created.signingSecret }, 201)
})

route.post('/webhooks/{id}/test', async (request: any) => {
  const g = guard(request, 'alerts.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  const result = await testWebhookChannel(id, g.ctx)
  if (!result.ok)
    return jsonStatus({ ok: false, error: result.error }, result.status)
  return response.json({ ok: true, id, deliveredAt: result.delivery.deliveredAt, delivery: result.delivery })
})

route.get('/tokens', (request: any) => {
  const g = guard(request, 'keys.manage')
  if (g.denied)
    return g.denied
  return response.json({ data: listApiTokens(g.ctx.teamId) })
})

route.post('/tokens', (request: any) => {
  const g = guard(request, 'keys.manage')
  if (g.denied)
    return g.denied
  if (g.ctx.stepUpRequired)
    return stepUpNeeded()
  const body = readBody(request)
  const list = (value: unknown) => Array.isArray(value) ? value.map(String) : undefined
  const issued = issueApiToken(g.ctx, {
    label: body.label ? String(body.label) : undefined,
    role: body.role ? String(body.role) : undefined,
    scopes: list(body.scopes),
    allowedProjects: list(body.allowedProjects),
    allowedCidrs: list(body.allowedCidrs),
    expiryDays: body.expiryDays === undefined ? undefined : Number(body.expiryDays),
  })
  return issued.ok ? response.json(issued, 201) : jsonStatus(issued, issued.status)
}).rateLimit(20, 'minute')

route.delete('/tokens/{id}', (request: any) => {
  const g = guard(request, 'keys.manage')
  if (g.denied)
    return g.denied
  const id = readParam(request, 'id')
  if (!revokeToken(g.ctx, id))
    return response.json({ ok: false, error: 'Token not found' }, 404)
  return response.json({ ok: true, id })
})

route.get('/audit', (request: any) => {
  const g = guard(request, 'audit.view')
  if (g.denied)
    return g.denied
  return response.json({
    data: listAuditLogs(g.ctx.teamId, 100),
    chain: verifyAuditLogChain(g.ctx.teamId),
  })
})

route.get('/audit/verify', (request: any) => {
  const g = guard(request, 'audit.view')
  if (g.denied)
    return g.denied
  return response.json({ ok: true, data: verifyAuditLogChain(g.ctx.teamId) })
})
