# InfraHQ

A control plane for the servers and clouds you own: AWS, Google Cloud, Hetzner and any machine you can reach over SSH. Built with [Stacks](https://stacksjs.com).

To run it yourself, see [docs/self-hosting.md](docs/self-hosting.md).

## Public preview

The public host serves the product page, pricing, sample map and read-only
`/api/plans` data. It has no database, cloud account access or workspace API.
The Stacks bundle calculator estimates monthly savings for the preview prices.
Self-hosting remains free.

Build and verify the same release as production with the following commands.

```bash
export HQ_PUBLIC_SITE_ONLY=1
bun --no-env-file scripts/public-site.ts
bun --no-env-file scripts/check-public.ts
./buddy deploy --prod --dry-run --json
```

The shared HQ host uses the public release directory and Cloudflare DNS.
Keep `HQ_PUBLIC_SITE_ONLY=1` set for a real production deployment. GitHub Pages
publishes a separate static copy without the server entry.

## Getting started

```bash
./buddy dev
```

`./buddy doctor` checks your setup if anything does not start.

## Everyday commands

| Command | What it does |
|---|---|
| `./buddy dev` | Start the development servers |
| `./buddy migrate` | Apply pending database migrations |
| `./buddy test` | Run the test suite |
| `./buddy typecheck` | Type check `app/`, `config/`, `resources/` and `routes/` |
| `./buddy lint` | Lint, and `./buddy lint:fix` to fix what can be fixed |
| `./buddy upgrade` | Move to the latest Stacks release |
| `bun run forge <command>` | The Laravel Forge CLI's commands, against InfraHQ |
| `./buddy list` | Every other command |

## Where things live

- `app/`, `resources/`, `routes/`, `database/`: your application.
- `config/`: every setting, one typed file per subsystem. System dependencies
  are declared in `config/deps.ts`, and `deps.yaml` is generated from it.
- `storage/framework/defaults`: the framework's default models, actions, views
  and routes. It is a gitignored link to `node_modules/@stacksjs/defaults`, so
  it upgrades with the `stacks` dependency. Override any default by creating the
  same path under `app/` or `resources/`, or run `./buddy publish:defaults` to
  commit a copy of the whole tree instead.

## Coming from Laravel Forge

InfraHQ speaks the Forge API at `/api/forge`, ships a TypeScript port of the
Forge SDK in `@infrahq/sdk`, and has a drop-in `forge` CLI in
`@infrahq/forge-cli`. Connect a machine as a `custom` server and InfraHQ
provisions it over SSH and carries out what the API asks for on it: sites,
deployments, background processes, scheduled jobs, PHP, databases, firewall
rules and keys. See [docs/forge-compatibility.md](docs/forge-compatibility.md).

Read more at [stacksjs.com/docs](https://stacksjs.com/docs).
