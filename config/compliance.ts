/**
 * Stacks Compliance Readiness Profile (`stacks-compliance`).
 * Authoritative SOC 2 Type II & HIPAA control matrix shared between
 * `buddy compliance:check`, `buddy infra:compliance`, and `/api/export/compliance.json`.
 */
export default {
  frameworks: ['soc2-type-2', 'hipaa-ready', 'iso-27001'] as const,
  organization: 'InfraHQ Control Plane',
  evidenceRetentionDays: 365,
  controls: [
    {
      id: 'CC6.1',
      title: 'Logical Access Controls & Least-Privilege RBAC',
      check: 'team-rbac-enforced',
      evidence: 'config/infrahq.ts, app/Support/team-permissions.ts',
    },
    {
      id: 'CC6.6',
      title: 'Encryption at Rest (AES-256-GCM HKDF-SHA256 Envelopes)',
      check: 'hkdf-v2-envelope-encryption',
      evidence: 'app/Support/crypto.ts',
    },
    {
      id: 'CC6.7',
      title: 'Encryption in Transit (TLS 1.3 + HSTS + SSRF Guard)',
      check: 'https-only-ssrf-dns-validated',
      evidence: 'config/security.ts, app/Support/crypto.ts',
    },
    {
      id: 'CC7.2',
      title: 'Tamper-Evident Cryptographic Audit Log Hash Chain',
      check: 'audit-log-hash-chain-valid',
      evidence: 'app/Support/state-store.ts:verifyAuditLogChain',
    },
    {
      id: 'CC7.3',
      title: 'Malware & Artifact Integrity Scanning',
      check: 'malware-scanner-configured',
      evidence: 'config/malware.ts',
    },
    {
      id: 'CC8.1',
      title: 'Change Management, Deploy Freezes & Approval Gates',
      check: 'deploy-freeze-and-approval-gates',
      evidence: 'app/Services/DeploymentEngineService.ts',
    },
    {
      id: 'A1.2',
      title: 'Encrypted Backups with Automated Restore Verification',
      check: 'verified-backup-snapshots',
      evidence: 'app/Services/ForgeServerService.ts',
    },
  ] as const,
} as const
