# New projects start with an empty commit and keep their GitHub repository

Decided on 2026-12-07; the design record, removed later, is
`git show 4549a7585:docs/design/create-new-project.md`.

## Context

The app could only add a repository that already existed. A repository with no
commits already worked through an orphan worktree, but it recorded a default
branch nothing pointed at, and `gh repo create --push` has nothing to push.
Creating a repository also means choosing an author when git has none, and
choosing what to do with a remote repository when the project that wanted it
cannot be created.

## Decision

- A project created in the app is a git repository on `main` with one empty
  commit and no files. The orphan-worktree path stays for blank repositories a
  user adds by hand.
- When `user.name` or `user.email` is not configured, the missing field or
  fields for that one commit come from
  `Factory Factory <noreply@factory-factory.invalid>`, passed with `git -c` and
  never written to any git configuration. A configured field is always kept, so
  a partly configured identity gives a mixed author, and the app tells the user
  the placeholder was used.
- The folder for a new project must be absent or empty. Rolling back removes
  only the `.git` this call added (it checks again just before `git init`) and a
  directory it created, never other files. A destination that is a symbolic link
  is refused.
- When the user asks for a GitHub repository, it is created after the first
  commit and before the project is registered, so the existing repository
  inspection records the owner and name. A failure of that step never blocks the
  project. If registering the project fails after the repository exists, the
  repository is kept and the form says so, because deleting a remote repository
  is not something a rollback should do.

## Consequences

- The author in the first commit of such a project can be the placeholder. It is
  visible in history, which is why the user is told.
- A failed registration can leave a repository on GitHub that the user must
  delete themselves; the banner links to it.
- Personal accounts only. Creating under an organization needs owner selection
  and a way to refresh the project's stored owner and name, which this does not
  add.
