# Dependency security

Use the pnpm version pinned in `package.json#packageManager`. CI installs that
version through `pnpm/action-setup`. Local commands reject a different pnpm
version through `.pnpmfile.mjs`, including lock-only installs and commands that
skip lifecycle scripts. Custom user-agent values are rejected. Install the
pinned version before updating the lockfile.

pnpm 12.25.x bundles a Tar version incompatible with its `node-gyp` header
download path, so a cold Linux install fails while building `node-pty`. The
[upstream fix](https://github.com/pnpm/pnpm/issues/18596) shipped in 12.26.0.
Keep the compatible 12.24.0 pin until that release clears intake.

## Dependency intake

The November 13, 2026 security update pins `hono` to 4.13.16 and
`@hono/node-server` to 2.1.6 across the Claude Agent SDK and Claude ACP paths
through the Model Context Protocol SDK. These patches address Dependabot alerts
[#241–247](https://github.com/purplefish-ai/factory-factory/security/dependabot):
five Hono middleware, validation and HTML injection advisories, plus the Node
adapter's WebSocket connection-reset crash and backslash path handling. Both
releases exceed the three-day intake delay and have registry provenance from
their official `honojs` repositories; no policy exceptions are needed.

Routine updates wait three days (`minimumReleaseAge: 4320` minutes), including
transitive packages. Resolution fails when no eligible version satisfies the
requested range or the registry cannot provide publication dates. The
`no-downgrade` trust policy rejects a release whose publishing evidence is
weaker than an earlier release's evidence; it does not require every legacy
package to have provenance. Keep these policies enabled in local maintenance and
CI. Frozen installs also verify the lockfile against supply-chain policy;
committing a lockfile generated under weaker policy is not an approved bypass.
See the
[pnpm resolution settings](https://pnpm.io/settings/dependency-resolution).

An urgent security fix may need an exception before the delay expires. Add only
its exact `package@version` to `minimumReleaseAgeExclude` in a reviewed PR.
Record the advisory, dependency path, reason to install immediately,
publisher/source checks, reviewer, and removal date in the PR and a comment
beside the exception. Remove it once the release is three days old. A trust
downgrade needs its own investigation and exact-version `trustPolicyExclude`
entry with the same evidence; an age exception does not waive the trust check.
Do not use organization-wide patterns or turn off either policy to unblock an
update. No release-age exceptions are currently configured.

One exact-version trust exception remains, owned by the dependency maintainers
and due for re-review by January 5, 2027, or as soon as a stable Prisma 7
release newer than 7.10.1 is three days old:

- `prisma@7.10.1` was published October 15, 2026 by `prismabot`, without the
  OIDC/provenance evidence present on 7.9.1 (`GitHub Actions` publisher, SLSA
  provenance from `prisma/prisma`'s `release.yml` on `7.9.x`). The registry
  identifies the official `prisma/orm` CLI package (`prisma/prisma` redirects
  there), its SHA-512 integrity matches the lockfile, and the upstream
  [7.10.1 release](https://github.com/prisma/orm/releases/tag/7.10.1) documents
  the transaction fix and security dependency updates. Retain the aligned Prisma
  7 runtime rather than downgrading to recover provenance. Remove the exception
  when a compatible Prisma release restores its publishing evidence, after
  database and packaging verification.

  The December 5, 2026 re-review found no such release: 7.10.1 is still the
  newest stable Prisma 7, 7.10.0 was also published by `prismabot` without
  provenance, and the newest `7.11.0-dev` snapshot has none either. The
  provenance of the `latest` 8.0 release candidate does not qualify; the Prisma
  8 major is not a routine upgrade (see
  [upgrade compatibility](#upgrade-compatibility)). The Prisma CLI became a
  development dependency the same day, so the exception now covers repository
  installs only: generation, development migrations, `pnpm check:migrations` and
  `pnpm db:studio`. npm users install `@prisma/client`, whose optional `prisma`
  peer npm does not install.

The same re-review removed the `semver@6.3.1` exception. Babel 7's `@babel/core`
and `@babel/helper-compilation-targets` (through Storybook's React doc
generator) still request `^6.3.1`. The lockfile now resolves
[`semver@6.3.2`](https://github.com/npm/node-semver/releases/tag/v6.3.2),
published November 2, 2026 by `GitHub Actions` with SLSA provenance from
`npm/node-semver`'s `release-integration.yml` on `release/v6`. Its git head
matches the upstream `v6.3.2` tag; the provenance commit is the next commit on
that branch, which changes only the publishing workflow. The release backports
Semver 7's range-parsing performance fix, and its registry integrity matches the
lockfile.

These checks explain bounded compatibility decisions, not proof that missing
provenance is harmless or that the packages are reproducible from source. No
malicious behavior was established by this trust-evidence comparison. Exceptions
do not cover future versions. Re-review the registry publisher, release source,
integrity, dependency path and removal condition before the due date; do not
extend them without review or add an age-based trust bypass.

Dependency install scripts stay denied unless their exact package version is
listed in `allowBuilds` as `true`. pnpm fails an install when a dependency's
script is neither approved nor denied, so a reviewed script that is not needed
is listed as `false`, and a new version of either kind needs a fresh review.
Review the script and its downloads whenever updating a listed package, then
update that version's entry in the same PR. Only node-pty is approved. Its
`package.json` dependency is pinned to the same exact version, so npm users
install the reviewed script; move the pin with the `allowBuilds` entry. The pin
does not approve the script: npm 12 users on Linux still pass
`--allow-scripts=node-pty` themselves, and the in-app updater passes
`--allow-scripts=node-pty@<pin>`. Scripts reviewed and denied on 2026-12-05:

- `esbuild`: `install.js` checks that the platform package (an optional
  dependency pnpm installs) is present, hard-links its binary over the
  JavaScript launcher in `bin/esbuild` and runs `--version`. It downloads only
  when the platform package is missing. Without the script, the JavaScript API
  resolves the platform binary itself and the `esbuild` command runs through the
  launcher.
- `prisma`: the preinstall only checks the Node version. It warns for a newer
  unsupported version and fails for an older one.
- `@prisma/engines`: the postinstall downloads the schema engine early. The
  Prisma CLI downloads the same engine, with the same checks, before `generate`,
  `migrate`, `db`, `validate`, `format` and `version`, so the source checkout's
  own postinstall (or the first `pnpm db:generate` after an install without
  scripts) fetches it. The application never runs the engine.

Unused approvals for Protobuf.js and Sharp were removed earlier. The independent
coverage and release-tags toolchains use the same intake policy and approve no
build scripts. Avoid approving new build scripts solely because installation
requests it. The allowlist is a repository installation control; it does not
govern customers' npm installs. Those are governed by npm: npm 12 skips every
unapproved dependency install script, including `factory-factory`'s own under
`npx` and `npm install -g`. The published package therefore ships no install
scripts, and macOS terminals work without node-pty's; see
[installation hook](npm-package-security.md#installation-hook).

`scripts/dependency-intake.test.ts` uses the pinned pnpm CLI and a local fixture
registry to exercise release-age rejection, exact-version exceptions, missing
publication dates, and trust-downgrade rejection for a frozen lockfile.

## Socket review and baseline

The root `socket.yml` keeps the GitHub app's reports, PR alerts, and check runs
enabled without suppressing findings or excluding dependency manifests. It does
not install the app or create a required GitHub status check. In Socket, enable
the repository and configure the policy to block confirmed malware and
explicitly disallowed behavior. Review newly introduced install scripts,
network/process access, telemetry, native binaries, and publishing-identity
changes against the dependency's purpose. Keep dependency bots covered by the
same review. See
[Socket configuration](https://docs.socket.dev/docs/socket-yml).

The user supplied the complete HTML export of the
[0.5.5 alerts report](https://socket.dev/npm/package/factory-factory/alerts/0.5.5),
exported November 5, 2026: 22 package alert instances and 437 dependency alert
instances across 405 package/alert entries. Earlier attempts to read the public
report encountered a Cloudflare challenge; the supplied export now provides the
baseline evidence. It describes the published 0.5.5 artifact, not current main
or a fresh consumer installation. The targeted review below does not establish
that all 437 dependency instances have been individually investigated.

[PR #3059](https://github.com/purplefish-ai/factory-factory/pull/3059) produced
`Socket Security: Project Report` and `Socket Security: Pull Request Alerts`
checks from the Socket app. The report was generated; PR alerts were skipped
because that PR changed no dependencies. This confirms installation, not a clean
baseline or configured severity policy. On November 5, 2026, main branch
protection was updated and verified to require
`Socket Security: Pull Request Alerts`, bound to the Socket app (ID 156372),
alongside the existing Build, Test, and Lint/Type Check/Dependencies/Dead Code
checks. The project report check only confirms report generation and is not a
required verdict. This merge gate enforces the app's PR alert result; Socket's
dashboard severity/blocking policy has not been independently verified. Review
that policy separately before claiming specific alert types block merging.

For each reviewed finding, record its package/version, alert type and severity,
direct or transitive path, and whether it ships in npm artifacts. Assign an
owner and classify it as remediation, investigated expected behavior, or
unresolved. For an exception, preserve the reviewed evidence, bounded scope,
expiry, and recheck condition. Do not interpret a capability flag alone as
confirmed malware, or suppress it for every dependency. The dependency
maintainers own the unresolved items below; the baseline remains incomplete
until the remaining concrete findings have dispositions.

### Targeted review of the 0.5.5 export

The November 6, 2026 source review established these bounded dispositions:

- **Port command construction is remediated in source.**
  [PR #3069](https://github.com/purplefish-ai/factory-factory/pull/3069)
  validates the exported `isPortAvailable` boundary before any process or socket
  calls and invokes `lsof` through `execFile` with separate arguments.
  Regression tests reject injection strings, nonnumeric/nonfinite values and
  invalid TCP ports on Unix and Windows. No current application call site was
  found for this backend helper: it is exposed through the application context,
  while the CLI uses a separate port helper. This review did not demonstrate a
  remotely reachable exploit. The historical 0.5.5 artifact still contains the
  reported code.
- **Published development files are excluded from the production build.**
  [PR #3071](https://github.com/purplefish-ai/factory-factory/pull/3071)
  excludes backend tests, test helpers and fixtures from compilation. Build and
  prepack checks reject development output, including stale files and runtime
  imports that pull an excluded module back in; release verification
  independently inspects the tarball. The packed consumer smoke passed CLI help,
  fresh SQLite migrations and native SQLite/PTY checks. Source tests remain in
  the normal typecheck and test suite. A new release and re-scan are still
  needed to replace the published 0.5.5 artifact.
- **The install hook has already been narrowed.** It retains source-checkout
  Prisma generation and repairs the executable bit of node-pty's current macOS
  helper within its resolved package directory, with symlink escape checks.
  Published installations use the generated client in `dist`. See
  [npm package security](npm-package-security.md). Its remaining install-script,
  filesystem and process alerts describe capabilities still present; they have
  not been eliminated by this change.
- **The Prisma CLI is no longer installed for npm users.** Startup, updates and
  `ff db:migrate` use the application's direct SQLite migration runner in
  `src/backend/migrate.ts`. Its only runtime use was `ff db:studio`, which was
  removed on December 5, 2026; Prisma Studio remains a checkout-only
  `pnpm db:studio` command and `prisma` is a development dependency. A clean
  macOS arm64 `npm install` of the packed tarball, each in a fresh directory and
  npm cache, went from 357 to 236 lockfile packages (319 to 198 installed, 318
  to 197 reachable from `factory-factory`) and from four install scripts to two
  (`factory-factory` and `node-pty`; `prisma` and `@prisma/engines` are gone).
  `npm audit --omit=dev` went from four high entries (`effect`,
  `@prisma/config`, `prisma` and `factory-factory`), all from
  GHSA-7589-6fvf-x4pw in `effect@3.20.0` through `prisma` → `@prisma/config`, to
  none: the repository's Effect override never applied to npm users. The
  published 0.5.16 tarball measured the same as the "before" artifact. Removing
  the CLI also removes `@prisma/dev`, `@prisma/studio-core` and the MySQL and
  PostgreSQL clients from the consumer graph. This does not clear the remaining
  packages' behavior or license alerts.
- **Reviewed Markdown paths already have controls.** Chat used ReactMarkdown's
  URL policy and literal HTML handling; its Streamdown adapter disabled the
  default raw-HTML plugins. PR comments run `rehypeRaw` followed by
  `rehypeSanitize`. Mermaid initializes with `securityLevel: strict`, and an
  existing integration test with the real engine verifies that diagram
  frontmatter cannot relax that setting. On December 5, 2026, after that review,
  react-markdown was removed and all application Markdown now renders through
  Streamdown. Streamdown's exported `defaultUrlTransform` passes every URL
  through, so the renderer keeps the same safe-protocol rule in
  `src/client/features/markdown/markdown-url-policy.ts`, which blanks
  `javascript:`, `vbscript:` and `data:` links. The Markdown feature's tests
  check the URL policy, literal and sanitized HTML, and Mermaid's strict level
  through the Streamdown path. These checks do not establish that every
  dependency-level eval or DOM alert is unreachable. Browser CSP coverage and
  remaining dynamic-code paths need separate review before claiming defense in
  depth against script injection.
- **Capability and metadata alerts remain contextual.** Network, filesystem and
  process access are necessary for provider runtimes, Git operations and local
  terminals. Minified browser assets are expected build output. New publisher,
  ownership, deprecated-package and license alerts still need package-specific
  evidence. Moving frontend dependencies out of the npm runtime graph does not
  remove that code from browser bundles or resolve its license alerts. For
  example, the installed `dompurify@3.4.17` manifest declares
  `(MPL-2.0 OR Apache-2.0)` and ships both license files; `vscode-jsonrpc@9.0.3`
  declares MIT and ships an MIT `License.txt`, while its generic
  `thirdpartynotices.txt` mentions LGPL rights without naming a component. The
  Claude Agent SDK 0.3.316's `SEE LICENSE IN README.md` metadata also remains.
  Compare the complete distributed notices and terms before adopting a
  compliance disposition; these observations do not establish one.

Both full and production registry audits on November 6, 2026 returned zero known
advisories. The production audit covered 328 resolved production and optional
package instances. GitHub's dependency SBOM also included application packages
such as React 19.3.1, Express 5.3.0 and Prisma 7.10.1, rather than only pnpm. An
advisory audit answers a different question from Socket's behavior, maintenance
and publishing alerts. It does not validate the published npm graph: consumer
installs do not inherit this repository's pnpm overrides or patches. The release
gate and weekly check in
[published dependency graph](npm-package-security.md#published-dependency-graph)
audit that graph instead. Re-scan the next approved release; the historical
0.5.5 report will retain its original findings.

## Approved supply-chain delivery plan

The November 5, 2026 hardening work is split into independently reviewed PRs:

1. Establish the Socket alert baseline and dependency intake controls above.
   Acceptance requires reviewed dispositions for high-severity findings and
   demonstrated PR checks. The supplied report is available; dashboard blocking
   policy and the remaining finding dispositions are still unverified.
2. Make the published npm graph match the reviewed runtime graph. Status on
   December 5, 2026: the graph is not locked, and npm users resolve it afresh. A
   publishable shrinkwrap was built and rejected, and bundling is deferred (see
   [published dependency graph](npm-package-security.md#published-dependency-graph)).
   Problems are detected instead: the release workflow installs the packed
   tarball with npm and blocks staging on any advisory, a weekly workflow audits
   the published version and keeps one issue open while it has advisories, and
   both report drift from the lockfile without failing. Making the Prisma CLI a
   development dependency removed the Effect advisory from the consumer graph,
   and replacing `qrcode` with `qr` removed 28 packages. Native and provider
   runtimes are verified by the packed-consumer matrix. Still open: a malicious
   transitive release within its first days, which no advisory audit catches.
   The published postinstall hook was removed on December 5, 2026, after
   terminals began repairing node-pty's macOS helper at runtime; Linux still
   needs node-pty's install script.
3. Verify npm artifact identity from tests through staging and publication.
   Compare registry integrity with the tested tarball and verify provenance's
   source/workflow. Verify trusted-publisher stage-only permissions, maintainer
   access, and the npm-publish environment's branch restrictions externally.

Each PR requires the repository checks, valid review-comment resolution, and
green CI before merge. Publish no new package as part of this maintenance work.
Re-scan the next approved release to compare its actual alerts and shipped
dependency graph with the baseline.

## Dependabot coverage

The pnpm 12 package-manager environment can prepend a separate YAML document to
`pnpm-lock.yaml`. GitHub currently reads that document instead of the project
lockfile, hiding the application dependencies from its dependency graph. See
[the upstream parser issue](https://github.com/dependabot/dependabot-core/issues/15904).

`pmOnFail: ignore` prevents that environment document. The pnpm hook
independently enforces the manifest's exact version, so disabling pnpm's
automatic downloader does not permit a different package manager during ordinary
commands. This catches accidental version mismatches; intentional configuration
overrides can bypass repository tooling. In particular, `--ignore-pnpmfile`
bypasses the hook and should not be used for repository maintenance.

After lockfile changes, confirm it contains one project document. After merging,
check GitHub's dependency graph or SBOM for application packages such as React,
Prisma and Express; a graph showing only pnpm and its platform binaries is
incomplete. The pnpm integration tests exercise version rejection and normal
single-document lockfile generation.

Dependabot checks npm dependencies and GitHub Actions weekly, with five npm and
three Actions PRs allowed at a time. Prisma's three coordinated packages and the
Storybook packages are grouped. The provider adapters and the runtimes the
application also depends on are ignored, because a runtime change needs a new
recorded session (see Upgrade compatibility). CodeQL action steps are also
grouped because `init` and `analyze` require matching versions. Security-update
PRs must also be enabled in repository settings; the configuration file alone
does not enable them. Dependency PRs require normal CI and review. There is no
automatic merge rule.

## Running the audit

```sh
pnpm audit
pnpm audit --prod
```

These commands send dependency names and versions to the npm advisory service.
Inspect each finding and its dependency path. Do not treat an arbitrary nonzero
exit as expected or suppress an advisory solely to obtain a passing audit.

The complete registry audit on October 30, 2026 reported no known advisories.
Re-run the full audit before removing a mitigation.

The repository used to patch Braces locally for
[GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm). Its
only consumer was `tsc-alias`, through Chokidar 3 and Micromatch, which the
backend build no longer uses: `scripts/rewrite-dist-imports.mjs` rewrites path
aliases and adds `.js` extensions after `tsc`. The patch and the Braces,
Micromatch and Picomatch 2 overrides were removed with it. Do not add a glob or
watch library back for a build step that `node:fs` and the TypeScript parser
already cover.

### Consumer audit exceptions

The npm consumer audit (the release gate and weekly check in
[published dependency graph](npm-package-security.md#published-dependency-graph))
fails on every advisory in what npm installs for users, unless
`scripts/consumer-audit-exceptions.json` lists it. The file is a JSON array,
empty until an advisory needs a reviewed exception. Each entry has exactly these
fields:

- `advisory`: the GHSA identifier, such as `GHSA-7589-6fvf-x4pw`.
- `package`: the vulnerable package's name.
- `versions`: the installed versions covered, as exact versions with `<`, `<=`,
  `>`, `>=` or `=`, joined by spaces (all must hold) or `||` (either set). No
  `^`, `~` or `x` ranges. As in npm's semver, a prerelease version matches only
  a set that names a prerelease of the same release.
- `reason`: why users are not affected or why no fix can ship yet, in more than
  20 characters.
- `expires`: a `YYYY-MM-DD` date (UTC) at most 90 days ahead. The entry covers
  advisories through that day.

`scripts/consumer-audit.ts` rejects invalid, duplicate and expired entries, and
the release gate also fails an entry that matched nothing, so a stale exception
is removed rather than kept. The weekly check only reports unused entries,
because a later release may have removed the package. Prefer a fix: an exception
changes nothing for users. As for release-age exceptions, record the advisory,
dependency path, reason, reviewer and removal condition in the PR, and renew an
expiring entry only after the same review.

## Upgrade compatibility

React Query 5.108.4 preserves the observer timestamp when a selector keeps
throwing the same error, replacing the local patch used with 5.106.0. The
closed-session transcript recovery tests advance the clock between observer
reads to verify stable snapshots while retaining validated history and
recovering on success.

The workspace cache reconciler depends on React Query internals that
`src/client/data/query-core-commit-contract.test.ts` pins. These are when a
function `structuralSharing` runs, a revert when it throws `CancelledError`, and
option ownership by the latest fetch or observer. If an upgrade fails that test,
adapt the reconciler and the
[client data layer guide](../src/client/data/AGENTS.md) rather than the
assertions.

Keep `react-resizable-panels` pinned to 4.24.3 until the workspace side-panel
closing animation supports fractional flex growth. With 4.27.0, the chat panel
keeps only its open share of the horizontal space as the sidebar closes, then
jumps to full width when the sidebar unmounts.

The October 30, 2026 dependency refresh updates direct dependencies to their
latest stable registry tags, including Linear SDK 100, ACP SDK 2.1, Claude ACP
0.99.1, Codex ACP 2.5, and Electron 45.1. The Linear major removes Salesforce
settings fields that this application's team and issue integration does not use.
The refresh also updates the pinned `qs` override to 6.17.1. Existing
compatibility pins remain in place.

Keep Prisma, its client, and the SQLite adapter aligned on the latest stable
Prisma 7 release. The Prisma CLI's `latest` registry tag currently points to an
8.0 release candidate; it is not a routine upgrade for this SQLite application.
The TypeScript 6 compatibility API alias is intentional; compilation uses the
TypeScript 7 native compiler.

Prisma 7's SQLite adapter still requests better-sqlite3 12. Its targeted
override uses the same better-sqlite3 13 driver as the application: two SQLite
builds in one process release each other's POSIX locks on the database file, and
version 12 needs an install-time native build that `allowBuilds` does not
permit, while version 13 ships N-API prebuilds. Validate the real Prisma
database tests and the packed-consumer checks together before changing this
override.

Undici security overrides follow each consumer's resolved major: the checkout's
lockfile resolves the Slack socket client to 7 and jsdom requests 8. Keep these
selectors separate when updating patched releases; a global override silently
forces tools onto a different major than they request. Verify Slack connections
and browser-environment tests after changes.

The application does not import undici. The direct dependency added for Electron
packaging in #3331 was removed on December 5, 2026. `@slack/socket-mode`
declares undici as a required peer (`^7.0.0 || ^8.0.0`) and supports both
majors. The checkout keeps Slack on the 7 release it already locked, and the
`undici@^7` selector keeps that release patched. Moving Slack to 8 in the
checkout is a separate, tested change. An npm install of the package resolves
the newest release in the peer range, currently 8.

Some maintained parent packages still require older dependency APIs. Storybook's
React doc generator uses Babel 7 and its companion packages. Keep their latest
supported releases rather than forcing unrelated majors. Revisit the parent
dependency or a replacement when its maintenance or security posture warrants
the migration; a newer transitive major alone does not establish that replacing
Storybook is worth the compatibility cost.

For transitive major overrides, verify the actual consumer: Ajv's relative
schema references for fast-uri, application and MCP routes for path-to-regexp,
and the released ACP adapter contracts for Anthropic's SDK. Package installation
and peer dependency resolution are necessary checks but do not establish runtime
compatibility.

The application's `@anthropic-ai/claude-agent-sdk` stays at the exact version
`@agentclientprotocol/claude-agent-acp` pins. A different version installs a
second SDK and its native Claude CLI (over 300 MB on macOS arm64), and direct
`query()` calls (plan usage, disposable inference) then run a different CLI from
ACP sessions and from the published `factoryFactoryRuntimeVersions`.
`src/backend/testing/upstream-recordings-versions.test.ts` fails on a mismatch,
and Dependabot ignores both packages, so they change together in the pull
request that records the new runtime.

Since 0.103.0 the adapter's `exports` map publishes only its root (`serveAcp`
and the auth status names) and `package.json`, so nothing here imports its
`dist/` files. The application runs the adapter's `claude-agent-acp` bin, found
through the exported `package.json`, for sessions and for the `--cli`
passthrough (`src/backend/lib/claude-cli-command.ts`), and checks its native
subagent contract through that bin on the fake Claude CLI
(`fake-claude-scenarios.integration.test.ts`). The application negotiates ACP
v1, which 0.103.0 left unchanged when it gave ACP v2 clients a separate agent.

Claude ACP 0.114.0, with Claude Agent SDK 0.3.333 (Claude Code 2.1.333), was
recorded on December 5, 2026. That SDK sends a session's MCP servers and
settings in its stdin initialize request and ends the session when the CLI does
not confirm them, so a `CLAUDE_CODE_EXECUTABLE` older than Claude Code 2.1.328
fails at session start, and the fake Claude CLI confirms the fields it receives.
