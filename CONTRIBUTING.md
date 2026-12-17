# Contributing to Factory Factory

Thank you for your interest in contributing to Factory Factory! This document
provides guidelines and information for contributors.

## Getting Started

### Prerequisites

- Node.js pinned in `.node-version`
- pnpm pinned in `package.json`
- GitHub CLI (`gh`) - authenticated
- Claude authentication via `pnpm exec tsx src/cli/index.ts claude auth login`
  (the runtime is included; a global Claude installation is not required)

The published CLI's supported Node.js range is in `.node-minimum` and
`engines.node`. Raise a floor only for required APIs, dependency compatibility,
security fixes, or end of support.

### Development Setup

```bash
# Clone the repository
git clone https://github.com/purplefish-ai/factory-factory.git
cd factory-factory

# Install dependencies
pnpm install

# Start development server
pnpm dev
```

## Development Workflow

### Running the App

```bash
# Web app (development)
pnpm dev

# The app in an isolated sandbox; see `node scripts/dev-sandbox.mjs --help`
pnpm dev:sandbox

# Production build
pnpm build
pnpm start
```

On macOS and Linux, `pnpm dev:sandbox` starts a disposable preview with an
isolated home directory and fake providers. It cannot use your Claude sign-in
and deletes its data on exit. The workspace Run script adds `--workspace` to
publish `.context/sandbox-port`, allow its explicit `DISABLE_CORS_CHECKS=true`
and keep running until stopped. Killing the workspace launcher also stops its
detached server. Use `pnpm dev:sandbox --clean` to remove leftover sandboxes.

### Database

The app stores its database at `~/factory-factory/data.db` by default;
`DATABASE_PATH` and `BASE_DIR` override that location. Use `pnpm db:studio` to
inspect it in Prisma Studio.

Only one server at a time can own either the database or the worktree root. This
includes `pnpm dev` and standalone backends. Use `pnpm dev:sandbox` to run
alongside another checkout, or choose an isolated `BASE_DIR` and unset
`DATABASE_PATH` and `WORKTREE_BASE_DIR`. The small SQLite files ending in
`.ff-owner` record the launcher and backend. Leave these files in place even
after a crash. A new launch checks both processes before taking over.

On Linux and macOS, each ACP adapter leads its own process group. After a
backend crash, the adapter normally exits when its input pipe closes. Startup
waits up to five seconds for the recorded process groups to disappear. It never
sends a termination signal using a saved PID or group ID. A live group,
incomplete registration or legacy provider PID blocks replacement in that
session. Inspect the adapter and its descendants before recovery.

On Windows, new sessions can launch and stop normally. The backend releases the
session when it observes its adapter exit. Windows adapters have no POSIX
process group, so checking the adapter PID alone cannot rule out surviving
descendants. After a backend crash, restart Windows and launch Factory Factory
again. Startup can clear the lease if the same Windows installation reports a
boot time later than the recorded adapter creation time. Missing or unverified
evidence leaves the session blocked. Leave the ownership files intact.

For data directory takeover, a live Windows PID blocks replacement unless its
creation time proves Windows reused the PID. An unreadable or legacy PID-only
record stays protected while that PID is live.

Logical backups omit the runtime ownership fields.

When switching branches, one branch may have applied migrations another branch
does not have. Production launches refuse such a database
(`FF_ALLOW_UNKNOWN_MIGRATIONS=1` continues with a warning), and `pnpm dev` warns
and starts. Use a separate `BASE_DIR` when branch schemas diverge in ways the
other branch's code cannot tolerate.

