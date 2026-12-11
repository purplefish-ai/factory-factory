# npm package security

## Dependency placement

The browser UI ships as built assets in `dist/client`, so its source
dependencies belong in `devDependencies`. Packages that backend, CLI or shared
runtime modules import belong in `dependencies`. Do not move a package solely
because a source scan misses a dynamic import.

## Installation hook

npm 12 blocks dependency install scripts that nothing approves, including in
`npx` and global installs. node-pty has no Linux prebuild, so `dependencies`
pins it to the exact version `allowBuilds` approves, and the in-app updater
passes `--allow-scripts=node-pty@<pin>` on Linux. Change both together. Users
installing directly on Linux with npm 12 must pass `--allow-scripts=node-pty`
themselves, or terminals cannot start.

## Published dependency graph

npm users (`npx factory-factory`, `npm i -g factory-factory`) get none of the
checkout's `pnpm-lock.yaml`, the overrides and patches in `pnpm-workspace.yaml`,
`allowBuilds`, the release-age wait or the trust policy. npm resolves every
transitive range afresh at install time. That is how 0.5.16 shipped an `effect`
advisory the checkout had overridden. `scripts/consumer-audit.ts` audits what
npm users install, in the release gate and weekly.

Fix an advisory npm users get in `package.json`: raise the direct dependency
that brings the package in, or replace or remove it, then cut a patch release. A
pnpm override fixes only the checkout.

### Why not a shrinkwrap

Publishing an `npm-shrinkwrap.json` was built and rejected on 2026-12-05 (branch
`sc-npm-shrinkwrap`). Do not retry it unless npm changes: npm 12 ignores a
shrinkwrap inside a dependency's tarball, which is how `npx` and global installs
consume this package; npm 11 reads it but ignores `os` and `cpu`, installing
every platform's agent binaries (about 8.5 GB instead of 1.5 GB); and the
packed-tarball checks before staging could never exercise it.

### Residual risk

An advisory audit sees only published advisories, so a malicious transitive
release in its first days reaches npm users. The deferred option is
`bundleDependencies`, which needs a design for native modules and agent runtime
binaries first.
