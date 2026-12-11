# Documentation

Start with the current guides below. Design documents and execution records
capture decisions at a point in time; their implementation steps are historical
context, not a new task or a substitute for current repository guidance.

## Current guides

| Need                                             | Start here                                                                                                                |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Install and run                                  | [README](../README.md)                                                                                                    |
| Product vocabulary and UI labels                 | [Workspace glossary](workspaces.md#glossary)                                                                              |
| Logo source and installation icons               | [Brand assets](brand-assets.md)                                                                                           |
| Contribute and verify changes                    | [Verification](../CONTRIBUTING.md#verification) and [agent guide](../AGENTS.md)                                           |
| A subsystem's ownership, invariants and map      | The `AGENTS.md` beside its code, such as the [session][session], [PR monitoring][pull-requests] or [Kanban][kanban] guide |
| Cross-cutting context and client conventions     | [Architecture notes](architecture/README.md)                                                                              |
| Where a rule, fact or tool for agents belongs    | [Agent-friendly codebase principles](architecture/agent-friendly-codebase.md)                                             |
| Repeat a procedure, such as verifying in the app | [Recipes](recipes/README.md)                                                                                              |
| Why a decision was made                          | [Decision records](decisions/)                                                                                            |
| Event automation limits                          | [Event automation limits](admin-settings.md#current-event-automation-limits)                                              |
| User and project configuration                   | [Settings](admin-settings.md)                                                                                             |
| Keyboard behavior                                | [Keyboard shortcuts](keyboard-shortcuts.md)                                                                               |
| Maintain UI primitives and dependencies          | [shadcn](shadcn.md) and [Knip](knip.md)                                                                                   |
| Button sizes, icon buttons and tooltips          | [Buttons and tooltips](shadcn.md#buttons-icon-buttons-and-tooltips)                                                       |
| Page titles, padding and header actions          | [Page shell](shadcn.md#page-shell)                                                                                        |
| Write and organize Storybook stories             | [Storybook](storybook.md)                                                                                                 |
| Theme tokens and status colors                   | [Status colors](status-colors.md)                                                                                         |
| Terminal palette and live appearance changes     | [Terminal theme](terminal-theme.md)                                                                                       |
| Package npm runtime dependencies                 | [npm package security](npm-package-security.md)                                                                           |
| Audit vulnerabilities and dependency updates     | [Dependency security](dependency-security.md)                                                                             |
| SQLite driver in release artifacts               | [Distribution security](distribution-security.md)                                                                         |
| Verify npm release artifact identity             | [npm release security](npm-release-security.md)                                                                           |

[session]: ../src/backend/services/session/AGENTS.md
[pull-requests]: ../src/backend/orchestration/pull-requests/AGENTS.md
[kanban]: ../src/client/features/kanban/AGENTS.md

## Proposals and design records

[Design records](design/README.md) distinguish proposals from implemented
designs. The [cloud vision](design/factory-factory-cloud-vision/README.md)
remains a proposal; its plans do not describe the shipped local application.

The [GitHub webhook intake](design/github-webhook-intake.md) note is a proposal
for receiving GitHub events beside the shipped issue-event polling.

## Historical work

Plans, specs, milestone records, execution reports and superseded design
documents were removed from `main` and are preserved at the tag
`docs-archive-2026-11`. Read one with `git show docs-archive-2026-11:<path>`,
and list a directory with
`git ls-tree -r --name-only docs-archive-2026-11 -- <dir>`; the removed
directories include `.planning`, `.architecture`, `.superpowers`, the completed
plans and specs under `docs/superpowers/` and the design archive under
`docs/design/`. Check current behavior in source and the area guides before
using their examples. The
[workspace progression](workspaces.md#historical-progression-model) section
describes the former Ratchet fixer and PR-state model.
