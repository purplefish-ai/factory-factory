# Agent guidance gives way to checks

Date: 2026-12-12

## Context

By December 2026 the repository carried about 1.3 MB of Markdown written for
agents: a root guide, 47 nested `AGENTS.md` files that load when an agent opens
a file below them, six skills with recipes, and architecture notes. A
claim-by-claim audit found most of it restated code or rules that a check
already enforced. The rules that could be enforced became checks (#3541,
#3544–#3548, #3550), and the rest was pruned to about 460 KB (#3538–#3540,
#3542, #3543, #3549).

What was left was tested with a pre-registered, blinded ablation: two real tasks
recreated on `main` (#3519's Kanban state change and #3354's
`factory/no-provider-literal-branch` rule), three replicates each of three
conditions (full guidance, domain guides only, a ten-line root guide), Claude
Opus 5.5 in isolated one-commit repositories, scored on hidden probe tests,
`typecheck`/`lint`/`check`, and a separate Claude Sonnet 5.5 judge that saw only
the blinded diffs. The rule, fixed before any run: keep a larger text set only
if its median beats the smaller one by at least 2 points, averaged over tasks.

| Condition     | Task 1 median | Task 2 median |
| ------------- | ------------- | ------------- |
| Full guidance | 92.0          | 87.1          |
| Domain only   | 93.0          | 90.5          |
| Ten-line root | 91.5          | 91.5          |

Full minus domain-only was −2.2; domain-only minus root was +0.25. Every run
passed every scored probe on task 1. On task 2, two of three full-guidance runs
followed the lint recipe's step to turn a new rule off for test files, though
the rule already exempted them; no run without the recipe did. Full guidance
also cost about 20% more per run. Of the 200 Markdown files in the full
condition, about 20 were ever opened or loaded.

## Decision

Agent guidance is the ten-line root `AGENTS.md`. Nested guides, skills, recipes
and architecture notes are deleted. A rule an agent must follow is a type, a
lint rule, a test or a script whose failure message names the fix; a reason that
a later reader could not infer is a decision record. Human documents stay:
decision records, `CONTRIBUTING.md`, design-system and security procedures,
plans and user documentation.

The recipe's failure became a check: a factory rule that exempts test files
itself is never also turned off for them in `.oxlintrc.json`.

## Consequences

- Two tasks, one at the ceiling, are weak evidence for files no task touched.
  Re-run the ablation when models change or when agents repeatedly break a rule
  no check covers; prefer writing the check.
- No measured benefit is not proof of none. If a new guide is proposed, it
  carries the burden: show a measured gain on tasks it is meant to help.
