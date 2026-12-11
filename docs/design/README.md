# Design records

These documents describe proposals and decisions at the time they were written.
Use [current architecture notes](../architecture/README.md) for shipped
behavior.

| Record                                                                         | Status                                                                       |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| [Cloud vision](factory-factory-cloud-vision/README.md)                         | Proposed; includes a possible MVP plan                                       |
| [Adversarial review](adversarial-review.md)                                    | Implemented; the record identifies its remaining live-validation limitation  |
| [Child workspace adversarial review](child-workspace-adversarial-review.md)    | Proposed; step 1 (checkout context) implemented                              |
| [Clipboard screenshot paste](clipboard-screenshot-paste-unsupported-format.md) | Option A implemented; alternatives remain design context                     |
| [Create a new project](create-new-project.md)                                  | Phase 1 implemented; see its As built section                                |
| [GitHub webhook intake](github-webhook-intake.md)                              | Proposed; polling remains the shipped GitHub intake                          |
| [Tool-call audit log](tool-call-audit-log.md)                                  | Proposed; nothing implemented                                                |
| [Workspace rename display](workspace-rename-display.md)                        | Header fix implemented; the Kanban report is not reproduced and remains open |
| [Workspace initialization queue](workspace-initialization-queue.md)            | Implemented; see its As built section                                        |

Superseded designs (formerly `docs/design/archive/`), the top-level
`docs/design-*.md` and `docs/workspace-notification-design*.md` records, and
earlier plans were removed from `main`. They are at the tag
`docs-archive-2026-11`; their proposed paths and APIs may differ from the
current implementation. Keep a proposal's status explicit; implementation steps
do not authorize work unless the current task selects them.
