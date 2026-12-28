<!-- adversarial review test A -->
<p align="center">
  <a href="public/logo-full.svg#gh-light-mode-only">
    <img src="public/logo-full.svg" alt="Factory Factory" width="400">
  </a>
  <a href="public/logo-full-dark.svg#gh-dark-mode-only">
    <img src="public/logo-full-dark.svg" alt="Factory Factory" width="400">
  </a>
</p>

<p align="center">
  <strong>Run Claude Code and Codex in parallel, each in an isolated git workspace.</strong>
</p>

<p align="center">
  Turn issues into branches, steer multiple agents, review changes, and keep pull requests moving from one local command center.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/factory-factory"><img src="https://img.shields.io/npm/v/factory-factory" alt="npm"></a>
  <a href="https://socket.dev/npm/package/factory-factory"><img src="https://badge.socket.dev/npm/package/factory-factory" alt="Socket Badge"></a>
  <a href="https://github.com/purplefish-ai/factory-factory/actions/workflows/ci.yml"><img src="https://github.com/purplefish-ai/factory-factory/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/purplefish-ai/factory-factory/blob/main/LICENSE"><img src="https://img.shields.io/github/license/purplefish-ai/factory-factory" alt="License"></a>
  <a href="https://factoryfactory.ai"><img src="https://img.shields.io/badge/website-factoryfactory.ai-blue" alt="Website"></a>
</p>

<p align="center">
  <img src="docs/screenshots/factory-factory.png" alt="Factory Factory workspace with agent chat, completed subagents, pull request status, and an integrated terminal" width="1000">
</p>

Factory Factory is a local workspace manager for AI coding agents. Every
workspace gets its own git worktree and branch, so agents can work on separate
tasks without stepping on each other. The UI brings chat, diffs, files,
terminals, issues, and pull request status together in one place.

## Quick start

The desktop app is no longer provided. Factory Factory runs from the npm package
(`npx factory-factory@latest serve`), which supports macOS and Linux.

### Command line

Install Git and a stable Node.js release. Node includes npx. The CLI supports
Node.js 24.x (starting at 24.0.0) and Node.js 26.8.1 or later. Run this command
in your terminal.

```bash
npx factory-factory@latest serve
```

On Linux, terminals use a native module that node-pty compiles in its install
script, and npm 12 skips dependency install scripts unless they are allowed. Add
`--allow-scripts=node-pty`, as in
`npx --allow-scripts=node-pty factory-factory@latest serve` or
`npm install -g --allow-scripts=node-pty factory-factory`. macOS needs no
install scripts.

Factory Factory opens in your browser and stores its database in
`~/factory-factory/` by default. The CLI checks Node.js, Git and the files
needed for the selected mode before creating a database. Development mode
(`--dev`) also checks for the checkout's tsx and Vite tools.

If a prerequisite is missing, the CLI prints the fix and asks before running it.
Press Enter to decline, type `y` or `yes` to accept, or press Ctrl+C to cancel
startup. In noninteractive terminals the CLI prints the instructions. Setup can
use fnm, Homebrew or WinGet when available. After installing Node.js, activate
it in your shell and rerun the command.

### Projects, agents and integrations

