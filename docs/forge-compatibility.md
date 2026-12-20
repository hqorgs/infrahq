# Laravel Forge compatibility

InfraHQ speaks the Laravel Forge API. A script, an SDK call or a CLI command written for Forge
can be pointed at an InfraHQ workspace and keep working. There are three parts:

| Part | Where | What it is |
|---|---|---|
| HTTP API | `/api/forge` | All 279 operations of the Forge API, same paths, bodies and responses |
| SDK client | `@infrahq/sdk` (`Forge`) | The Forge SDK's 269 methods and 45 resource classes, in TypeScript |
| CLI | `@infrahq/forge-cli` (`forge`) | The Forge CLI's 34 commands, same names, arguments, prompts and output |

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

### Servers InfraHQ works on over SSH

A server created with the provider `custom`, at an address InfraHQ can reach, is a real
machine: InfraHQ connects to it over SSH and carries out what the API is asked for. Every other
server behaves as described above, and nothing is contacted.

```bash
curl -X POST https://your-infrahq.example/api/forge/orgs/my-workspace/servers \
  -H "Authorization: Bearer $INFRAHQ_TOKEN" -H "Content-Type: application/json" \
  -d '{ "name": "web-1", "provider": "custom", "type": "app", "ubuntu_version": "24.04",
        "php_version": "php84", "database_type": "postgres17",
        "custom": { "ip_address": "203.0.113.7", "ssh_port": 22, "ssh_user": "root" } }'
```

1. The response carries `local_public_key`. Add it to `~/.ssh/authorized_keys` of `ssh_user`
   on the machine (`root` unless you say otherwise; any other user needs passwordless `sudo`).
2. InfraHQ keeps trying for about eight minutes. Until it gets in, the server's
   `connection_status` is `pending` and `is_ready` is `false`.
3. Once in, it prepares the machine: a `forge` user with passwordless `sudo` and the same key,
   nginx, supervisor, cron, git, and a firewall (ufw) that is turned on only after the ports
   sshd listens on, 80 and 443 are open. Then PHP and the database, if asked for. The server
   is `connected` and ready when that has succeeded.
4. If it never gets in, `connection_status` is `disconnected` and the "Provisioning server"
   event says why. Saving the server (`PUT`) tries again.

From then on each of these happens on the machine, one at a time per server, in the order it
was asked for. What the machine printed is the output of the server event:

| API | On the machine |
|---|---|
| SSH keys | Added to and removed from the user's `authorized_keys` |
| Firewall rules | `ufw allow` / `deny`; a rule that would deny SSH to everyone is refused |
| Scheduled jobs | A file in `/etc/cron.d`; the job's output is what the API returns |
| Background processes | A supervisor program; start, stop, restart, and its log |
| Sites | `/home/<user>/<domain>`, an nginx server block (static, or PHP through FPM), reloaded |
| Domains | Every name the site has, in its server block; `www.` sent to the name or the name to `www.` as each asks. Making another name primary keeps the site's directory |
| Redirect rules | `rewrite` lines in the server block, in their order; nginx refuses a rule it cannot read, and the old configuration stays |
| Security rules | Password protection of the whole site or a path, with htpasswd files nginx reads |
| Certificates | An existing certificate and key, installed only if the key is the certificate's own; Let's Encrypt over HTTP-01 with certbot; a clone of another site's. The active one serves the site over HTTPS (TLS 1.2 and 1.3), and plain HTTP is sent there |
| Site nginx configuration | Installed only if `nginx -t` accepts it; otherwise the old one stays, and the API shows the old one |
| Site environment | Written to the site's `.env`, mode 600 |
| Site repository | Cloned into the site (GitHub, GitLab and Bitbucket by `owner/name`, anything else by URL) |
| Deployments | The site's deploy script, run as the site's user in its directory. `deploying` until it exits; its output is the log, shown as it is printed, its exit code decides `finished` or `failed`, and the commit, author and message are read from the repository afterwards. `DELETE .../deployments/status` cancels it: one still waiting never starts, and a running one has its whole process group ended on the machine |
| Site commands | Any command, run as the site's user in its directory, with output and exit code, shown as it is printed |
| Recipes | The script, run as the user it names |
| PHP versions | Installed with FPM (from the `ondrej/php` archive when Ubuntu does not carry the version); the FPM pool runs as `forge` |
| Databases and users | Created and dropped in MySQL, MariaDB or Postgres, whichever the machine runs. A password is used once and not stored |
| Services | `systemctl restart`, `stop` and `reload` for nginx, PHP-FPM, the database, Redis and supervisor |
| Server and site logs | Read from the machine when asked for |
| Server key (`PUT .../key`) | The new key is authorised with the old one before it replaces it |

