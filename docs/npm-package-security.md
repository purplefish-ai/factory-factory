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
addition, that install drops by 28, from 357 to 329 lockfile entries on macOS
arm64. `src/cli/terminal-qr.ts` draws the module matrix itself, so the terminal
output does not depend on a library renderer.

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

Published installs use the compiled Prisma client and never execute Prisma
client generation. Source checkouts still generate it locally.

The remaining native-helper repair is necessary: node-pty 1.1.0's registry
archive ships Darwin `spawn-helper` files with mode 0644, and its lifecycle
scripts do not repair that permission. Removing the hook breaks macOS terminal
creation. The hook resolves the actual dependency and only repairs the current
platform's helper. It skips symlinks and paths outside that dependency instead
of scanning ancestor directories or modifying helpers for other platforms.

## Remaining graph portability limitation

A pnpm lockfile, overrides, build-script policy and local patches apply to the
checkout; npm does not inherit them when this package is installed as a
dependency. Removing client-only packages reduces the exposed graph but does not
freeze the remaining transitives. Direct version pins alone would not solve it.

Portable graph preservation still needs a packaging design validated against
native binaries, platform-optional agent runtimes and peer dependencies.
Bundling only the Linux CI installation would omit other platforms. A custom
conversion of pnpm snapshots to npm shrinkwrap must not be adopted without clean
npm installation tests covering overrides, aliases, peers, optional dependencies
and local patches. Prefer supported tooling or upstream fixes that remove
overrides before introducing a new lockfile translator.