Choose a local Git repository when you add your first project. To start an agent
session, sign in to Claude or Codex using the setup terminal in Settings. Claude
also supports `npx factory-factory@latest claude auth login`. To work with
GitHub issues and pull requests, install the
[GitHub CLI](https://cli.github.com/) and run `gh auth login`. You can skip
GitHub setup when working locally.

See [Settings](docs/admin-settings.md) for IDE commands, default chat models,
and project configuration.

Then:

1. Add a project by selecting a local git repository. If the New Project page
   cannot load your projects, it shows the error and a Retry button. Retry loads
   the list again before showing onboarding or the Add Project form.
2. Create a workspace, or start one from a GitHub or Linear issue.
3. Choose Claude or Codex and start a session.
4. Review the agent's changes, use the integrated terminal when needed, and open
   a pull request.

## Updating

**Upgrading from 0.5.18 or earlier?** Pause new submissions and
[drain the running server](CONTRIBUTING.md#upgrading-a-server-with-in-memory-prompt-queues)
before updating. A database backup cannot recover messages that were still in
memory when the old server stopped.

When a newer stable release is available, the app shows a release notice.
Supported installations include an **Update** button; other installations show a
**How to update** button that expands installation instructions and the restart
warning. Each notice can be dismissed independently; a later version appears
again. Registry outages do not block startup or normal use.

Automatic updates support writable global npm installations on macOS and Linux
started with `ff serve`. The update waits for active agent work and queued
messages to finish, prepares the replacement, and restarts at the same address.
Restarting stops terminals and run scripts. If another Factory Factory server
was using the same installation when this server started, close the other
servers and restart this `ff serve` server to enable automatic updates.
Eligibility is checked at startup. The browser reconnects and reloads after the
replacement is ready. Failed preparation keeps the current app running. If
migration or startup fails, the updater attempts to restore the previous package
and database. If that version cannot read the durable prompt schema, rollback
stops. Preserve both database copies and recover with a compatible release. On
Linux the update allows node-pty's install script itself, so terminals keep
working under npm 12.

Claude and Codex are bundled with Factory Factory. When a release includes newer
runtime packages, their notices appear together and share the application
update. Installing an unrelated global provider CLI does not update these
bundled runtimes. Other installation methods show manual update guidance.

- **CLI:** Stop the running server, then launch the latest release with
  `pnpm dlx factory-factory@latest serve`. If you installed globally, update
  `factory-factory@latest` using the same package manager you used to install
  it, then restart `ff serve`.
- **Source checkout:** Pull the latest release, run `pnpm install` and
  `pnpm exec tsx src/cli/index.ts build`, then restart the server.

Manual updates require a restart. Your database remains in the configured data
directory.

## What it does

- **Parallel, isolated work:** Each task runs in a dedicated worktree and branch
  while your main checkout stays untouched.
- **One workspace for the whole task:** Chat with agents, inspect files and
  diffs, run commands, and track PR state without switching tools.
- **Claude and Codex sessions:** Factory Factory connects to both providers
  through the Agent Client Protocol (ACP), with resumable sessions and runtime
  model options.
- **Issue-to-PR workflow:** Pull assigned work from GitHub or Linear, link it to
  a workspace, and follow it through to merge.
- **Global search:** Use the header search button or `Cmd/Ctrl+K` to find
  projects, workspaces, and named conversations. Search matches workspace
  descriptions, branches, linked issue IDs, and cached PR titles/numbers too.
  Empty input shows recently updated items; **Include archived** reveals saved
  metadata for archived items. Active conversation results open the selected
  chat; archived results open a read-only metadata preview. Message bodies and
  repository contents are not searched yet.
- **Automatic PR progression:** Ratchet watches open pull requests and can
  dispatch follow-up agents for failing CI and actionable review feedback.
- **Repeatable automation:** Quick actions, scheduled automations, and child
  workspaces help split up or repeat common workflows.

The core model is intentionally small:

```text
Project (a local git repository)
└── Workspace (an isolated worktree and branch)
    ├── Agent sessions (Claude or Codex over ACP)
    └── Terminal, files, changes, and pull request state
```

### Queued messages and uncertain delivery

These controls are part of the upcoming 0.6.0 release. In 0.5.18, queued
messages stay in memory and are lost when the server exits.

Once the server accepts a message, you can close the tab. The server keeps the
message and its attachments across restarts and sends it when the session is
ready.

If you see **Delivery unknown**, check the agent's work before deciding. An
interrupted request may already have changed files or run a command. When the
server cannot confirm an earlier send, later messages in that session wait.
Other sessions can continue.

- **Continue without resending** leaves the earlier result unknown and lets the
  queue proceed once all uncertainties are resolved.
- **Send again** starts a new attempt. It can repeat the earlier action.
- **Discard local copy** removes a draft whose acceptance the browser could not
  confirm. It cannot cancel work the server already accepted.

After restoring a backup, review the waiting messages and cancel any that
already ran before choosing **Resume waiting messages**.

### Local Claude accounts

To use a second Claude subscription, sign in to Claude Code with its own
configuration directory. In a POSIX shell:

```bash
CLAUDE_CONFIG_DIR="$HOME/.claude-work" ff claude auth login
```

In **Settings → Claude accounts**, register the absolute path to that directory
and give it a label. In a new Claude chat or workspace, choose the profile by
name or use **Auto**. Auto prefers eligible subscription profiles with more
remaining plan quota. The chat keeps its selected profile when it resumes. Auto
uses **Native default** when no registered profile is enabled. Otherwise, select
**Native default** explicitly to use the active login in your default Claude
Code setup.

## Install and run

For regular use, install the CLI globally:

```bash
npm install -g factory-factory
ff serve
```

Useful commands:

```bash
ff serve --help     # Ports, database path, host, and other options
ff proxy            # Share the app through a password-protected Cloudflare tunnel
ff tailscale        # Start with private HTTPS access through your Tailscale network
ff backup           # Back up the database, encryption key and Codex accounts
```

`ff proxy` requires `cloudflared` on your `PATH`. Factory Factory automatically
runs database migrations, finds an available port, and opens the browser when
the server is ready. cloudflared always reaches the server through a local proxy
started by the command:

- **Password-protected (default).** The command prints a six-character password
  and a direct link that signs in without it. **Anyone who signs in has full
  access, including chat, terminals and running commands on this machine**, the
  same as a local browser. The proxy authenticates each request (the direct
  link, or a `__Host-` session cookie that is `Secure`, `HttpOnly` and
  `SameSite=Lax`). A signed-in request may change state or open a WebSocket only
  when its `Origin` is exactly the tunnel's own `https://*.trycloudflare.com`
  origin; other origins (including other tunnels and `localhost` pages), and
  state-changing requests or WebSockets without an `Origin`, are refused at the
  proxy. Accepted requests are forwarded without forwarded-address headers, and
  those that carry an `Origin` get the backend's own loopback origin instead, so
  the backend's allowed-origin list never includes the tunnel. Wrong passwords
  are limited per client (5 per 5 minutes) and across all clients (20 per 5
  minutes, at most 5,760 guesses a day against about 2.2 billion possible
  passwords); while the global limit is reached, password sign-in is paused for
  everyone, but signed-in browsers and the direct link keep working. `--private`
  is still accepted and changes nothing.
- **Public (`ff proxy --public`).** No password: **anyone with the URL can view
  the app, including workspace file contents**. The proxy forwards only `GET`
  and `HEAD` requests without a body and refuses every other method and every
  WebSocket upgrade, whatever headers or `Origin` the client sends, so nothing
  reached through a public tunnel can change data, send prompts or open chat and
  terminals; tRPC runs only queries over `GET`. It also refuses the queries that
  start processes (sub-agent browsing, provider model lists, CLI health) or read
  beyond this instance's data (GitHub previews, PR details and diffs, and search
  through your `gh` login, path probes, server logs, data export). `--public`
  cannot be combined with `--private`.

Both tunnel modes disable inherited `TRUST_PROXY_HEADERS` before launching the
backend, and a `.env` file never overrides what they set. A public tunnel keeps
(or adds) forwarded-address headers, so the backend also refuses its
trusted-local operations. A password-protected tunnel relies on the backend
accepting its own loopback origin, which it does only while every
`CORS_ALLOWED_ORIGINS` entry in your environment is a valid loopback origin (the
default). Otherwise, including for a malformed or empty entry, its mutations and
WebSockets are refused.

The server listens on loopback only unless you pass another address with
`ff serve --host` (for example `--host 0.0.0.0` on a remote machine you reach
over a private network). While it listens on loopback and every allowed origin
is a loopback one (the default, and every local launch mode), its own page is
always an allowed origin: an `http:` loopback origin (`localhost`, `127.x.x.x`
or `[::1]`) on the port the server actually bound. When the requested port is
taken and the server falls back to the next free one (for example a second
`ff serve` while another holds 3001), the app on that port keeps working without
listing it in `CORS_ALLOWED_ORIGINS`. Loopback pages on other, unconfigured
ports are still rejected. A server bound beyond loopback, or configured with a
public origin (`ff tailscale`, a reverse proxy), allows only the configured
origins.

Port selection rejects values outside the integer range 1–65535 before starting
a process or binding a socket, then checks listening processes with `lsof` on
Unix. If that check fails, including when another user's listener is hidden, it
verifies the port with a bind attempt before selecting it.

### Database upgrades

Every launch (`ff serve`, `ff proxy` and `ff tailscale`) applies pending
database migrations before starting. An older version refuses to start on a
database a newer version has migrated, naming the migrations it does not know;
upgrade Factory Factory and start it again. The `ff` commands accept
`FF_ALLOW_UNKNOWN_MIGRATIONS=1` to start anyway with a warning, at the risk of
errors from the mismatched schema. Development mode (`ff serve --dev`) always
warns and continues instead of refusing.

Before applying pending migrations to an existing database, every launch (and
`ff db:migrate`) takes a SQLite online backup into `db-backups/` beside the
database, for example
`~/factory-factory/db-backups/data.db-pre-migration-<UTC time>.db`. The three
newest backups per database are kept. No backup is taken when nothing is
pending. If the backup cannot be written (a full disk, a read-only directory),
startup stops before applying any migration and says why, because an older
version cannot open a migrated database. Set
`FF_ALLOW_MIGRATION_WITHOUT_BACKUP=1` to warn and migrate without a backup;
every launch and `ff db:migrate` honours it. The in-app update takes its own
snapshot and sets it for its `db:migrate`. If the new version had migrations to
apply and its `db:migrate` left no new backup in `db-backups/`, the update keeps
its snapshot of the database as it was before the update and logs, as an error,
where it is; an update with nothing to migrate keeps nothing extra and leaves
`db-backups/` untouched. It is kept in the first of these places that works:
`db-backups/` as an ordinary `data.db-pre-migration-<UTC time>.db`, counted
among the three kept and pruned like the others; beside the installed package
(the directory holding the `factory-factory` package, for example
`/usr/local/lib/node_modules/`) as
`.factory-factory-database-backup-<UTC time>.db`; or, if neither could be made,
inside the update's `.factory-factory-update-*` directory there, as
`database-backup`. Nothing deletes the last two: a kept
`.factory-factory-update-*` directory, in the same directory as the package,
then holds only that snapshot, and the next update does not reuse it. Once the
updated version works and you no longer want to go back to the database from
before the update, delete the `.factory-factory-database-backup-*` file, or the
whole `.factory-factory-update-*` directory while no update is running. When the
backup succeeds, a failed migration's error names it; to restore it, stop
Factory Factory, copy the backup over the database file and delete its `-wal`
and `-shm` files.

To take a complete backup yourself, run `ff backup`. It is safe while Factory
Factory is running: it takes a SQLite online backup, so the server is neither
stopped nor blocked, and never copies the `-wal` or `-shm` files by hand. It
writes one new directory, by default `db-backups/backup-<UTC time>/` beside the
database (choose another with `--output <path>`, which must not exist), holding
`database.db`, `encryption.key` and `codex-accounts/` when they exist under the
data directory (`BASE_DIR`, default `~/factory-factory`), and a `manifest.json`
recording the format, application version and the database and data directory it
came from. The command prints both paths. Manual backups are never pruned. The
backup is written under a `.partial` name and renamed when complete, so a
directory still ending in `.partial` was left by an interrupted run, or belongs
to one still running: it is not a usable backup, and you can delete it once no
backup is running. The next run that writes to the default `db-backups/` reports
leftover `backup-<UTC time>.partial` directories there; one left beside a
`--output` path is reported only when you retry that path. Symbolic links under
`codex-accounts/` are not followed or copied; the command lists each one it
skips, so read its output when you verify a backup. If `encryption.key` or
`codex-accounts/` itself is a symbolic link, the backup fails rather than follow
it; replace the link with the real file or directory first. The key and accounts
are copied just after the database snapshot, so account sign-ins can be slightly
newer than the database if they change while the backup runs. **The backup
contains credentials** (the encryption key that protects stored secrets and the
Codex account sign-ins): it is readable only by you, so keep it that way and
store it somewhere you trust. The database and the data directory are chosen
separately (`DATABASE_PATH` or `--database-path`, and `BASE_DIR`); the command
warns when the database is outside the data directory, because the key must
belong to the same installation as the database.

Startup warns, without failing, when an applied migration's file has changed
since it was applied, or when a migration that disabled foreign keys left rows
that reference missing records.

### Access through Tailscale

Connect the host and your other device to Tailscale, then run:

```bash
ff tailscale
# From a source checkout (run pnpm build first):
pnpm tailscale
```

The command discovers this machine's Tailscale DNS name, starts its own
production Factory Factory instance on loopback, and shares the actual server
port through foreground Tailscale Serve. Open the printed HTTPS URL on your
other device, or scan the terminal QR code. If Tailscale prints a setup link,
follow it to enable HTTPS/Serve for your tailnet. The `tailscale` CLI must be
available on your `PATH`, connected, and permitted to configure Serve.

Access follows your tailnet's access rules, including any node sharing rules;
there is no additional Factory Factory password. Anyone those rules permit to
reach this endpoint can manage workspaces and execute commands. This command
uses Serve, not public Funnel, and configures HTTP and WebSocket origins without
requiring manual environment changes.

#### Open the agent's localhost links

Agents run on the host, so they print links such as
`http://127.0.0.1:6173/?path=/story/...`. When you use Factory Factory through
`ff tailscale` from another device, chat links to `localhost`, `127.0.0.1`,
`[::1]` or `0.0.0.0` with a port, and the Run button, open through
`/proxy/<port>/...` on the Factory Factory address. That shares the port with
foreground Tailscale Serve and redirects to
`https://<machine>.ts.net:<port>/...`. The link text stays as the agent wrote
it. Each app keeps its own origin, so root-relative assets, live reload and
WebSockets work, and it cannot use Factory Factory's API as you.

- Clicks inside Factory Factory share immediately. Links opened from other
  sites, or prefetched, show a **Share port** confirmation first.
- Ports below 1024, Factory Factory's own ports, other Factory Factory servers,
  and well-known database and infrastructure ports (Docker, PostgreSQL, MySQL,
  Redis, MongoDB, Elasticsearch, memcached, Prisma Studio) are never shared.
- Shared ports reach everyone who can reach this machine on your tailnet,
  including node sharing. Tailnet policies that allow only port 443 block them.
- Shares last until Factory Factory stops or the share's Tailscale Serve process
  exits; the next visit shares the port again. If Factory Factory crashes on
  macOS or Linux, the next start stops leftover Serve listeners.
- Under `ff tailscale`, the Run button no longer starts a public cloudflared
  tunnel.

Chat links to files under the host's `/tmp` directory also open in the workspace
file viewer. The viewer reads the file when opened, so the link works while the
file is still present on the host.

Press Ctrl+C to stop both the owned server and its Tailscale exposure. Existing
Serve/Funnel listeners are preserved; if HTTPS port 443 is occupied, use
`ff tailscale --https-port 8443` (or `pnpm tailscale --https-port 8443`).
`--backend-port` selects the first local port to try (default 3001), and
`--database-path` selects a database; otherwise the normal Factory Factory
database is used. Source checkouts require `pnpm build` after code changes.

### Install on your phone

Factory Factory can be installed as a web app that opens in its own window,
without browser tabs or an address bar. Open the HTTPS address printed by
`ff tailscale` on your phone, then:

- **Android (Chrome):** Open the browser menu, select **Add to Home screen** or
  **Install app**, and follow the installation prompt.
- **iPhone (Safari):** Select **Share → Add to Home Screen**, enable **Open as
  Web App** if shown, then tap **Add**.

Launch Factory Factory from the new home-screen icon. The same frontend runs
against your existing server, so frontend updates arrive when you reload the app
after updating the server. The host server must stay running and your phone must
remain connected to Tailscale. Installation does not add offline workspace
access or keep sessions connected while the phone suspends the app; reopen it to
reconnect. No app store account or native mobile build is needed.

On desktop, install from Chrome or Edge's address bar or browser menu. With
Window Controls Overlay enabled, the project/workspace header shares one row
with the native window controls; drag empty header space to move the window. The
compact controls sit on a subtly tinted surface with curved ends, leaving room
for native controls on either side. The row can grow to accommodate larger
appearance fonts. Browsers that do not support the overlay, including Safari web
apps, keep their standard title bar.

For builds using relative assets (`VITE_BASE_PATH=./`) behind a path-based
proxy, also set `VITE_WEB_APP_BASE_PATH` to the absolute deployment prefix (e.g.
`/machine/example/api/port/3000/`). Installation links then remain stable when
opening a deep route. By default, installation links use `/`, or the absolute
prefix configured through `VITE_BASE_PATH`.

### Docker

A Docker image is no longer provided. Earlier images published to the GitHub
container registry are not updated. To run Factory Factory on a remote machine,
install the CLI there and reach it through `ff tailscale`, `ff proxy` or your
own reverse proxy.

### Hosting behind your own reverse proxy

To serve Factory Factory from your own domain (e.g. `https://ff.example.com`)
via nginx, Caddy, or another reverse proxy:

- Set `CORS_ALLOWED_ORIGINS` to the exact public origin(s), comma-separated:
  `CORS_ALLOWED_ORIGINS=https://ff.example.com`. This gates HTTP CORS, every
  tRPC API request that carries an `Origin` header, and WebSocket upgrades,
  which must always carry an allowed `Origin`; non-loopback origins must match
  exactly (scheme + host + non-default port, no trailing slash). With a public
  origin configured, the backend no longer implies its own loopback origin, so
  only the listed origins are accepted. While the backend listens on loopback,
  tRPC requests must also use a loopback `Host` or the host of an allowed
  origin, which blocks DNS rebinding; a proxy that forwards
  `Host: ff.example.com` is covered by the setting above.
- Keep the server on loopback so only your proxy can reach it: leave
  `BACKEND_HOST` unset (the backend then binds `127.0.0.1` and, where IPv6 is
  available, `::1`), or set it to `localhost` or `127.0.0.1`.
- Disable response buffering for `/api/trpc`. The app streams query results as
  each one finishes, and a buffering proxy delays them until the whole batch is
  done.

By default the server rejects privileged HTTP requests and WebSocket upgrades
that carry client-address headers (`x-forwarded-for`, `cf-connecting-ip`, etc.),
because it expects to sit behind an authenticated proxy that strips them. If
your reverse proxy adds these headers, either strip them before forwarding, or
set `TRUST_PROXY_HEADERS=true` to accept them. **Only enable
`TRUST_PROXY_HEADERS` when the backend is reachable solely through your trusted
proxy** (i.e. bound to loopback) — otherwise clients could spoof address
headers. The remote-address trust check (loopback / `TRUSTED_LOCAL_CIDRS`) still
applies.

For local testing from an origin that isn't in `CORS_ALLOWED_ORIGINS` (an
alternate dev frontend, curl/Postman, or a LAN device that also satisfies
`TRUSTED_LOCAL_CIDRS`), set `DISABLE_CORS_CHECKS=true` to skip Origin and `Host`
validation entirely. **Local dev only** — never set this in a deployed or
reverse-proxied environment; it removes the app's only defense against a
malicious webpage you have open calling the local API on your behalf
(workspace/project creation, local command execution).