A resource reads `installing` until its script has run and `failed` if it did not succeed.
The layout on the machine is Forge's, so the CLI's SSH commands find what they look for.

The site's nginx file is written from all of the above together, so changing a domain, a
redirect, a protected path or the active certificate rewrites it whole. Once someone has put a
configuration of their own through `PUT .../nginx`, InfraHQ stops rewriting that file: each of
those changes is then recorded, and its event says the file was edited by hand.

How the work runs:

- **Bounded.** Each script has a time limit on the machine itself (`timeout`, then a kill ten
  seconds later), and only the first 32 KB and last 224 KB of its output are kept.
- **One connection.** Scripts to one server share an SSH connection that stays open for a minute
  after the last one. `INFRAHQ_FORGE_SSH_REUSE=0` opens a fresh one each time.
- **A limit on the line.** When 200 tasks are waiting for one server, a further change to it is
  a 429 until the line shortens. Reading logs does not wait in that line.
- **Restarts.** Work that was waiting or running when InfraHQ stopped is closed off when it
  starts again: the event says it was interrupted, and what it was doing reads `failed` (a
  deployment, a site command, a certificate), so it can be asked for again. Whether the script
  got to the end on the machine is not known, so nothing is assumed.

Still only recorded on a linked server: Let's Encrypt certificates verified over DNS, monitors,
backups, nginx templates, PHP settings beyond the version, and the Laravel integrations (Horizon,
Octane, the scheduler and the rest). A site type that is not PHP or static files gets the PHP configuration; replace it
through the nginx endpoint. Servers at a cloud provider are not created by this API: connect a
machine you have made as `custom`.

Three settings govern this:

- `INFRAHQ_FORGE_REMOTE=0` turns it off. Every server is then a record.
- Addresses reserved for documentation (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`)
  are never contacted.
- Loopback and private addresses (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`,
  `192.168.0.0/16`, link-local and carrier NAT ranges) are contacted only with
  `INFRAHQ_FORGE_PRIVATE_HOSTS=1`. Leave it off on a hosted InfraHQ, where a caller must not
  be able to make it connect into its own network. Turn it on for a self-hosted one that
  manages machines on its own network.

The first host key InfraHQ sees for a server is the one every later connection must match.

### Differences from Forge

- **Teams and roles do not grant access.** They are kept and returned, but what a person may
  do is their InfraHQ workspace role.
- **Site commands on a server InfraHQ does not reach over SSH go through its command runner**,
  which accepts only its allowlist. A command outside it is a 422 on `command`. On a server it
  does reach, any command runs, as the site's user.
- **Credentials are read only.** Cloud accounts are connected in InfraHQ, where they are
  verified and encrypted.
- **Networks (VPCs) are recorded**, not created at the provider.
- **Logs** are read from the machine on a server InfraHQ reaches over SSH. Elsewhere they
  return what has been stored for the server or site, and are empty until something has been.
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
- Pass `baseUrl`, the address of your InfraHQ ending in `/api/forge`. Without one the client
  talks to `https://infrahq.org/api/forge/`.
- `npm install @infrahq/sdk`. It has no dependencies and runs on Node 20 or later and on Bun.
  `@infrahq/sdk/forge` has the resource classes on their own.
- Everything else the port exports is under `forge` (`import { forge } from '@infrahq/sdk'`).

`methods.ts` and `resources.ts` are generated from the PHP source; `client.ts` is written by
hand.

## The CLI

The CLI lives in `packages/forge-cli`. In this repository, run it with `bun run forge <command>`.
Anywhere else, `npm install -g @infrahq/forge-cli` installs it as `forge`, and as
`infrahq-forge` for a machine that has Laravel's `forge` too. It is one file with the SDK
inside it and needs Node 20 or later.

