# Review before opening a pull request

## Use when

You are preparing a Factory Factory pull request and have run the checks in
[Verification](../../CONTRIBUTING.md#verification).

## Steps

1. Run `git fetch origin main` and confirm
   `git rev-parse origin/main FETCH_HEAD` prints the same commit twice.
   Substitute the PR's actual remote and branch in both commands if the target
   differs. Commit every change intended for the PR. Confirm
   `git status --short` is empty, then inspect `git diff origin/main...HEAD`
   against that verified target and read the applicable `AGENTS.md` files.
2. The advisory pilot recommends an independent reviewer for changes to
   lifecycle, persistence, permissions, providers, or capsule boundaries. Ask
   them to read the same diff and relevant callers. Use
   `cubic review --base origin/main` when Cubic is available, substituting the
   same target ref if needed. If the CLI or network is unavailable, use an
   independent subagent or peer. If one is unavailable, perform the focused pass
   yourself and note the fallback. Ask for concrete failure paths and the tests
   that would expose them.
3. Validate findings against the code and fixtures. Seed the precondition, drive
   the real entry point, and assert a new outcome after the transition it
   depends on. For restart recovery, run
   `pnpm test:e2e:sandbox e2e/sandbox/crash-points.spec.ts` and confirm a fresh
   prompt receives a reply over the replacement chat connection. After a fix run
   `pnpm typecheck`, the affected tests, and `pnpm check` as described in
   [Verification](../../CONTRIBUTING.md#verification). Check the revised diff
   against the original finding before proceeding.
4. Open the PR using the
   [pull request process](../../CONTRIBUTING.md#pull-request-process). Include
   the checks and concise local review evidence. During the pilot, record the PR
   number, change area, additions and deletions, review method, active review
   and rework time, and actionable findings fixed. Record any fallback or
   skipped review with the reason. The pilot remains advisory.

## Mistakes this prevents

- A test passes by reading UI state that existed before the crash.
- A mock accepts any ID, so the test misses a call to the wrong resource.
- A review checks only the last commit and misses an earlier change in the PR.