## Security

> [!WARNING] Factory Factory runs coding agents that can execute commands and
> modify files without manual confirmation. Workspaces isolate git branches;
> they are not containers or security sandboxes.

Use Factory Factory only with repositories and agent instructions you trust.
Review changes before merging, protect your GitHub and Linear credentials, and
consider a VM or container when working with untrusted code.

## Development

Use pnpm 12.24.0, pinned in `package.json`. Dependency build permissions live in
`pnpm-workspace.yaml` under `allowBuilds`; review new build scripts with
`pnpm approve-builds` when adding or updating dependencies.

Source checkout installation generates the Prisma TypeScript client.
`pnpm build` regenerates it before compiling the runtime client into
`dist/prisma/generated`. Published packages ship that compiled client and run no
install scripts of their own. The Prisma CLI is a development dependency, so
installed packages include neither it nor Prisma Studio.

`pnpm db:studio` opens Prisma Studio on the database the app would use:
`DATABASE_PATH`, then `BASE_DIR/data.db` (default `~/factory-factory/data.db`).
Relative paths resolve from the checkout root. Pass `--port 5556` to request a
specific port; otherwise Prisma selects an available one. Set `BROWSER=none` to
start Studio without opening a browser. Windows UNC and device paths are
rejected because Prisma Studio cannot preserve their location.

