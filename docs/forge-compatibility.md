# Laravel Forge compatibility

InfraHQ speaks the Laravel Forge API. A script, an SDK call or a CLI command written for Forge
can be pointed at an InfraHQ workspace and keep working. There are three parts:

| Part | Where | What it is |
|---|---|---|
| HTTP API | `/api/forge` | All 279 operations of the Forge API, same paths, bodies and responses |
| SDK client | `@infrahq/sdk` (`Forge`) | The Forge SDK's 269 methods and 45 resource classes, in TypeScript |
| CLI | `packages/forge-cli` (`forge`) | The Forge CLI's 34 commands, same names, arguments, prompts and output |

## The HTTP API

The API is mounted at `/api/forge` and follows Forge's own description of itself: organization
scoped paths (`/orgs/{organization}/servers/...`), JSON:API documents
(`application/vnd.api+json`), cursor pagination (`page[size]`, `page[cursor]`), `filter[...]`,
`sort` and `include`, and Forge's error shapes (`{ message }` for 401, 403, 404 and 429,
`{ message, errors }` for 422).

```bash
curl https://your-infrahq.example/api/forge/orgs \
  -H "Authorization: Bearer $INFRAHQ_TOKEN" \
  -H "Accept: application/json"
```

- **Authentication** is an InfraHQ API token sent as a Bearer token. Outside local development
  a request without one is a 401; in local development InfraHQ signs such a request in as the
  default workspace owner, as it does for the rest of its API. What a token may do is
  decided by its InfraHQ role; each operation is mapped to an InfraHQ permission by what it
  touches.
- **An organization is an InfraHQ workspace.** Its slug is the workspace slug. A token only
  reaches its own workspace.
- **Ids are integers**, as in Forge. Records InfraHQ already keeps under its own ids (servers,
  sites, background processes, scheduled jobs, deployments, credentials) get a stable integer
  handle the first time the API shows them.
- **Rate limit:** 600 requests a minute per caller. Set `INFRAHQ_FORGE_RATE_LIMIT` to change
  it, or to `0` to turn it off. A limited request gets a 429 with `Retry-After` and
  `X-RateLimit-Reset`.

### The API before organizations (v1)

Forge's earlier API, the one `forge-sdk` 3 and `forge-cli` 1 speak, is served beside the current
one at `/api/forge/v1`:

```bash
curl -H "Authorization: Bearer $TOKEN" https://<host>/api/forge/v1/servers
# { "servers": [ { "id": 12, "name": "web-1", ... } ] }
```

- **Paths and names** are the old ones: `/servers/{id}/daemons`, `/jobs`, `/keys`, `/databases`,
  `/backup-configs`, `/sites/{id}/env`, `/deployment/script`, `/deployment/deploy`,
  `/deployment-history`, `/certificates/letsencrypt`, `/recipes/{id}/run`. `GET /api/forge/v1`
  lists all 91.
- **Responses** are plain JSON keyed by resource name, with whole lists and no pages. An
  environment file, a deploy script, an Nginx config and a deploy log come back as text.
- **One store.** Each v1 route is a translation in `app/Services/Compat/Forge/v1.ts` that hands
  the request to the current operation, so a record has the same id in both, and permissions,
  validation and the rate limit are the same code. A v1 call that the current API needs two
  requests for counts as two against the limit.
- **Not carried over:** paths the current API has no counterpart for, such as removing a site's
  repository or the per-site worker endpoints. Use the current API for those.

### How it is built

`app/Services/Compat/Forge/contract.json` is generated from Forge's OpenAPI document. The
engine reads it for every request: it authenticates, authorises, resolves the organization,
validates the body against the contract, runs the handler, and serialises the result as the
contract says. A handler returns plain records; it never builds a response by hand. Every
operation must have a handler, or the app fails at boot rather than answering 404 later.

```bash
bun scripts/forge-contract.ts <path to Forge's OpenAPI document>   # regenerate the contract
```

### What is real and what is recorded

Where InfraHQ has the same thing, the API works on it directly, so anything made through the
API shows up in the dashboard and the other way round:

- Servers, sites, deployments, background processes (InfraHQ daemons), scheduled jobs (InfraHQ
  cron jobs) and server credentials (connected cloud accounts).

Where InfraHQ has no counterpart of its own, the API keeps the resource itself, in the
`forge_records` table, and returns it exactly as Forge would:

