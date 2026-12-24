# Self-hosting InfraHQ

InfraHQ is a web server, an API and a scheduler on one SQLite file. `scripts/serve-production.ts` starts all three, and every way of installing it below runs that script. Run one copy per database: two copies would each write to their own file.

## Install

**A Linux server with systemd**

```bash
curl -fsSL https://infrahq.org/install.sh | sudo INFRAHQ_URL=https://infra.example.com bash
```

It writes a key to `/etc/infrahq/env`, keeps the data in `/var/lib/infrahq` and runs the `infrahq` service. Run it again to update.

**Docker Compose**

```bash
APP_KEY=$(openssl rand -hex 32) APP_URL=https://infra.example.com docker compose up -d
```

**Kubernetes**

```bash
kubectl create secret generic infrahq --from-literal=APP_KEY=$(openssl rand -hex 32)
helm install infrahq oci://ghcr.io/hqorgs/charts/infrahq --set appUrl=https://infra.example.com
```

InfraHQ listens on port 3000 without TLS. Put a proxy such as Caddy in front of it, or follow [Zero-port self-hosting](self-hosting-zero-port.md).

Open `/auth/register` to create the first account.

## Keep safe

Back up the SQLite file and `APP_KEY`, apart from each other. The stored cloud credentials are encrypted with the key and cannot be read without it. `./buddy infra:rotate-key` moves them to a new one. `./buddy infra:upgrade` shows how to update each kind of install.

## Signing in

Someone who forgot their password asks for a link on the sign-in page. It is mailed when `COMMSHQ_KEY` is set. Otherwise make one yourself:

```bash
./buddy infra:reset-password --email you@example.com
```

To use your company's identity provider, open Governance, then Firewall, sign-on & secrets. It works with any OpenID Connect provider on a public https address.

## Database backups

InfraHQ backs up MySQL and Postgres databases on servers it is connected to. Each is dumped on its server and sent from there to S3-compatible storage of yours. The storage keys stay in InfraHQ: the server only gets addresses for single files, which stop working after three hours.

Set it up with the Forge API, SDK or CLI:

1. Add the storage with `POST /orgs/{organization}/storage-providers`: `name`, `provider`, `region`, `bucket`, `access_key`, `secret_key`, and an `endpoint` for a `custom` provider.
2. Add a schedule with `POST /orgs/{organization}/servers/{server}/database/backups`. Times are in UTC.
3. Take one right away with `POST .../database/backups/{id}/instances`, and restore one with `POST .../instances/{backup}/restores`.

Good to know:

- A restore replaces everything in the database. If the backup does not load, the database is left as it was.
- A compressed dump can be at most 5 GB, and the server needs that much free space for a moment.
- InfraHQ does not encrypt the files. Turn on encryption in your storage.
- Deleting a schedule leaves its files in the storage.
- The first backup to fail after a good one is reported to your alert webhooks and to the schedule's `notification_email`.
- Databases of cloud providers are not backed up by InfraHQ. Use the provider's own backups.

## Settings

| Variable | Meaning |
|---|---|
| `APP_KEY` | Required. A secret of 32 characters or more |
| `APP_URL` | The address people open. Links, passkeys and CI sign-in depend on it |
| `PORT`, `PORT_API` | The web server (3000) and the API, which listens on this machine only (3008) |
| `INFRAHQ_DB_PATH` | The SQLite file |
| `INFRAHQ_SCHEDULER` | `off` starts no scheduler: no polling, alerts or cleanup |
| `INFRAHQ_LIVE_LOCAL` | `1` reads clouds with the credentials of the machine InfraHQ runs on, `0` never does |
| `INFRAHQ_HOST_CLOUD_TEAMS` | The workspace ids, with commas between them, that may use those credentials |
| `INFRAHQ_AWS_CREDITS_USD`, `INFRAHQ_GCP_MONTHLY_CREDITS_USD`, `INFRAHQ_HETZNER_CREDITS_USD` | Cloud credits to subtract from spend. None by default |
| `INFRAHQ_FORGE_PRIVATE_HOSTS` | `1` allows servers on private addresses |
| `INFRAHQ_DEMO_DATA` | `1` fills the first workspace with samples. Not for a real install |
| `GITHUB_WEBHOOK_SECRET`, `GITLAB_WEBHOOK_SECRET`, `BITBUCKET_WEBHOOK_SECRET` | Push webhooks are refused without the secret of their host |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Paid plans. Without them no plan can be changed |
| `INFRAHQ_CANCELED_PLAN` | The plan a workspace gets when it stops paying you, such as `pro`. Without it that is Open Source, which has no limits |
| `COMMSHQ_KEY` | Sends mail through CommsHQ. Without it no mail is sent |
| `HQORGS_TOKEN` | Lets `./buddy hq:setup-self` create keys at the HQ services |

A server that is backed up needs `INFRAHQ_BACKUP_KEY` in the environment of its backup job. The archive is encrypted with it.

## What is kept, and how long

Metrics stay as long as the plan says (a year when self-hosting). Webhook deliveries, finished jobs, cron heartbeats and tunnel requests are deleted after 30 days, sessions when they end. The audit log is never pruned.

## Making a release

1. Set the version in `package.json` and run `bun scripts/sync-version.ts`.
2. Commit, then push the tag `v` followed by that version.

`release.yml` tests the commit, then publishes the image, the Helm chart, the command line files and the editor extension. `desktop-release.yml` adds the Mac app.

The Mac app is signed and notarized with keys kept encrypted in `.env.production`. GitHub opens them with the `DOTENV_PRIVATE_KEY_PRODUCTION` secret of its `production` environment, which has the value in `.env.keys`. Without them the workflow stops, and publishes nothing. No deploy sends them to a server (`deployOnlyEnv` in `config/cloud.ts`).

| Setting | What it is |
| --- | --- |
| `APPLE_APPLICATION_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD` | The Developer ID certificate as a base64 `.p12`, and its password |
| `APP_STORE_CONNECT_API_KEY_ID`, `APP_STORE_CONNECT_API_ISSUER_ID`, `APP_STORE_CONNECT_API_KEY` | The App Store Connect key that notarizes. A GitHub secret is used for any that is missing |
| `PANTRY_TOKEN` | Publishes to Pantry. A GitHub secret is used when it is missing |

To replace one, pipe it in, so that it stays out of your shell's history:

```bash
base64 -i developer-id.p12 | tr -d '\n' | ./buddy env:set APPLE_APPLICATION_CERTIFICATE --stdin --file .env.production
```

To try the workflow, start it by hand. It builds, signs, notarizes and checks the app, and publishes only when you tick `publish`.