Users upgrade in place and migrations are one-way, so
`src/backend/upgrade-from-last-release.integration.test.ts` migrates a seeded
database from the last published release. When it fails, fix the code, not the
seed. Maintainers re-pin the seed after each release
([npm release security](docs/npm-release-security.md#after-a-release-is-published)).

### Upgrading a server with in-memory prompt queues

The running server owns its in-memory queue. Installing a release with durable
prompts cannot recover instructions that disappeared when the old server exited.

**Direct upgrade from 0.5.18 or earlier.** Drain the old server manually before
updating, including when upgrading directly to 0.6.0.

1. Pause new submissions from users and automation. Keep them paused until the
   new server is ready.
2. Check every session with pending work, including new workspaces still in
   setup. Let queued and initial instructions finish or deliberately cancel
   them. Wait for active sends and steering requests to settle. If you cannot
   account for an instruction, leave the old server running and resolve it
   first.
3. Stop the drained server, take a database backup, install the new version and
   restart. Check the installed version and reconnect before resuming work.

**Upgrading a server that already has the drain guard.** The updater waits for
active work, closes admission and checks the queues again. If any prompt
remains, the supervisor cancels the update and reopens admission. Let those
prompts finish or deliberately cancel them, then retry the update.

Verify the guarded path on a disposable installation. Queue input behind a held
turn, then request the update. Check that the old server still shows the input
and accepts follow-ups. Let the turn and queue finish, retry if necessary and
verify the target version after reconnecting.

Automatic rollback on this release stops if the live database or update snapshot
contains the durable prompt schema. Preserve both copies and recover with a
release that supports that schema. A stale snapshot can predate successful
sends. Neither `--dev` nor `FF_ALLOW_UNKNOWN_MIGRATIONS` establishes
compatibility.

Automatic rollback also refuses symbolic links at the live database or snapshot
path. If the live database is missing, any surviving SQLite sidecar (`-wal`,
`-shm` or `-journal`) blocks restoration. The write-ahead log can hold committed
changes. Preserve the snapshot, the original database location and all sidecars
together for manual recovery.

### Checking an update with disposable data

Use a disposable installation and a fresh `BASE_DIR`. Start the previous
release, request the candidate update and wait for the new server on the same
port. Check the installed version and `/health`. A second `ff db:migrate`
against this directory must be refused while the new backend is up. Repeat with
a candidate containing a deliberately failing migration in the disposable
installation. Check that the original version and database are restored and the
server answers on its old port. Repeat both cases starting from a build of this
branch to check the supervised handoff during replacement.

## Verification

This is the shared verification policy for contributors and agents. Command
behavior lives in [package scripts](package.json); the
[CI workflow](.github/workflows/ci.yml) defines the enforced CI pipeline.

Before handing changes back, run `pnpm check:fix`, the applicable tests below,
then `pnpm check`. `pnpm check:fix` edits files across the repository, including
Markdown; inspect its diff and keep unrelated changes out of the PR.

`pnpm check` runs the package scripts its `check` script lists, the type check
included, in parallel, then prints each failure's output and every check's time.
The pre-push hook and CI's checks job run the same command, so add a new check
to that list, not to a hook or the workflow. A check that writes files another
check reads cannot join the list; run it before `pnpm check` instead.

| Change             | Additional verification                                                                                                                                                                                                                                         |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Application code   | Add focused, co-located Vitest tests for changed behavior, including a regression for bugs, and run `pnpm test` (it includes the integration tests). Explain corrections to existing assertions.                                                                |
| UI                 | Follow the application-code row, update `*.stories.tsx` following the [Storybook conventions](docs/storybook.md), check changed states in Storybook (`pnpm storybook`), and run `pnpm test:storybook`. Run `pnpm test:e2e:mobile` when mobile behavior changes. |
| User-visible       | Follow the rows above, then drive the change in `pnpm dev:sandbox` and begin the PR body's "Driven in the sandbox" section with `Driven:` and what you saw, or `Does not apply:` and why.                                                                       |
| Prisma schema      | Follow the application-code row. Run `pnpm check:prisma-schema` to regenerate the client before checking code that depends on the new schema. Include any migration (`pnpm db:migrate`) and the regenerated `prisma/generated/` output.                         |
| Documentation only | Run the shared checks above and verify documented commands against package scripts. Application tests are not needed.                                                                                                                                           |

CI runs each Playwright config except `mobile` when a file it loads changes; the
UI row's `pnpm test:e2e:mobile` is the mobile suite's only run.

`pnpm test:e2e:sandbox` runs the specs in `e2e/sandbox/` against one sandbox;
`--project=<name>` runs one shard. Run one at a time in a checkout: concurrent
runs share `test-results/`, including the launcher log the setup reads. A spec
that kills or stops the backend, or arms a crash point, calls
`ensureBackendRunning()` in `afterEach`.

Work that outlives a test file and logs can fail CI with
`EnvironmentTeardownError: Closing rpc while "onUserConsoleLog" was pending`;
stop or drain its owner in teardown rather than muting the log. Import the
session, workspace or agent runtime graph after `createIntegrationDatabase()` in
a `beforeAll` with an explicit timeout, not inside a test's 5-second budget.
Upstream ACP adapters own their provider protocol schemas; test ACP client
contracts when upgrading either adapter.

Inspect the final diff, report failed or unavailable checks, and never weaken
assertions or guardrails to pass. Repeat successful checks only after edits or
new evidence.

The [pre-commit hook](.husky/pre-commit) runs lint-staged, which lints and
formats the staged files and stages its fixes. The
[pre-push hook](.husky/pre-push) runs `pnpm check` unless the push only deletes
refs; it checks the working tree, not the pushed commits, and warns when they
differ. `git push --no-verify` skips it. A worktree runs no hook until
`pnpm install` has run in it, and a worktree installed before the pre-push hook
existed needs `pnpm install` again to get it. Git runs hooks with the `PATH` it
was started with, so `pnpm` and `node` must be on it outside an interactive
shell too. Hooks and CI supplement the verification above; report any local
skips rather than assuming CI ran.

### CI structure

Branch protection requires two checks: `CI` and
`Socket Security: Pull Request Alerts`. `CI` joins the blocking jobs listed in
the [CI workflow](.github/workflows/ci.yml): lint and type check, build, the
minimum Node runtime, the Storybook build and tests, and the test shards with
coverage. It passes when each either passed or was skipped because the pull
request's changes cannot affect it. The `Smoke shard` and `Browser suite` jobs
run on pull requests but never block a merge. Changing which jobs block is a
reviewed edit to that workflow.

The merge queue runs only the blocking jobs. Pushes to `main` run no CI, since
the queue already tested the commit that lands. A nightly run on `main` runs
every job, refreshes the caches pull requests restore, and opens an issue
labelled `nightly-ci-failure` when it fails. A merge that changes dependencies
also refreshes the dependency caches
([warm-caches.yml](.github/workflows/warm-caches.yml)). CodeQL runs on pull
requests, on pushes to `main` and weekly, and is not required.

## Pull Request Process

1. Fork the repository if needed and create a branch from `main`.
2. Make focused changes and follow [verification](#verification).
3. Document new behavior in its tests, not in a note. Update user-facing
   reference (the README, settings reference, command documentation) when what
   it lists changes, and record a decision in `docs/decisions/` when a later
   reader could not infer the reason. Inspect the final diff.
4. Open the pull request ready for review, with a body that follows the
   [pull request template](.github/pull_request_template.md). Cubic does not run
   on drafts. Use `--body-file` for multiline `gh pr create` and
   `gh issue create` bodies.

### Commit Messages

Write clear, descriptive commit messages:

- Use present tense ("Add feature" not "Added feature")
- Use imperative mood ("Move cursor to..." not "Moves cursor to...")
- Reference issues as `(#123)` when relevant; use a closing keyword such as
  `Fix #123` when the change resolves the issue

### Code Style

Oxlint and Oxfmt enforce style; `pnpm check:fix` applies what they can fix. To
hide mechanical formatting commits from blame, run
`git config blame.ignoreRevsFile .git-blame-ignore-revs`.

## Reporting Issues

- Check if the issue already exists
- Use the issue template if available
- Include steps to reproduce the issue
- Include your environment details (OS, Node version, etc.)

## Feature Requests

We welcome feature requests! Please:

- Check existing issues first
- Describe the use case clearly
- Explain why this feature would be useful

## Questions?

Feel free to open a discussion or issue if you have questions about
contributing.

## License

By contributing to Factory Factory, you agree that your contributions will be
licensed under the MIT License.

### Restoring human prompts

Use `ff backup` or the application export for a restorable copy. The receiving
backend pauses imported prompts for explicit review. An older snapshot may
predate actions the provider has already performed. Check their effects before
authorizing any further delivery. Copying a live SQLite file by hand is
unsupported because it bypasses the restore marker and may omit WAL contents.