The commands that work over SSH (`ssh`, `tinker`, `site:logs`, `nginx:status`, `php:status`,
`database:shell` and the rest) connect as `forge`, as Laravel's CLI does, so they need a server
InfraHQ reaches over SSH. `ssh:configure` adds your key to it through the API first.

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
  that sets them needs no change beyond the base URL. A `FORGE_API_TOKEN` is only sent once an
  address is set for it (`FORGE_API_BASE`, or `login --url`), since it may well be a Laravel
  Forge token. `INFRAHQ_API_TOKEN` is a token for InfraHQ alone and needs no address.
- Symfony's global options work anywhere on the line: `-n` / `--no-interaction` answers every
  question with its default (and stops at one that has none), `-q` prints nothing, `--no-ansi`
  turns colour off. Control+C at a question ends the command with exit code 130.
- `database:shell` hands the password to the server on standard input and keeps it in a file
  only the `forge` user can read, removed before the client starts. Laravel's CLI puts it on the
  `ssh` command line, where any user of either machine can read it from the process list.
- `logout` forgets the token, the organization and the server, and keeps the address, so the
  next `login` goes to the same InfraHQ.
- `ssh` and the commands built on it trust a server's host key the first time and insist on it
  after (`StrictHostKeyChecking=accept-new`). When a connection fails, ssh's own reason is
  printed.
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
| `tests/forge/cli-port.generated.test.ts` | 102 of the Forge CLI's tests, translated |
| `tests/forge/cli.test.ts` | The CLI end to end against the real API |
| `tests/forge/v1.test.ts` | Every v1 route through the real router, cross-checked against the current API |
| `tests/forge/store.test.ts` | Paging in every scope, and that each list reads from an index |
| `tests/forge/boot.test.ts` | The app booted from its own route registry on a real port, with authentication required, used over HTTP and by the `forge` binary |
| `tests/forge/remote.test.ts` | Linked servers with ssh replaced by a recorder: which script each call sends, in what order, and how its result becomes a status |

One run is not a unit test. `scripts/forge-real.ts` uses the API and the `forge` binary against
a real Ubuntu machine over real SSH, and checks each result on the machine itself: nginx
answering for the site, cron firing the job, supervisor running the process, PHP-FPM rendering
a page, Postgres accepting the new user's login, nginx answering under every name, redirecting,
asking for a password and serving HTTPS with the certificate given, and a cancelled deployment's
script no longer running. The `forge` binary is the one npm would install, run by Node, and
`forge ssh` is used from a real terminal. The "Forge on a real server" workflow runs it
on a fresh GitHub-hosted Ubuntu 24.04 machine, once connecting as `root` and once as a user
with `sudo`, whenever this code changes. Point it at a machine of your own with
`FORGE_REAL_HOST`; it must be one the run may change freely.

```bash
bun test ./tests/forge
bun scripts/forge-port.ts <forge-sdk checkout> [forge-cli checkout]   # regenerate the ports
bun scripts/forge-bench.ts                                            # time the hot paths
bun scripts/forge-smoke.ts                                            # boot the app and use it from outside
FORGE_REAL_HOST=<address> bun scripts/forge-real.ts                   # against a real, disposable Ubuntu machine
bun scripts/build-packages.ts && bun scripts/check-packages.ts        # build the npm packages, install and run them
```

### Publishing

`@infrahq/sdk` and `@infrahq/forge-cli` are published by the "Publish npm packages" workflow:
run it by hand, or push a tag (`sdk-v1.5.0`, `forge-cli-v1.0.0`) that names the version in the
package's `package.json`. It builds both, installs the packed result into an empty project and
runs it under Node, and only then publishes, with provenance. It needs the `NPM_TOKEN` secret;
without it the run stops after the check.

`scripts/forge-port.ts` translates the straight-line PHP these projects are written in. What it
cannot translate it reports and skips; it never guesses. Not translated: the SDK tests that use
PHP reflection or array access on a paginator, the CLI's check for a newer version of itself,
a few CLI tests that reach into Laravel's container, and four `database:shell` tests that expect
the password on the command line (see above).

The Forge SDK and CLI are MIT licensed, copyright Taylor Otwell and Mohamed Said. Each package's
`LICENSE` carries their notice beside InfraHQ's.
