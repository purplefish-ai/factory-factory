# npm package security

The browser UI is compiled into `dist/client` by Vite. Its source dependencies
belong in `devDependencies`; npm users consume the built assets. Keep packages
needed by backend, CLI or shared runtime modules in `dependencies`. Do not move
a package solely because a source scan misses a dynamic import.

The production browser build omits the mobile baseline and transcript scroll
fixture modules. Their lazy imports are created only when their routes are
enabled. Development keeps both fixtures; `VITE_ENABLE_MOBILE_BASELINE=1` also
allows a production build to include the mobile baseline for explicit testing.

The November 5, 2026 cleanup moves 45 client-only direct dependencies out of the
consumer runtime set. The installed macOS arm64 production graph drops from 70
to 25 direct packages and from 634 to 328 distinct package/version pairs. These
counts describe the locked checkout graph on that platform, not every possible
npm consumer resolution.

The Prisma CLI is a development dependency: the runtime uses the compiled client
and its own migration runner, and Prisma Studio is the checkout-only
`pnpm db:studio`. Keep `prisma` out of `dependencies`;
`scripts/check-prisma-versions.mjs` rejects it there. That move removed its
browser-related dependencies, the `prisma` and `@prisma/engines` install
scripts, and the Effect advisory from npm installs; see the
[dependency security review](dependency-security.md#targeted-review-of-the-055-export).

The terminal QR code printed by `ff tailscale` and `ff proxy` uses `qr`, an
exactly pinned encoder with no dependencies, published from its GitHub
repository with npm provenance. It replaced `qrcode` on December 5, 2026, which
alone added 29 packages to a clean npm install of the tarball, including
`yargs@15.4.1`, `pngjs@5.0.0` and `dijkstrajs@1.0.3`. With `qr` as the one
addition, the swap removed 28 lockfile entries from that install on macOS arm64.
`src/cli/terminal-qr.ts` draws the module matrix itself, so the terminal output
does not depend on a library renderer.

Also on December 5, 2026, Node built-ins and local code replaced three runtime
dependencies: `chalk` (`util.styleText` through `src/cli/terminal-style.ts`),
`dotenv` (`process.loadEnvFile` through `loadEnvFile` in
`src/backend/lib/env.ts`) and `p-limit`
(`src/backend/lib/concurrency-limit.ts`). The unused direct `undici` dependency
was removed, but undici is still installed as the Slack socket client's peer. A
clean npm install of the tarball on macOS arm64 went from 208 to 204 lockfile
entries and from 170 to 166 installed packages: `chalk`, `dotenv`, `p-limit` and
`yocto-queue` are gone. npm resolved Slack's undici peer to 8.14.1, while the
checkout's lockfile keeps 7.30.1.

CI and the npm release workflow run the tarball through `npm exec` from a
temporary directory with its own npm cache, then exercise CLI startup, database
migration, SQLite queries, a real PTY spawn and one workspace: a project on a
temporary repository, a workspace whose first prompt the scripted fake Codex
app-server answers, and its Git worktree. The fake is copied from the checkout;
the package does not ship it. Pull requests that change the application run this
on Ubuntu for each supported Node floor and on macOS for the oldest; the release
workflow runs it on Ubuntu, macOS and Windows for four Node versions. Windows
skips the workspace turn, because it cannot start a Node script as the Codex
executable. Repository dependency maintenance continues to use the pinned pnpm
version.

## Production artifacts

The backend build excludes tests, test helpers, fixtures and testing utilities.
The build and prepack checks reject these files and development scripts in
`dist`, including files pulled back in through a runtime import or left by a
stale build. Tests remain part of the source checkout and its normal typecheck
and test suite. Release verification also inspects the packed tarball before
running the consumer smoke checks, so archive contents are checked independently
of the build directory.

## Installation hook

The published package has no install scripts.
`scripts/prepare-runtime-metadata.mjs` removes `preinstall`, `install`,
`postinstall` and `prepare` from the packed manifest, and
`scripts/postinstall.mjs` is not shipped. Source checkouts keep the repository
manifest: pnpm runs its root `postinstall`, which generates the Prisma client,
and `prepare`, which configures the Git hooks. Published installs use the
compiled Prisma client.

npm 12 blocks dependency install scripts unless `allowScripts` (in a project's
`package.json`) or the `allow-scripts` config approves them; its default is
empty. This also applies to `npm install -g` and `npx`, where nothing in the
package can approve itself. npm 11 runs unapproved scripts with a notice;
`--ignore-scripts` skips them in both. See npm's
[`allow-scripts` configuration](https://docs.npmjs.com/cli/v12/using-npm/config#allow-scripts)
and
[`npm install-scripts`](https://docs.npmjs.com/cli/v12/commands/npm-install-scripts).
Measured on December 5, 2026 with npm 12.2.3 and 11.21.3 on macOS arm64:

| Install of the 0.5.16 tarball          | Scripts run              | `spawn-helper` | PTY spawn              |
| -------------------------------------- | ------------------------ | -------------- | ---------------------- |
| npm 12 `install -g`                    | none, warning lists both | 0644           | `posix_spawnp failed.` |
| npm 12 `npm exec`/`npx`                | none, no warning         | 0644           | `posix_spawnp failed.` |
| npm 11 `install -g`                    | both, notice lists both  | 0755           | works                  |
| npm 11 `npm exec`/`npx`                | both, no notice          | 0755           | works                  |
| npm 11 `--ignore-scripts` (both forms) | none                     | 0644           | `posix_spawnp failed.` |

node-pty 1.1.0's registry archive ships the Darwin `spawn-helper` with mode
0644, and node-pty's own scripts do not repair it. Its macOS prebuilds are
otherwise enough: `chmod 755` alone made the spawn succeed. Terminals now repair
the mode at runtime: `src/backend/lib/node-pty.ts` loads node-pty for every PTY
spawn and, once per process, makes the current platform's
`prebuilds/<platform>-<arch>/spawn-helper` executable. It resolves the real
node-pty package directory, skips symlinks and paths outside it, and leaves an
already executable helper alone, so read-only installs work once the helper is
executable. If the helper is not executable and cannot be changed, for example
in a root-owned global install, terminal creation fails with the `chmod` command
to run.

node-pty 1.1.0 has no Linux prebuild. Linux installs compile it in node-pty's
`install` script, so terminals need `--allow-scripts=node-pty` under npm 12
(verified in a `node:24` container: without it node-pty cannot load `pty.node`;
with it a PTY spawns). The loader's error says so. Windows prebuilds exist but
have not been tried without install scripts.

`dependencies` pins node-pty to the exact version `allowBuilds` approves, so npm
users install the reviewed script. The in-app updater
(`src/cli/application-update-installer.ts`) runs `npm install --global`, which
npm 12 treats like any global install. On Linux it reads the release's
`dependencies` with `npm view` first and adds `--allow-scripts=node-pty@<pin>`.
npm matches that entry against the registry tarball URL node-pty resolved to,
not the package's own manifest. It rejects ranges with a warning, so a release
that declares a range gets the bare name `node-pty`, which approves the script
of whichever version the range resolves to. A release without node-pty gets no
flag. macOS updates add none: the prebuild and the runtime helper repair
suffice. The CLI flag replaces any `allow-scripts` from `.npmrc` for that
install, with a warning; no other dependency has an install script.

Measured on December 5, 2026 in Debian arm64 containers (`node:24.0.0`,
`node:26.14.0`) with the updater's exact command line, a fresh prefix and npm
cache, and the packed tarball in place of `factory-factory@<version>`. Every
`--allow-scripts=node-pty@1.1.0` leg exited 0, compiled `pty.node`, passed the
updater's `--version` and `sqlite-runtime.mjs` checks, and spawned a PTY through
`scripts/check-installed-native-runtime.mjs`:

| npm                                                    | `--allow-scripts=node-pty@1.1.0`                       |
| ------------------------------------------------------ | ------------------------------------------------------ |
| 10.9.4                                                 | no warning; scripts run                                |
| 11.3.0 (Node 24.0.0), 11.10.0, 11.15.0                 | `Unknown cli config "--allow-scripts"`; scripts run    |
| 11.19.0 (Node 26.8.1), 11.20.0, 11.21.3 (Node 26.14.0) | no warning; scripts run                                |
| 12.0.0, 12.2.3 (on Node 26.14.0 and 24.0.0)            | node-pty's scripts run; nothing blocked and no warning |
| 12.2.3 on `linux/amd64` (emulated), Node 26.14.0       | node-pty's scripts run; nothing blocked and no warning |

npm 11.16.0 is the first 11.x release that defines `allow-scripts`; npm 11 runs
unlisted scripts either way. Without the flag, npm 11.3.0 still compiled
node-pty, while npm 12.0.0 and 12.2.3 blocked its scripts with a warning, and
the updater's probe failed to load `pty.node`, which refuses the update. Under
12.2.3 the bare `node-pty` also worked; `node-pty@1.0.0` did not match 1.1.0 and
`node-pty@^1.1.0` was dropped with a warning, both leaving the scripts blocked.
npm 12.2.3 warns that it does not support Node 24.0.0 (it wants `^24.15.0`) but
works. The installed updater, built from this checkout with its version
rewritten to 0.5.15, also prepared the published 0.5.16 under npm 12.2.3 in
`node:26.14.0`. It passed the bare `--allow-scripts=node-pty` that 0.5.16's
`^1.1.0` produces, compiled node-pty and spawned a PTY from the staged release.

The PR macOS leg of the packed-consumer smoke installs with `--ignore-scripts`,
checks that `spawn-helper` is still 0644, then starts a terminal through the
server and through `scripts/check-installed-native-runtime.mjs`. The release
workflow does the same on macOS with Node 26.14.0.

## Published dependency graph

npm users (`npx factory-factory`, `npm i -g factory-factory`) do not get the
checkout's `pnpm-lock.yaml`, the overrides and patches in `pnpm-workspace.yaml`,
`allowBuilds`, the three-day release-age wait or the trust policy. npm resolves
every transitive range in the published manifests afresh at install time. That
is how 0.5.16 shipped `effect@3.20.0` with
[GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw) through
the Prisma CLI, although the checkout overrode it to 3.22.1; making the Prisma
CLI a development dependency, after 0.5.16, removed it from the next release's
graph. Direct version pins alone would not prevent such a gap.

Two checks now watch what npm users actually install. Both run
`scripts/consumer-audit.ts`, which installs the package with npm into a new
directory with its own npm cache, the default registry and an empty user
configuration, skipping install scripts (they do not change what npm resolves),
then runs `npm audit --omit=dev` there. An advisory fails the check unless a
reviewed entry in `scripts/consumer-audit-exceptions.json` covers it (see
[consumer audit exceptions](dependency-security.md#consumer-audit-exceptions)).
The report lists each advisory with its shortest dependency path from
`factory-factory`.

- **Release gate.** The `consumer-audit` job in `npm-publish.yml` installs the
  exact packed tarball on Ubuntu after the build, and `stage` needs it. An
  invalid, expired or unused exception also fails it. Dry runs
  (`workflow_dispatch` with `dry_run`) run it too, without credentials.
- **Weekly check.** `published-package-audit.yml` runs on Mondays at 07:29 UTC
  and on demand, installing `factory-factory@latest` or the `version` input from
  the registry. Unused exceptions are reported, not failed: a later release may
  have removed the package. When it finds advisories the run fails; a scheduled
  run, or a manual one with `open_issue`, also opens or updates the one open
  issue labelled `published-package-advisory` with the advisories, their paths
  and what to do. It does not close the issue when a later run passes. An
  install or audit error fails the run without touching the issue. An invalid or
  expired exception covers nothing, so the advisory it named is reported in the
  issue like any other.

The fix for an advisory npm users get is in `package.json`: raise the direct
dependency that brings the package in to a release whose ranges exclude the
vulnerable version, or replace or remove it, then cut a patch release. A pnpm
override fixes only the checkout.

Each check also writes a drift report to its job summary: the installed
`name@version` set against the production closure of the lockfile at the same
commit (the release gate) or at the version's `v<version>` tag (the weekly
check), for the runner's platform. It lists version differences, packages only
one side has, and which of them the checkout overrides or patches. Drift is
expected and never fails a run. For 0.5.16 on macOS arm64, 263 package names
matched and 35 differed, 11 of them overridden or patched in the checkout; for
the December 5, 2026 `main`, 135 matched and 23 differed, 6 of them overridden.

Fresh resolution also delivers upstream fixes without a release: once a fixed
transitive release satisfies the published ranges, new installs get it. The same
0.5.16 install resolved `cross-spawn@7.1.2`, the fix for GHSA-w3gc-668g-rf8f,
while its own lockfile still held 7.1.0. Existing installations and cached `npx`
copies keep what they resolved until they reinstall.

To run the checks locally, from a checkout with dependencies installed, give
each run a new directory outside the repository:

```sh
pnpm exec tsx scripts/consumer-audit.ts install --directory /tmp/ff-consumer --tarball factory-factory-<version>.tgz
pnpm exec tsx scripts/consumer-audit.ts audit --directory /tmp/ff-consumer
pnpm exec tsx scripts/consumer-audit.ts drift --directory /tmp/ff-consumer --lockfile pnpm-lock.yaml --lockfile-label pnpm-lock.yaml
```

`--package factory-factory@<version>` installs a published version instead.

### Why not a shrinkwrap

Publishing an `npm-shrinkwrap.json` that reproduces the pnpm production graph
was built and rejected on December 5, 2026 (branch `sc-npm-shrinkwrap`, commit
b766b4e5f, not merged). Do not retry it unless npm changes the behaviour below:

- npm 12 no longer reads `npm-shrinkwrap.json` inside a dependency's tarball
  ([npm v12.0.0 release notes](https://github.com/npm/cli/releases/tag/v12.0.0)),
  which is how every `npx` and global install consumes this package.
- npm 11 reads it but ignores `os` and `cpu` for its entries, so it installed
  every platform's Claude and Codex binaries: about 8.5 GB instead of 1.5 GB.
- npm reads a dependency's shrinkwrap only when installing from the registry, so
  the packed-tarball checks before staging could never exercise it.

### Residual risk and deferred options

An advisory audit sees only published advisories. A malicious transitive release
that npm users install within its first days, before anyone reports it, is not
covered: the release-age wait and trust policy protect the checkout, not npm
users, and Socket reviews the checkout's graph. The deferred option is
`bundleDependencies`, which ships the reviewed `node_modules` inside the
tarball. It needs a design for platform-specific native modules (`node-pty`,
`better-sqlite3`) and agent runtime binaries, and clean installs on every
supported platform, before it can be adopted.
