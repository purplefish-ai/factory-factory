# Design records

Open proposals. Shipped behavior is in the code and its tests, and the reasons
for it in [decision records](../decisions/). A proposal's steps do not authorize
work unless the current task selects them.

- [GitHub webhook intake](github-webhook-intake.md): proposed; polling remains
  the shipped GitHub intake.
- [Child workspace adversarial review](child-workspace-adversarial-review.md):
  proposed; checkout context and the first slice (outcomes, batch trigger,
  queue, parent mail, parent MCP tools) are implemented.
- [Parent-triggered child adversarial review: audit](parent-triggered-child-adversarial-review-audit.md):
  findings that the parent-triggered batch review and its feedback were never
  built, with recommended changes to the proposal.

Superseded and implemented designs were removed from `main`. Earlier ones,
including the never-started cloud vision, are at the tag `docs-archive-2026-11`;
later ones are in Git history. The unreproduced Kanban rename report is in
`git show 4549a7585:docs/design/workspace-rename-display.md` until it becomes an
issue.
