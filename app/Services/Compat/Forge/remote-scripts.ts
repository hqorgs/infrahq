/**
 * What is run on a linked server, as bash. Every function here is pure: it
 * takes plain values and returns a script, so each can be read and tested
 * without a machine.
 *
 * The layout is Forge's, because Forge's own CLI goes looking for it over
 * SSH: sites in `/home/<user>/<domain>`, a background process's log at
 * `/home/<user>/.forge/daemon-<id>.log`, PHP-FPM as `php<version>-fpm`.
 *
 * Nothing a caller supplied is ever spliced into a script as code. Names are
 * checked against a pattern and refused if they do not fit; everything else
 * travels base64-encoded or single-quoted. The exceptions are the things
 * that are code by definition (a deploy script, a recipe, a command), and
 * those run as the site's unprivileged user unless the caller chose root.
 */

const USER = /^[a-z_][a-z0-9_-]{0,31}$/
const DOMAIN = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i
const IDENT = /^\w{1,63}$/
const PHP = /^\d\.\d$/
const ADDRESS = /^(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?$|^[0-9a-f:]+(?:\/\d{1,3})?$/i
const PORTS = /^\d{1,5}(?::\d{1,5})?(?:,\d{1,5}(?::\d{1,5})?)*$/
const CRON = /^[\d*/,\-a-z@ ]{1,120}$/i
const SIGNAL = /^[A-Z0-9]{2,12}$/

function must(pattern: RegExp, value: unknown, what: string): string {
  const text = String(value ?? '')
  if (!pattern.test(text))
    throw new Error(`Refusing to run: ${what} "${text}" is not a value this server can be given.`)
  return text
}

/** Single-quote for bash. */
export function q(value: unknown): string {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

function b64(value: string): string {
  return Buffer.from(value).toString('base64')
}

/** Start of every script: stop at the first failure, and send errors where output goes. */
const HEAD = 'set -euo pipefail\nexec 2>&1\nexport DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1\ncd /\n'

function write(path: string, content: string, mode: string, owner: string): string {
  return `printf %s ${q(b64(content))} | base64 -d > ${q(path)}\nchmod ${mode} ${q(path)}\nchown ${owner} ${q(path)}`
}

/**
 * Run `body` as `user` in `directory`, as a login would. The exit code is the
 * script's. `directory` is bash, already quoted: `q(path)` or `"$home"`.
 */
function asUser(user: string, directory: string, body: string): string {
  return [
    'run_file=$(mktemp /tmp/forge-run.XXXXXX)',
    `printf %s ${q(b64(body))} | base64 -d > "$run_file"`,
    'chmod 644 "$run_file"',
    'run_code=0',
    `(cd ${directory} && sudo -u ${user} -H bash "$run_file") || run_code=$?`,
    'rm -f "$run_file"',
    '[ "$run_code" -eq 0 ] || exit "$run_code"',
  ].join('\n')
}

// ---------------------------------------------------------------------------
// The server
// ---------------------------------------------------------------------------

/**
 * Prepare a fresh Ubuntu machine: the `forge` user with InfraHQ's key, the
 * packages the rest of this file relies on, and a firewall that is turned on
 * only after the ports sshd listens on are open.
 */
export function provision(publicKey: string): string {
  return `${HEAD}
echo "Connected to $(hostname): $(. /etc/os-release && echo "$PRETTY_NAME"), $(uname -m)."
if ! id -u forge >/dev/null 2>&1; then
  useradd --create-home --shell /bin/bash forge
  echo "Created the forge user."
fi
usermod -aG sudo forge
printf '%s\\n' 'forge ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/90-forge
chmod 440 /etc/sudoers.d/90-forge
chmod 755 /home/forge
install -d -m 700 -o forge -g forge /home/forge/.ssh
install -d -m 755 -o forge -g forge /home/forge/.forge
touch /home/forge/.ssh/authorized_keys
key=${q(publicKey)}
grep -qxF "$key" /home/forge/.ssh/authorized_keys || printf '%s\\n' "$key" >> /home/forge/.ssh/authorized_keys
chown forge:forge /home/forge/.ssh/authorized_keys
chmod 600 /home/forge/.ssh/authorized_keys

need=()
for package in nginx supervisor ufw cron git curl; do
  dpkg -s "$package" >/dev/null 2>&1 || need+=("$package")
done
if [ "\${#need[@]}" -gt 0 ]; then
  echo "Installing \${need[*]}."
  apt-get update -qq
  apt-get install -y -qq "\${need[@]}" >/dev/null
fi
systemctl enable --now nginx supervisor cron >/dev/null 2>&1 || true

# Open what sshd listens on before the firewall is turned on.
for port in $(sshd -T 2>/dev/null | awk '$1 == "port" { print $2 }'); do
  ufw allow "$port"/tcp >/dev/null
done
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null
echo "Firewall is on: $(ufw status | grep -c ALLOW) rules."
echo "Provisioned."
`
}

export function reboot(): string {
  // Scheduled, so this script can finish and report before the connection drops.
  return `${HEAD}echo "Rebooting in one minute."\nshutdown -r +1 >/dev/null\n`
}

const UNITS: Record<string, string> = { nginx: 'nginx', mysql: 'mysql', postgres: 'postgresql', redis: 'redis-server', supervisor: 'supervisor' }
const VERBS: Record<string, string> = { reboot: 'restart', stop: 'stop', reload: 'reload' }

export function service(name: string, action: string, phpVersion?: string): string {
  const unit = name === 'php' ? `php${must(PHP, phpVersion, 'PHP version')}-fpm` : UNITS[name]
  const verb = VERBS[action]
  if (!unit || !verb)
    throw new Error(`Refusing to run: no such service action ${name} ${action}.`)
  return `${HEAD}systemctl ${verb} ${unit}\necho "${unit}: $(systemctl is-active ${unit} || true)"\n`
}

/** The end of a file, or nothing when it is not there. */
export function tail(path: string, lines = 500): string {
  return `set -uo pipefail\n[ -r ${q(path)} ] && tail -n ${lines} ${q(path)} || true\n`
}

/** The end of the newest file matching any of the globs. */
export function tailNewest(globs: string[], lines = 500): string {
  return `set -uo pipefail\nnewest=$(ls -1t ${globs.join(' ')} 2>/dev/null | head -n1)\n[ -n "$newest" ] && tail -n ${lines} "$newest" || true\n`
}

export function truncate(path: string): string {
  return `${HEAD}[ -e ${q(path)} ] && : > ${q(path)}\necho "Cleared ${path}."\n`
}

// ---------------------------------------------------------------------------
// SSH keys
// ---------------------------------------------------------------------------

function keyBlob(publicKey: string): string {
  return must(/^[A-Z0-9+/]+=*$/i, publicKey.trim().split(/\s+/)[1], 'SSH key')
}

function authorizedKeys(user: string): string {
  must(USER, user, 'user')
  return `home=$(getent passwd ${user} | cut -d: -f6)
[ -n "$home" ] || { echo "There is no user ${user} on this server."; exit 1; }
install -d -m 700 -o ${user} -g ${user} "$home/.ssh"
file="$home/.ssh/authorized_keys"
touch "$file"`
}

export function addSshKey(user: string, publicKey: string): string {
  const blob = keyBlob(publicKey)
  return `${HEAD}${authorizedKeys(user)}
grep -vF ${q(blob)} "$file" > "$file.next" || true
printf '%s\\n' ${q(publicKey.trim())} >> "$file.next"
mv "$file.next" "$file"
chown ${user}:${user} "$file"
chmod 600 "$file"
echo "Key installed for ${user}."
`
}

export function removeSshKey(user: string, publicKey: string): string {
  const blob = keyBlob(publicKey)
  return `${HEAD}${authorizedKeys(user)}
grep -vF ${q(blob)} "$file" > "$file.next" || true
mv "$file.next" "$file"
chown ${user}:${user} "$file"
chmod 600 "$file"
echo "Key removed for ${user}."
`
}

// ---------------------------------------------------------------------------
// Firewall
// ---------------------------------------------------------------------------

export interface FirewallRule { type: string, port: string | null, ipAddress: string | null }

function ufwRule(rule: FirewallRule): string {
  const verb = rule.type === 'deny' ? 'deny' : 'allow'
  const from = rule.ipAddress ? must(ADDRESS, rule.ipAddress, 'address') : 'any'
  if (!rule.port)
    return `${verb} from ${from}`
  return `${verb} proto tcp from ${from} to any port ${must(PORTS, rule.port, 'port')}`
}

export function addFirewallRule(rule: FirewallRule): string {
  // A rule that would shut out the connection this script arrived on is refused.
  const guard = rule.type === 'deny' && !rule.ipAddress
    ? `for port in $(sshd -T 2>/dev/null | awk '$1 == "port" { print $2 }'); do
  case ",${rule.port ?? ''}," in *",$port,"*|",,") echo "Refusing to deny SSH on port $port to everyone."; exit 1;; esac
done\n`
    : ''
  return `${HEAD}${guard}ufw ${ufwRule(rule)}\nufw status | grep -c . >/dev/null\necho "Rule applied."\n`
}

export function removeFirewallRule(rule: FirewallRule): string {
  return `${HEAD}ufw delete ${ufwRule(rule)} || true\necho "Rule removed."\n`
}

// ---------------------------------------------------------------------------
// Scheduled jobs and background processes
// ---------------------------------------------------------------------------

export interface Job { id: number, name: string, user: string, schedule: string, command: string }

export function jobLog(job: Pick<Job, 'id' | 'user'>): string {
  return `/home/${must(USER, job.user, 'user')}/.forge/scheduled-${job.id}.log`
}

export function addJob(job: Job): string {
  const user = must(USER, job.user, 'user')
  const schedule = must(CRON, job.schedule, 'schedule')
  if (/[\n\r]/.test(job.command))
    throw new Error('Refusing to run: a scheduled command is one line.')
  // cron reads % as a newline.
  const line = `${schedule} ${user} ${job.command.replace(/%/g, '\\%')} > ${jobLog(job)} 2>&1`
  const file = `/etc/cron.d/forge-job-${job.id}`
  return `${HEAD}id -u ${user} >/dev/null 2>&1 || { echo "There is no user ${user} on this server."; exit 1; }
install -d -m 755 -o ${user} -g ${user} /home/${user}/.forge
${write(file, `# ${job.name.replace(/[\n\r]/g, ' ') || 'Scheduled job'}\n${line}\n`, '644', 'root:root')}
echo "Installed ${file}:"
tail -n 1 ${file}
`
}

export function removeJob(id: number): string {
  return `${HEAD}rm -f /etc/cron.d/forge-job-${Number(id)}\necho "Removed."\n`
}

export interface Daemon {
  id: number
  user: string
  command: string
  directory: string | null
  processes: number
  startsecs: number
  stopwaitsecs: number
  stopsignal: string | null
}

export function daemonLog(daemon: Pick<Daemon, 'id' | 'user'>): string {
  return `/home/${must(USER, daemon.user, 'user')}/.forge/daemon-${daemon.id}.log`
}

export function addDaemon(daemon: Daemon): string {
  const user = must(USER, daemon.user, 'user')
  if (/[\n\r]/.test(daemon.command) || /[\n\r]/.test(daemon.directory ?? ''))
    throw new Error('Refusing to run: a background process is one command.')
  const name = `daemon-${daemon.id}`
  const config = [
    `[program:${name}]`,
    // supervisor expands %(name)s, so a literal % is doubled.
    `command=${daemon.command.replace(/%/g, '%%')}`,
    ...(daemon.directory ? [`directory=${daemon.directory.replace(/%/g, '%%')}`] : []),
    `user=${user}`,
    `numprocs=${Math.max(1, Math.round(daemon.processes))}`,
    'process_name=%(program_name)s_%(process_num)02d',
    'autostart=true',
    'autorestart=true',
    `startsecs=${Math.max(0, Math.round(daemon.startsecs))}`,
    `stopwaitsecs=${Math.max(0, Math.round(daemon.stopwaitsecs))}`,
    ...(daemon.stopsignal ? [`stopsignal=${must(SIGNAL, daemon.stopsignal, 'signal')}`] : []),
    'stopasgroup=true',
    'killasgroup=true',
    'redirect_stderr=true',
    `stdout_logfile=${daemonLog(daemon)}`,
    'stdout_logfile_maxbytes=5MB',
    'stdout_logfile_backups=3',
    '',
  ].join('\n')
  return `${HEAD}id -u ${user} >/dev/null 2>&1 || { echo "There is no user ${user} on this server."; exit 1; }
install -d -m 755 -o ${user} -g ${user} /home/${user}/.forge
${write(`/etc/supervisor/conf.d/${name}.conf`, config, '644', 'root:root')}
supervisorctl reread >/dev/null
supervisorctl update ${name} >/dev/null
sleep $(( ${Math.max(0, Math.round(daemon.startsecs))} + 2 ))
supervisorctl status '${name}:*' || true
supervisorctl status '${name}:*' | grep -q RUNNING
`
}

export function removeDaemon(id: number): string {
  const name = `daemon-${Number(id)}`
  return `${HEAD}rm -f /etc/supervisor/conf.d/${name}.conf\nsupervisorctl reread >/dev/null\nsupervisorctl update ${name} >/dev/null || true\necho "Removed."\n`
}

export function daemonAction(daemon: Pick<Daemon, 'id' | 'user'>, action: string): string {
  const name = `daemon-${Number(daemon.id)}`
  if (action === 'empty-log')
    return truncate(daemonLog(daemon))
  if (!['restart', 'start', 'stop'].includes(action))
    throw new Error(`Refusing to run: no such action ${action}.`)
  return `${HEAD}supervisorctl ${action} '${name}:*' || true\nsupervisorctl status '${name}:*' || true\n`
}

// ---------------------------------------------------------------------------
// Sites
// ---------------------------------------------------------------------------

export interface Site {
  domain: string
  user: string
  /** Below the site's directory, `/public` for example. */
  webDirectory: string
  /** `8.4`, or null for a site that serves files only. */
  php: string | null
}

export function siteRoot(site: Pick<Site, 'domain' | 'user'>): string {
  return `/home/${must(USER, site.user, 'user')}/${must(DOMAIN, site.domain, 'domain')}`
}

function webRoot(site: Site): string {
  const directory = site.webDirectory && site.webDirectory !== '/' ? site.webDirectory : ''
  if (directory && !/^\/[\w./-]*$/.test(directory) || directory.includes('..'))
    throw new Error(`Refusing to run: web directory "${directory}" is not a path below the site.`)
  return `${siteRoot(site)}${directory}`
}

/** The configuration a new site is given. A later edit through the API replaces it whole. */
export function nginxConfig(site: Site): string {
  const domain = must(DOMAIN, site.domain, 'domain')
  const php = site.php ? must(PHP, site.php, 'PHP version') : null
  return [
    'server {',
    '    listen 80;',
    '    listen [::]:80;',
    `    server_name ${domain};`,
    `    root ${webRoot(site)};`,
    '',
    '    add_header X-Frame-Options "SAMEORIGIN";',
    '    add_header X-Content-Type-Options "nosniff";',
    '',
    `    index index.html${php ? ' index.php' : ''};`,
    '    charset utf-8;',
    '',
    '    location / {',
    php ? '        try_files $uri $uri/ /index.php?$query_string;' : '        try_files $uri $uri/ =404;',
    '    }',
    '',
    '    location = /favicon.ico { access_log off; log_not_found off; }',
    '    location = /robots.txt  { access_log off; log_not_found off; }',
    '',
    `    access_log /var/log/nginx/${domain}-access.log;`,
    `    error_log  /var/log/nginx/${domain}-error.log error;`,
    '',
    ...(php
      ? [
          '    location ~ \\.php$ {',
          '        fastcgi_split_path_info ^(.+\\.php)(/.+)$;',
          `        fastcgi_pass unix:/var/run/php/php${php}-fpm.sock;`,
          '        fastcgi_index index.php;',
          '        include fastcgi_params;',
          '        fastcgi_param SCRIPT_FILENAME $realpath_root$fastcgi_script_name;',
          '    }',
          '',
        ]
      : []),
    '    location ~ /\\.(?!well-known).* {',
    '        deny all;',
    '    }',
    '}',
    '',
  ].join('\n')
}

/**
 * Reload nginx and wait until the workers that held the old configuration
 * have gone. `systemctl reload` returns as soon as nginx has been told, and a
 * request in the moment after it can still be answered the old way.
 */
const RELOAD_NGINX = `master=$(cat /run/nginx.pid 2>/dev/null || true)
before=$(pgrep -P "\${master:-0}" 2>/dev/null | tr '\\n' ' ' || true)
systemctl reload nginx
for attempt in $(seq 1 50); do
  after=" $(pgrep -P "\${master:-0}" 2>/dev/null | tr '\\n' ' ' || true)"
  lingering=0
  for pid in $before; do case "$after" in *" $pid "*) lingering=1 ;; esac; done
  [ "$lingering" = 0 ] && break
  sleep 0.1
done`

/** Put a configuration in place, and put the old one back if nginx will not take it. */
function installNginx(domain: string, config: string): string {
  const available = `/etc/nginx/sites-available/${domain}`
  return `[ -e ${available} ] && cp -p ${available} ${available}.previous || true
${write(available, config, '644', 'root:root')}
ln -sfn ${available} /etc/nginx/sites-enabled/${domain}
if ! nginx -t; then
  if [ -e ${available}.previous ]; then mv ${available}.previous ${available}; else rm -f ${available} /etc/nginx/sites-enabled/${domain}; fi
  echo "nginx refused the configuration; the previous one is still in place."
  exit 1
fi
rm -f ${available}.previous
${RELOAD_NGINX}`
}

export function addSite(site: Site, config: string): string {
  const user = must(USER, site.user, 'user')
  const root = siteRoot(site)
  const web = webRoot(site)
  const page = `<!doctype html><title>${site.domain}</title><h1>${site.domain}</h1><p>This site is ready for its first deployment.</p>\n`
  return `${HEAD}if ! id -u ${user} >/dev/null 2>&1; then
  useradd --create-home --shell /bin/bash ${user}
  chmod 755 /home/${user}
  install -d -m 755 -o ${user} -g ${user} /home/${user}/.forge
  echo "Created the ${user} user."
fi
install -d -m 755 -o ${user} -g ${user} ${q(root)} ${q(web)}
if [ -z "$(ls -A ${q(web)})" ]; then
${write(`${web}/index.html`, page, '644', `${user}:${user}`)}
fi
${installNginx(site.domain, config)}
echo "Site ${site.domain} is being served from ${web}."
`
}

export function updateNginx(domain: string, config: string): string {
  return `${HEAD}${installNginx(must(DOMAIN, domain, 'domain'), config)}\necho "nginx reloaded."\n`
}

export function removeSite(site: Pick<Site, 'domain' | 'user'>): string {
  const domain = must(DOMAIN, site.domain, 'domain')
  const root = siteRoot(site)
  return `${HEAD}rm -f /etc/nginx/sites-enabled/${domain} /etc/nginx/sites-available/${domain}
nginx -t
${RELOAD_NGINX}
rm -rf -- ${q(root)}
echo "Removed ${domain}."
`
}

export function writeEnvironment(site: Pick<Site, 'domain' | 'user'>, content: string): string {
  const root = siteRoot(site)
  return `${HEAD}[ -d ${q(root)} ] || { echo "The site directory is missing."; exit 1; }
${write(`${root}/.env`, content, '600', `${site.user}:${site.user}`)}
echo "Wrote ${root}/.env ($(wc -l < ${q(`${root}/.env`)}) lines)."
`
}

/** A repository as something `git clone` takes: `owner/name` is a path on the provider. */
export function repositoryUrl(provider: string, repository: string): string {
  if (/^(?:https?:\/\/|git@|ssh:\/\/)/.test(repository))
    return repository
  const host = ({ github: 'github.com', gitlab: 'gitlab.com', bitbucket: 'bitbucket.org' } as Record<string, string>)[provider]
  if (!host || !/^[\w.-]+\/[\w./-]+$/.test(repository))
    throw new Error(`Refusing to run: "${repository}" is not a repository this server can clone.`)
  return `https://${host}/${repository.replace(/\.git$/, '')}.git`
}

export function installRepository(site: Pick<Site, 'domain' | 'user'>, url: string, branch: string): string {
  const root = siteRoot(site)
  must(/^[\w./-]{1,200}$/, branch, 'branch')
  const body = `set -euo pipefail
if [ -d .git ]; then
  git remote set-url origin ${q(url)}
  git fetch --depth 1 origin ${q(branch)}
  git checkout -B ${q(branch)} FETCH_HEAD
else
  clone=$(mktemp -d)
  git clone --depth 1 --branch ${q(branch)} ${q(url)} "$clone"
  # The placeholder page makes way for the repository.
  find . -mindepth 1 -maxdepth 1 ! -name .env -exec rm -rf {} +
  # Copying a directory's contents this way also copies the directory's own
  # mode, and a temporary directory is closed to everyone else: nginx could
  # no longer look inside the site. The site keeps the mode it had.
  mode=$(stat -c %a .)
  cp -a "$clone"/. .
  chmod "$mode" .
  rm -rf "$clone"
fi
echo "At $(git rev-parse --short HEAD): $(git log -1 --format=%s)"
`
  return `${HEAD}${asUser(site.user, q(root), body)}\n`
}

/** What a new site's deploy script does, in Forge's own terms; each step only where it applies. */
export function defaultDeployScript(): string {
  return [
    'cd $FORGE_SITE_PATH',
    'if [ -d .git ]; then git pull origin $FORGE_SITE_BRANCH; fi',
    '',
    'if [ -f composer.json ]; then',
    '    $FORGE_COMPOSER install --no-dev --no-interaction --prefer-dist --optimize-autoloader',
    'fi',
    '',
    'if [ -f artisan ]; then',
    '    $FORGE_PHP artisan migrate --force',
    'fi',
    '',
  ].join('\n')
}

export interface Deploy {
  site: Site
  script: string
  branch: string
  /** Extra variables the script may read, FORGE_ ones included. */
  env: Record<string, string>
}

/** The lines a deployment's output ends with when the site is a repository: what it is now on. */
export const DEPLOYED = /^FORGE_DEPLOYED_(COMMIT|AUTHOR|MESSAGE)=(.*)$/

/** Run the site's deploy script as its user, in its directory, and print the commit it ended on. */
export function deploy(input: Deploy): string {
  const root = siteRoot(input.site)
  const php = input.site.php ? `php${must(PHP, input.site.php, 'PHP version')}` : 'php'
  const env: Record<string, string> = {
    FORGE_SITE_PATH: root,
    FORGE_SITE_BRANCH: input.branch,
    FORGE_SITE_USER: input.site.user,
    FORGE_PHP: php,
    FORGE_PHP_FPM: `${php}-fpm`,
    FORGE_COMPOSER: 'composer',
    ...input.env,
  }
  const exports = Object.entries(env).map(([name, value]) => `export ${must(/^[A-Z_][A-Z0-9_]*$/, name, 'variable')}=${q(value)}`).join('\n')
  const body = `${exports}\nset -e\n${input.script}\n`
  return `${HEAD}[ -d ${q(root)} ] || { echo "The site directory is missing."; exit 1; }
${asUser(input.site.user, q(root), body)}
if [ -d ${q(`${root}/.git`)} ]; then
  sudo -u ${input.site.user} git -C ${q(root)} log -1 --format='FORGE_DEPLOYED_COMMIT=%H%nFORGE_DEPLOYED_AUTHOR=%an%nFORGE_DEPLOYED_MESSAGE=%s' || true
fi
`
}

/** Run one command in the site's directory as its user. */
export function command(site: Pick<Site, 'domain' | 'user'>, line: string): string {
  const root = siteRoot(site)
  return `set -uo pipefail\nexec 2>&1\n[ -d ${q(root)} ] || { echo "The site directory is missing."; exit 1; }\n${asUser(site.user, q(root), `${line}\n`)}\n`
}

/** Run a recipe: a script, as the user it names, from that user's home. */
export function recipe(user: string, script: string): string {
  must(USER, user, 'user')
  return `set -uo pipefail\nexec 2>&1\nhome=$(getent passwd ${user} | cut -d: -f6)\n[ -n "$home" ] || { echo "There is no user ${user} on this server."; exit 1; }\n${asUser(user, '"$home"', script)}\n`
}

// ---------------------------------------------------------------------------
// PHP
// ---------------------------------------------------------------------------

const PHP_EXTENSIONS = ['fpm', 'cli', 'mbstring', 'xml', 'curl', 'zip', 'bcmath', 'intl', 'mysql', 'pgsql', 'sqlite3', 'gd', 'opcache', 'readline']

export function installPhp(version: string): string {
  const v = must(PHP, version, 'PHP version')
  return `${HEAD}if ! dpkg -s php${v}-fpm >/dev/null 2>&1; then
  if ! apt-cache show php${v}-fpm >/dev/null 2>&1; then
    command -v add-apt-repository >/dev/null 2>&1 || { apt-get update -qq; apt-get install -y -qq software-properties-common >/dev/null; }
    add-apt-repository -y ppa:ondrej/php >/dev/null
    apt-get update -qq
  fi
  echo "Installing PHP ${v}."
  apt-get install -y -qq ${PHP_EXTENSIONS.map(extension => `php${v}-${extension}`).join(' ')} >/dev/null
fi
# The pool runs as forge, so a site's files and its PHP have one owner.
pool=/etc/php/${v}/fpm/pool.d/www.conf
sed -i -e 's/^user = .*/user = forge/' -e 's/^group = .*/group = forge/' -e 's/^listen.owner = .*/listen.owner = www-data/' "$pool"
systemctl enable --now php${v}-fpm >/dev/null 2>&1
systemctl restart php${v}-fpm
php${v} -v | head -n 1
echo "php${v}-fpm: $(systemctl is-active php${v}-fpm)"
`
}

export function removePhp(version: string): string {
  const v = must(PHP, version, 'PHP version')
  return `${HEAD}systemctl disable --now php${v}-fpm >/dev/null 2>&1 || true\napt-get purge -y -qq 'php${v}-*' >/dev/null\necho "Removed PHP ${v}."\n`
}

/** Point the `php` command at a version. */
export function defaultPhp(version: string): string {
  const v = must(PHP, version, 'PHP version')
  return `${HEAD}update-alternatives --set php /usr/bin/php${v}\nphp -v | head -n 1\n`
}

// ---------------------------------------------------------------------------
// Databases
// ---------------------------------------------------------------------------

/**
 * Install the engine Ubuntu ships for this family, and say which version that
 * is. A machine that already has one keeps it: the version asked for is the
 * family, not a promise of that exact release.
 */
export function installDatabase(type: string): string {
  const postgres = type.startsWith('postgres')
  const packages = postgres ? 'postgresql' : type.startsWith('mariadb') ? 'mariadb-server' : 'mysql-server'
  const unit = postgres ? 'postgresql' : type.startsWith('mariadb') ? 'mariadb' : 'mysql'
  const present = postgres ? 'ls /usr/lib/postgresql/*/bin/postgres >/dev/null 2>&1' : 'command -v mysqld >/dev/null 2>&1 || command -v mariadbd >/dev/null 2>&1'
  const ready = postgres ? 'sudo -u postgres psql -tAc "select 1"' : 'mysqladmin ping'
  return `${HEAD}if ! ${present}; then
  echo "Installing ${packages}."
  apt-get update -qq
  apt-get install -y -qq ${packages} >/dev/null
fi
systemctl enable --now ${unit} >/dev/null 2>&1
for attempt in $(seq 1 30); do
  ${ready} >/dev/null 2>&1 && break
  sleep 1
done
${postgres ? 'sudo -u postgres psql -tAc "select version()" | cut -d" " -f1-2' : 'mysql --version'}
echo "${unit}: $(systemctl is-active ${unit})"
`
}

/** Pick the client for whichever engine is installed; fail plainly when there is none. */
const ENGINE = `if systemctl is-active --quiet mysql 2>/dev/null || systemctl is-active --quiet mariadb 2>/dev/null; then engine=mysql
elif systemctl is-active --quiet postgresql 2>/dev/null; then engine=postgres
else echo "No database engine is running on this server."; exit 1; fi`

/** A string literal. MySQL reads a backslash as an escape; Postgres takes it as written. */
function sqlString(value: string, engine: 'mysql' | 'postgres'): string {
  const text = engine === 'mysql' ? value.replace(/\\/g, '\\\\') : value
  return `'${text.replace(/'/g, `''`)}'`
}

export function createDatabase(name: string): string {
  const database = must(IDENT, name, 'database name')
  return `${HEAD}${ENGINE}
if [ "$engine" = mysql ]; then
  mysql -e ${q(`CREATE DATABASE IF NOT EXISTS \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`)}
else
  sudo -u postgres psql -tAc ${q(`SELECT 1 FROM pg_database WHERE datname = '${database}'`)} | grep -q 1 || sudo -u postgres createdb ${database}
fi
echo "Database ${database} exists."
`
}

export function dropDatabase(name: string): string {
  const database = must(IDENT, name, 'database name')
  return `${HEAD}${ENGINE}
if [ "$engine" = mysql ]; then mysql -e ${q(`DROP DATABASE IF EXISTS \`${database}\``)}; else sudo -u postgres dropdb --if-exists ${database}; fi
echo "Database ${database} removed."
`
}

export function createDatabaseUser(name: string, password: string, databases: string[], readOnly: boolean): string {
  const user = must(IDENT, name, 'database user')
  const names = databases.map(database => must(IDENT, database, 'database name'))
  if (password.includes('\0'))
    throw new Error('Refusing to run: a password cannot contain a null byte.')
  const mysqlSecret = sqlString(password, 'mysql')
  const mysql = [
    `CREATE USER IF NOT EXISTS '${user}'@'%' IDENTIFIED BY ${mysqlSecret};`,
    `ALTER USER '${user}'@'%' IDENTIFIED BY ${mysqlSecret};`,
    ...names.map(database => `GRANT ${readOnly ? 'SELECT' : 'ALL PRIVILEGES'} ON \`${database}\`.* TO '${user}'@'%';`),
    'FLUSH PRIVILEGES;',
  ].join('\n')
  const postgres = [
    `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${user}') THEN CREATE ROLE "${user}" LOGIN; END IF; END $$;`,
    `ALTER ROLE "${user}" WITH LOGIN PASSWORD ${sqlString(password, 'postgres')};`,
    ...names.map(database => readOnly ? `GRANT CONNECT ON DATABASE "${database}" TO "${user}";` : `GRANT ALL PRIVILEGES ON DATABASE "${database}" TO "${user}";`),
  ].join('\n')
  // Since Postgres 15 a database's privileges no longer include its public
  // schema, so the schema is granted in each database as well.
  const inDatabase = (readOnly
    ? [
        `GRANT USAGE ON SCHEMA public TO "${user}";`,
        `GRANT SELECT ON ALL TABLES IN SCHEMA public TO "${user}";`,
        `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO "${user}";`,
      ]
    : [`GRANT ALL ON SCHEMA public TO "${user}";`]).join('\n')
  // The statements carry a password, so they are piped in rather than passed as an argument.
  return `${HEAD}${ENGINE}
if [ "$engine" = mysql ]; then
  printf %s ${q(b64(mysql))} | base64 -d | mysql
else
  printf %s ${q(b64(postgres))} | base64 -d | sudo -u postgres psql -q -v ON_ERROR_STOP=1 >/dev/null
${names.map(database => `  printf %s ${q(b64(inDatabase))} | base64 -d | sudo -u postgres psql -q -v ON_ERROR_STOP=1 -d ${database} >/dev/null`).join('\n')}
fi
echo "Database user ${user} is set up."
`
}

export function dropDatabaseUser(name: string): string {
  const user = must(IDENT, name, 'database user')
  return `${HEAD}${ENGINE}
if [ "$engine" = mysql ]; then mysql -e ${q(`DROP USER IF EXISTS '${user}'@'%'`)}; else sudo -u postgres psql -q -c ${q(`DROP ROLE IF EXISTS "${user}"`)}; fi
echo "Database user ${user} removed."
`
}