Development requires Git 2.32 or newer for lint-staged. Builds and typechecks
use TypeScript 7 through the `@typescript/native` package alias. The
`typescript` alias provides Microsoft's TypeScript 6 compatibility API for
guardrail scripts and tools that parse source files; `tsc` runs version 7 and
`tsc6` runs version 6.

```bash
git clone https://github.com/purplefish-ai/factory-factory.git
cd factory-factory
pnpm install
pnpm dev
```

Production builds use `pnpm build`. From a fresh source checkout,
`pnpm exec tsx src/cli/index.ts build` runs that same pipeline, including output
cleanup, import validation and repairs, prompt copying, and client chunk
budgets. A bare `ff build` works when `ff` is linked to that checkout. Install
dependencies first and use the pinned pnpm version on your `PATH`; the CLI does
not download build tools.

Published packages include production assets and omit the build sources and
configuration. Their `ff build` command is unsupported, even when run inside a
separate checkout. Reinstall the package if its production assets are missing;
use the checkout's CLI when building from source.

Follow the shared [verification policy](CONTRIBUTING.md#verification) before
opening a pull request. See [CONTRIBUTING.md](CONTRIBUTING.md) for conventions,
and the [documentation index](docs/README.md) for current guides, proposals, and
historical records.

## Acknowledgements

Factory Factory was inspired by [Conductor](https://conductor.build),
[VibeKanban](https://vibekanban.com),
[Gastown](https://github.com/steveyegge/gastown), and
[Multiclaude](https://github.com/dlorenc/multiclaude).

## License

[MIT](LICENSE)
