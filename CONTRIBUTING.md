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

### Database

The app stores its database at `~/factory-factory/data.db` by default;
`DATABASE_PATH` and `BASE_DIR` override that location. Use `pnpm db:studio` to
inspect it in Prisma Studio.

Worktrees on different branches often share that database, so one branch can
apply migrations another branch does not have. Production launches refuse such a
database (`FF_ALLOW_UNKNOWN_MIGRATIONS=1` continues with a warning), and
`pnpm dev` warns and starts. Use a separate `DATABASE_PATH` when branch schemas
diverge in ways the other branch's code cannot tolerate.

Users upgrade in place and migrations are one-way, so
`src/backend/upgrade-from-last-release.integration.test.ts` migrates a seeded
database from the last published release. When it fails, fix the code, not the
seed. Maintainers re-pin the seed after each release
([npm release security](docs/npm-release-security.md#after-a-release-is-published)).

## Verification

This is the shared verification policy for contributors and agents. Command
behavior lives in [package scripts](package.json); the
[CI workflow](.github/workflows/ci.yml) defines the enforced CI pipeline.

Before handing changes back, run `pnpm check:fix`, `pnpm typecheck`, the
applicable tests below, then `pnpm check`. `pnpm check:fix` edits files across
the repository, including Markdown; inspect its diff and keep unrelated changes
out of the PR.

| Change             | Additional verification                                                                                                                                                                                                                                         |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Application code   | Add focused, co-located Vitest tests for changed behavior, including a regression for bugs, and run `pnpm test` (it includes the integration tests). Explain corrections to existing assertions.                                                                |
| UI                 | Follow the application-code row, update `*.stories.tsx` following the [Storybook conventions](docs/storybook.md), check changed states in Storybook (`pnpm storybook`), and run `pnpm test:storybook`. Run `pnpm test:e2e:mobile` when mobile behavior changes. |
| User-visible       | Follow the rows above, then drive the change in `pnpm dev:sandbox` ([recipe](docs/recipes/verify-in-app.md)) and begin the PR body's "Driven in the sandbox" section with `Driven:` and what you saw, or `Does not apply:` and why.                             |
| Prisma schema      | Follow the application-code row. Run `pnpm check:prisma-schema` to regenerate the client before checking code that depends on the new schema. Include any migration (`pnpm db:migrate`) and the regenerated `prisma/generated/` output.                         |
| Documentation only | Run the shared checks above and verify documented commands against package scripts. Application tests are not needed.                                                                                                                                           |

No workflow runs the `drafts`, `mobile`, `scroll` or `chat` Playwright configs;
run the one that covers your change with
`pnpm exec playwright test --config=playwright.<name>.config.ts`.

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

Subsystem guides may name additional focused checks for their contracts. Inspect
the final diff, report failed or unavailable checks, and never weaken assertions
or guardrails to pass. Repeat successful checks only after edits or new
evidence.

The [pre-commit hook](.husky/pre-commit) runs a subset of these checks on staged
files. A new worktree runs no hook until `pnpm install` has run in it, and Git
runs the hook with the `PATH` it was started with, so `pnpm` and `node` must be
on it outside an interactive shell too. Branch protection requires `Build`,
`Test`, `Lint, Type Check, Dependencies & Dead Code` and Socket Security; the
Storybook and `Smoke` jobs are not required. Hooks and CI supplement the
verification above; report any local skips rather than assuming CI ran.

## Pull Request Process

1. Fork the repository if needed and create a branch from `main`.
2. Make focused changes and follow [verification](#verification).
3. Document new behavior in its tests, not in a note. Update user-facing
   reference (the README, settings reference, command documentation) when what
   it lists changes, and guides as the [agent guide](AGENTS.md) says. Inspect
   the final diff.
4. Follow the [pre-PR review recipe](docs/recipes/review-before-pr.md) before
   opening the pull request. The independent pass for higher-risk diffs is
   advisory during the pilot. Use the checks and review evidence in the body.
5. Open the pull request ready for review, with a body that follows the
   [pull request template](.github/pull_request_template.md); GitHub fills the
   template only when no body is given, so a body passed with `--body-file` must
   follow it too. Cubic does not run on drafts. Use `--body-file` for multiline
   `gh pr create` and `gh issue create` bodies.

### Commit Messages

Write clear, descriptive commit messages:

- Use present tense ("Add feature" not "Added feature")
- Use imperative mood ("Move cursor to..." not "Moves cursor to...")
- Keep the first line under 72 characters
- Reference issues as `(#123)` when relevant; use a closing keyword such as
  `Fix #123` when the change resolves the issue

### Code Style

Oxlint and Oxfmt enforce style; `pnpm check:fix` applies what they can fix. See
the [lint guardrails](lint-rules/README.md). To hide mechanical formatting
commits from blame, run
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
