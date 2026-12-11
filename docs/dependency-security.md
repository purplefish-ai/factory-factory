# Dependency security

Keep the pnpm 12.24.0 pin until 12.26.0 clears intake: 12.25.x bundles a Tar
version that breaks `node-gyp` header downloads, so a cold Linux install fails
while building `node-pty`
([pnpm#18596](https://github.com/pnpm/pnpm/issues/18596)). Never pass
`--ignore-pnpmfile`: it bypasses the hook that enforces the pinned pnpm version.

## Dependency intake

Routine updates wait three days (`minimumReleaseAge`), and the `no-downgrade`
trust policy rejects a release with weaker publishing evidence than an earlier
one. Keep both on locally and in CI; a lockfile generated under weaker policy is
not an approved bypass.

An urgent security fix may need an exception before the delay expires. Add only
its exact `package@version` to `minimumReleaseAgeExclude` in a reviewed PR, and
record the advisory, dependency path, reason to install now, publisher and
source checks, reviewer and removal date in the PR and in a comment beside the
entry. Remove it once the release is three days old. A trust downgrade needs its
own investigation and exact-version `trustPolicyExclude` entry; an age exception
does not waive the trust check. Never use patterns or turn a policy off to
unblock an update.

The one trust exception, `prisma@7.10.1`, lacks the provenance 7.9.1 had. It
stays until a compatible Prisma 7 release restores publishing evidence; the
re-review date is in `pnpm-workspace.yaml`. Evidence checks bound a decision;
they do not prove the package harmless. Re-review publisher, source, integrity,
dependency path and removal condition before the due date, and never extend an
exception without that review.

Install scripts are denied unless their exact version is `true` in
`allowBuilds`. Review the script and its downloads when updating a listed
package, and update its entry in the same PR. Do not approve a script because an
install asks for it. node-pty is the only approved script; see
[installation hook](npm-package-security.md#installation-hook).

## Running the audit

Run `pnpm audit` and inspect each finding and its dependency path. Do not
suppress an advisory to get a passing audit. Do not add a glob or watch library
back for a build step that `node:fs` and the TypeScript parser already cover.

### Consumer audit exceptions

The npm consumer audit (see
[published dependency graph](npm-package-security.md#published-dependency-graph))
fails on every advisory in what npm installs for users unless
`scripts/consumer-audit-exceptions.json` lists it; `scripts/consumer-audit.ts`
validates the entries. Prefer a fix: an exception changes nothing for users.
Record the advisory, dependency path, reason, reviewer and removal condition in
the PR, as for release-age exceptions, and renew an expiring entry only after
the same review.

## Upgrade compatibility

- If an upgrade fails `src/client/data/query-core-commit-contract.test.ts`,
  adapt the workspace cache reconciler and the
  [client data layer guide](../src/client/data/AGENTS.md), not the assertions.
- The workspace side-panel closing animation needs fractional flex growth, which
  `react-resizable-panels` 4.27.0 lacked: the chat panel kept its open share as
  the sidebar closed, then jumped to full width. 4.27.0 shipped in #3475 without
  a recorded check of that animation; check it in the app when changing the
  package.
- Prisma 8 is not a routine upgrade for this SQLite application; stay on the
  latest stable Prisma 7.
- For a transitive major override, verify the actual consumer (for example Ajv's
  schema references for fast-uri, or the ACP adapter's contracts for Anthropic's
  SDK). Installation and peer resolution alone do not establish runtime
  compatibility.
- `@anthropic-ai/claude-agent-sdk` stays at the version the Claude ACP adapter
  pins: another version installs a second SDK and native Claude CLI (over 300
  MB) that direct `query()` calls would run instead of the session's.
  `src/backend/testing/upstream-recordings-versions.test.ts` fails on a
  mismatch.
