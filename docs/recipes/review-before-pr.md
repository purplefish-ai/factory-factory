# Review before opening a pull request

## Use when

You are preparing a Factory Factory pull request and have run the checks in
[Verification](../../CONTRIBUTING.md#verification).

## Steps

1. Confirm the intended commits with `git status --short` and inspect
   `git diff origin/main...HEAD`. Use the PR's actual target ref if it is
   different and make sure the local copy of that ref is current. Read the
   applicable `AGENTS.md` files. The diff should contain the full change and its
   evidence, with unrelated changes and uncommitted work accounted for.
2. Ask an independent reviewer to read the same diff and relevant callers for
   changes to lifecycle, persistence, permissions, providers, or capsule
   boundaries. Use `cubic review --base origin/main` when Cubic is available,
   substituting the same target ref if needed. If the CLI or network is
   unavailable, use an independent subagent or peer. If one is unavailable,
   perform the focused pass yourself and note the fallback. Ask for concrete
   failure paths and the tests that would expose them.
3. Validate findings against the code and fixtures. Seed the precondition, drive
   the real entry point, and assert a new outcome after the transition it
   depends on. For a restart, for example, send a fresh prompt after the
   replacement chat connection is ready and check its response. If a finding
   applies, fix it and rerun the relevant verification. Check the revised diff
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
