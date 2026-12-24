# InfraHQ Security Architecture & Hardening

InfraHQ is designed from the ground up as a security-first multi-cloud PaaS control plane.

## 1. Encryption & Key Management

- **Envelope Encryption at Rest:** All sensitive credentials (cloud provider API keys, SSH private keys, database passwords, secret bundles, and HQ bridge keys) are encrypted using AES-256-GCM with per-purpose subkeys derived via HKDF-SHA256 (`app/Support/crypto.ts`).
- **Key Versioning & Rotation:** Every encrypted payload is prefixed with a version tag (`v1:` / `v2:`), enabling zero-downtime key rotation via `APP_KEY_PREVIOUS` without invalidating live tokens or stored secrets.
- **Zero-Trust Dual Credential Rotation:** Managed database and cache credentials support dual-active grace windows (`planDualCredentialRotation`) so running workloads switch cleanly before retiring old credentials.

## 2. Authentication, Sessions & Access Control

- **Passwords, Passkeys & Two-Factor Codes:** Sessions are opened by `AuthSessionService`. A reset link works once, for 30 minutes, and signs the account out everywhere.
- **Single Sign-On (OpenID Connect):** A workspace signs its people in through its own provider once DNS shows the email domain is its own. Such a session is good for that workspace alone, lasts 12 hours, and cannot change the account's second factors. Only owners can change the settings, and owners keep their password when passwords are otherwise refused. SAML and SCIM are not supported.
- **Fine-Grained RBAC & Custom Roles:** Built-in roles (`owner`, `admin`, `developer`, `viewer`) plus custom permission grants enforced via `app/Support/team-permissions.ts`.
- **Break-Glass Access & Production Approval Gates:** High-risk actions (production rollbacks, secret reveals, destructive deletes) enforce dual-approval policies and immutable audit logs.
- **IP Allowlists & Per-Token Rate Limits:** Team CIDR allowlists (`ipInRanges`) and sliding-window rate limiting protect every API route.

## 3. Transport, Request & Runtime Hardening

- **Platform Security Middleware (`PlatformSecurityMiddleware.ts`):** Applies strict `Content-Security-Policy`, `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, and `X-Request-Id` correlation headers on every response.
- **SSRF & DNS Rebinding Protection:** All outbound webhook, health probe, and HQ bridge URLs pass `validateSafeExternalHttpsUrl`, blocking loopback, RFC1918 private ranges, cloud metadata IPs (`169.254.169.254`), and IPv6 link-local addresses.
- **JSON Payload & SQL Studio Guards:** `guardJsonBody` enforces maximum payload size and object nesting depth to prevent parser DoS. Database Studio (`executeGuardedStudioQuery`) enforces read-only AST/statement checks and automatic row caps.
- **Standard Webhooks v2:** All outbound webhooks include `webhook-id`, `webhook-timestamp`, and `webhook-signature` (`v1,<base64-hmac-sha256>`) with 5-minute replay protection.

## 4. Auditability & Compliance Readiness

- **Tamper-Evident WORM Audit Exports:** Audit trails can be exported with SHA-256 hash chains and Object Lock (`COMPLIANCE` retention) manifests for SOC 2 Type II, ISO 27001, and HIPAA readiness.
- **SBOM & Supply Chain Verification:** Release artifacts ship with CycloneDX SBOMs, SHA-256 checksums, and reproducible standalone binary builds.

## 5. Responsible Disclosure

To report a security vulnerability in InfraHQ, email `security@infrahq.dev` or submit an encrypted report via `https://infrahq.dev/.well-known/security.txt`. We acknowledge all reports within 24 hours.
