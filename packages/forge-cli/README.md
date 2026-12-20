# @infrahq/forge-cli

The Laravel Forge CLI's commands, talking to [InfraHQ](https://infrahq.org). Same command
names, arguments, prompts and output, so a habit or a CI job written for `forge` keeps working.

```bash
npm install -g @infrahq/forge-cli
```

It needs Node 20 or later, and installs two names for the same program: `forge`, and
`infrahq-forge` for a machine that has Laravel's `forge` too.

```bash
forge login --url https://your-infrahq.example   # asks for an API token
forge server:switch production
forge site:list
forge deploy example.com
forge env:pull example.com
forge ssh
```

## Commands

`login`, `logout`, `organization:list|switch|current` (`org:*`), `server:list|switch|current`
(`switch`, `current`), `site:list`, `site:logs`, `deploy`, `deploy:logs`, `env:pull`,
`env:push`, `command`, `tinker`, `ssh`, `ssh:configure`, `ssh:test`, `open`,
`nginx:logs|restart|status`, `php:logs|restart|status`, `database:logs|restart|shell|status`
and `background-process:list|logs|restart|status` (`daemon:*`).

## Where it differs from Laravel's CLI

- `login --url` saves which InfraHQ to talk to. `FORGE_API_BASE` does the same for one run.
- `FORGE_API_TOKEN` is read as the Forge CLI reads it, and only sent once an address is set for
  it, since it may be a Laravel Forge token. `INFRAHQ_API_TOKEN` needs no address.
- `-n`, `-q` and `--no-ansi` work anywhere on the line. Under `-n` every question takes its
  default.
- `database:shell` never puts the password on a command line: it goes to the server on
  standard input.
- `logout` keeps the address, so the next `login` goes to the same InfraHQ.
- Settings live in `~/.infrahq-forge/config.json` (mode 0600), not `~/.laravel-forge`, so the
  two can sit side by side. `FORGE_CLI_HOME` moves it.
- `open` opens the site in the InfraHQ dashboard.
- It does not check for a newer version of itself.

The commands that work over SSH (`ssh`, `tinker`, `site:logs`, `php:status`, `nginx:status`,
`database:shell` and the rest) connect to the server as `forge`, as Laravel's CLI does.
`ssh:configure` adds your key to the server through the API first.

More in
[docs/forge-compatibility.md](https://github.com/hqorgs/infrahq/blob/main/docs/forge-compatibility.md).

Windows: the SSH commands need OpenSSH's `ssh` on the `PATH`, and the shared connection they
use elsewhere is turned off, since Windows' ssh has none.

MIT licensed. `LICENSE` also carries the notice of Laravel's CLI, which this is a port of.
