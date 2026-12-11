# Recipes

A recipe is a procedure that agents repeat, written once so every agent tool
reads the same text. It is 80 lines or fewer, holds procedure only (rules stay
in the `AGENTS.md` of the directory they bind; a step that depends on one links
to it) and has these parts, in this order:

1. A `#` title.
2. `## Use when`: one or two sentences.
3. `## Steps`: numbered. Each step names the file to touch or the command to
   run, exactly, and says what proves it worked (a command or an observation).
4. `## Mistakes this prevents`: a short list. Each item is a mistake someone
   made, or a check that would otherwise fail.

Each recipe has a skill, `.claude/skills/<recipe-name>/SKILL.md`, that only
points at it; `pnpm check:guidance` enforces the shape of both.

| Recipe                                                  | Use when                                                                   |
| ------------------------------------------------------- | -------------------------------------------------------------------------- |
| [verify-in-app](verify-in-app.md)                       | A change is visible to a user and must be driven                           |
| [review-before-pr](review-before-pr.md)                 | You are preparing the final diff for a pull request                        |
| [verify-event-automations](verify-event-automations.md) | You changed the event automation runtime, jobs, or GitHub or Slack sources |
| [add-lint-rule](add-lint-rule.md)                       | You add a custom `factory/` Oxlint rule                                    |
| [add-background-job](add-background-job.md)             | You add recurring backend work run by `jobRunner`                          |
| [add-service-capsule](add-service-capsule.md)           | You add a backend domain under `src/backend/services/`                     |