- SSH keys, firewall rules (also applied to the server's InfraHQ firewall), monitors, nginx
  templates, recipes, PHP versions and settings, database schemas and users, backup
  configurations, domains and certificates, redirect and security rules, heartbeats, webhooks,
  package credentials, the Laravel integrations, teams and roles, and each site's environment
  file (stored encrypted).

### Differences from Forge

- **Teams and roles do not grant access.** They are kept and returned, but what a person may
  do is their InfraHQ workspace role.
- **Site commands go through InfraHQ's command runner**, which accepts only its allowlist. A
  command outside it is a 422 on `command`.
- **Credentials are read only.** Cloud accounts are connected in InfraHQ, where they are
  verified and encrypted.
- **Networks (VPCs) are recorded**, not created at the provider.
- **Logs** return what has been stored for the server or site, and are empty until something
  has been.
- **A site's `deployment_status` is `null` unless a deployment is under way**, which is what
  `forge deploy` checks before it starts one.

## The SDK client

`@infrahq/sdk` exports `Forge`, a TypeScript port of `laravel/forge-sdk` v4. Method names,
argument order, resource properties and exceptions are the same; methods return promises.

```ts
import { Forge } from '@infrahq/sdk'

const forge = new Forge(process.env.INFRAHQ_TOKEN, { baseUrl: 'https://your-infrahq.example/api/forge' })

const servers = await forge.servers('my-workspace')
for await (const server of servers.lazy())
  console.log(server.id, server.name, server.ipAddress)

const site = await forge.createSite('my-workspace', 12, { type: 'laravel', name: 'example.com' })
await forge.createDeployment('my-workspace', 12, site.id)
```

- Lists return a `CursorPaginator` (`items`, `hasMorePages()`, `nextPage()`, `lazy()`).
- Errors are `ValidationException`, `NotFoundException`, `ForbiddenException`,
  `FailedActionException`, `RateLimitExceededException` and `TimeoutException`.
- Without a `baseUrl` the client talks to `https://infrahq.org/api/forge/`.
- Everything else the port exports is under `forge` (`import { forge } from '@infrahq/sdk'`).

`methods.ts` and `resources.ts` are generated from the PHP source; `client.ts` is written by
hand.

## The CLI

The CLI lives in `packages/forge-cli`. In this repository, run it with `bun run forge <command>`.
To use it elsewhere, `bun run build` in `packages/forge-cli` writes `dist/forge.js`, one
self-contained file that needs only Bun (`build:binary` makes an executable that needs nothing).
Name it `forge`, or `infrahq-forge` on a machine that has Laravel's `forge` too. Neither the CLI
nor the SDK is published to npm yet.

```bash
forge login --url https://your-infrahq.example   # asks for an API token
forge server:switch production
forge site:list
forge deploy example.com
forge env:pull example.com
forge ssh
```

All 34 commands are there, with their aliases: `login`, `logout`, `organization:list|switch|current`
(`org:*`), `server:list|switch|current` (`switch`, `current`), `site:list`, `site:logs`,
`deploy`, `deploy:logs`, `env:pull`, `env:push`, `command`, `tinker`, `ssh`, `ssh:configure`,
`ssh:test`, `open`, `nginx:logs|restart|status`, `php:logs|restart|status`,
`database:logs|restart|shell|status` and `background-process:list|logs|restart|status`
(`daemon:*`).

- `FORGE_API_TOKEN` and `FORGE_API_BASE` are read as the Forge CLI reads them, so a CI job
  that sets them needs no change beyond the base URL.
- Settings live in `~/.infrahq-forge/config.json` (mode 0600), not `~/.laravel-forge`, so the
  two CLIs can sit side by side. `FORGE_CLI_HOME` moves it.
- `login --url` is the one addition: it saves which InfraHQ to talk to.
- `open` opens the site in the InfraHQ dashboard.
- The CLI does not check for a newer version of itself.

## Tests

The compatibility is held in place by Forge's own tests, translated to TypeScript, and by tests
that go through the real router:

| Test file | What it runs |
|---|---|
| `tests/forge/contract.test.ts` | Calls all 279 operations and checks every response against the contract |
| `tests/forge/sdk-port.generated.test.ts` | 405 of the Forge SDK's tests, translated |
| `tests/forge/sdk-client.test.ts` | The client against the real API, and the SDK's retry tests by hand |
| `tests/forge/cli-port.generated.test.ts` | 106 of the Forge CLI's tests, translated |
| `tests/forge/cli.test.ts` | The CLI end to end against the real API |
| `tests/forge/v1.test.ts` | Every v1 route through the real router, cross-checked against the current API |
| `tests/forge/store.test.ts` | Paging in every scope, and that each list reads from an index |
| `tests/forge/boot.test.ts` | The app booted from its own route registry on a real port, with authentication required, used over HTTP and by the `forge` binary |

```bash
bun test ./tests/forge
bun scripts/forge-port.ts <forge-sdk checkout> [forge-cli checkout]   # regenerate the ports
bun scripts/forge-bench.ts                                            # time the hot paths
bun scripts/forge-smoke.ts                                            # boot the app and use it from outside
```

`scripts/forge-port.ts` translates the straight-line PHP these projects are written in. What it
cannot translate it reports and skips; it never guesses. Not translated: the SDK tests that use
PHP reflection or array access on a paginator, the CLI's check for a newer version of itself,
and a few CLI tests that reach into Laravel's container.

The Forge SDK and CLI are MIT licensed, copyright Taylor Otwell and Mohamed Said.
