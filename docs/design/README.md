# Design records

Open proposals. Shipped behavior is in the code and its tests, and the reasons
for it in [decision records](../decisions/). A proposal's steps do not authorize
work unless the current task selects them.

- [GitHub webhook intake](github-webhook-intake.md): proposed; polling remains
  the shipped GitHub intake.
- [Child workspace adversarial review](child-workspace-adversarial-review.md):
  largely implemented (batch trigger, queue and Admin setting, parent mail and
  tools, child status and the Review children button); the typed try form is
  open.
- [Parent-triggered child adversarial review: audit](parent-triggered-child-adversarial-review-audit.md):
  what was missing before the first slice of parent-triggered batch review, the
  recommended changes, and what has since been built.
- [Chief of Staff project](chief-of-staff-project.md): accepted, in progress; a
  permanent project kind whose agents manage workspaces, report activity and
  find work to automate.

Superseded and implemented designs were removed from `main`. Earlier ones,
including the never-started cloud vision, are at the tag `docs-archive-2026-11`;
later ones are in Git history. The unreproduced Kanban rename report is in
`git show 4549a7585:docs/design/workspace-rename-display.md` until it becomes an
issue.
