# Design Doc: Create a New Project From Scratch

> **Status:** Phase 1 implemented; see "As built" for where the code differs
> from this proposal. Organizations (phase 2) and seeding the first workspace
> (phase 3) are not implemented.

## Summary

Adding a project today means pointing Factory Factory at a repository that
already exists, either on disk (**Local Path**) or on GitHub (**GitHub URL**,
which clones it). Starting something new therefore begins outside the app: make
a directory, run `git init`, optionally create a GitHub repository, then come
back and paste the path.

This proposal adds a third source, **New**, that takes a project name and
creates the repository, registers it as a project, and lands the user on an
empty board ready to start a first workspace. By default it also creates a
private repository on the user's GitHub account and pushes to it.

## Problem statement

Starting a new project is the highest-friction moment in the product and the one
the app does least to help with.

1. **No path to a brand-new repository.** `project.create` rejects any path that
   is not already a git repository (`validateRepositoryPath`,
   `project-repository-inspector.ts`: "Path is not a git repository"), and
   `project.createFromGithub` requires a repository that already exists on
   GitHub (`project.trpc.ts`). A user with an idea and nothing else has to leave
   the app first.
2. **The first-run screen assumes an existing repo.** Onboarding says "Add your
   first repository" and offers only **Local Path**, **GitHub URL** and **Import
   from Backup** (`src/client/routes/projects/new.tsx`; `docs/workspaces.md`,
   "Desktop onboarding starts with Local Path"). A new user with no repository
   sees no way forward.
3. **Typing a filesystem path is the main input.** The local form asks for an
   absolute path such as `/Users/you/code/my-project`. Nothing suggests a
   sensible location, and the project name is derived from the directory name
   rather than chosen.
4. **Even a blank repository is a second-class citizen.** The backend already
   tolerates a repository with no commits: `ensureBaseBranchExists` skips
   validation and `GitClient.createWorktree` makes the first worktree with
   `git worktree add --orphan` (`git-ops.service.ts`, `git.client.ts`). But that
   is an accommodation, not a designed flow. The recorded `defaultBranch` names
   a branch that has no commits, so later features that compare against or merge
   into the default branch have nothing to work with until the user commits
   something by hand.

### Goals

- Go from "no repository" to "first workspace running" without leaving the app
  and without typing a filesystem path.
- Produce a repository that behaves like any other project: a real default
  branch with at least one commit.
- Keep every existing safety rule: `FF_PROJECT_ROOT`, trusted-local access,
  argument-array process spawning, Zod at the boundary.

### Non-goals

- Project templates or scaffolding (language starters, `create-vite`, and so
  on). The agent can scaffold in the first workspace; see "Alternatives".
- Changing how existing projects, workspaces or worktrees are created.
- Creating repositories on hosts other than GitHub, or under a GitHub
  organization (phase 2).

## How project creation works today

| Step             | Code                                                                            | Behavior                                                                                                                                              |
| ---------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| UI               | `src/client/routes/projects/new.tsx`, `features/project/*-form.tsx`             | Two tabs, **Local Path** and **GitHub URL**, each with its own state and mutation. Both end in `navigate('/projects/<slug>')`.                        |
| Local RPC        | `project.trpc.ts` `create` (`trustedLocalProcedure`)                            | Validates `repoPath`, rejects setting both startup script fields, calls `projectManagementService.validateRepoPath`, then `create`.                   |
| Clone RPC        | `project.trpc.ts` `createFromGithub`                                            | Resolves `<reposDir>/<owner>/<repo>` with `gitCloneService.getClonePath`, checks the location, clones if absent, then calls `create`.                 |
| Location check   | `project-root.ts`, `ProjectManagementService.checkProjectLocation`              | With `FF_PROJECT_ROOT` set, the real path must be inside it; the stored path is the checked real path. Unset, any path is valid.                      |
| Row creation     | `ProjectManagementService.create`, `project.accessor.ts`                        | Derives `name` and `slug` from the directory basename, calls `inspectProjectRepository` for `githubOwner`, `githubRepo`, `defaultBranch`.             |
| Slug collisions  | `project.accessor.ts` `create`                                                  | Retries with `-2`, `-3`, ... on a unique-constraint error, re-deriving `name`, `slug` and `worktreeBasePath` together.                                |
| First workspace  | `git-ops.service.ts` `ensureBaseBranchExists`; `git.client.ts` `createWorktree` | Blank repository: skip base-branch validation and create an orphan branch worktree. Otherwise branch from the default branch.                         |
| Defaults         | `config.service.ts` `getReposDir`, `getWorktreeBaseDir`                         | `reposDir` is `<baseDir>/repos` (`REPOS_DIR`), used only for clones, laid out as `owner/repo`.                                                        |
| GitHub readiness | `checkGithubAuth` (`github-cli/auth-check.ts`), `project.checkGithubAuth`       | `gh auth status` through the shared `gh` concurrency limit; the GitHub tab already shows authentication state and an "Open Terminal to Login" action. |

Two things in this table shape the design:

- Everything funnels through `ProjectManagementService.create`, which only needs
  a path that is already a git repository. A new-project flow can therefore
  create the repository first and then reuse `create` unchanged.
- The clone layout `<reposDir>/<owner>/<repo>` is probed by `getClonePath`,
  which treats any existing directory it finds as a candidate. Placing a new
  project at `<reposDir>/<name>` would make a GitHub owner named `<name>` clone
  _inside_ the new repository. New projects need their own directory (see "Where
  the repository goes").

## Proposed design

### User flow

On **Add project** and the first-run screen, add a **New** source beside **Local
Path** and **GitHub URL**:

1. **Name** (required). Free text such as `My App`. A live preview shows the
   directory it will create.
2. **Location** (shown, editable under an "Advanced" disclosure). Defaults to
   the **Default directory for new projects** from Settings (see "Where the
   repository goes"); the preview reads, for example,
   `~/factory-factory/projects/my-app`, with a link to that setting.
3. **Create a private repository on GitHub as `<user>`** (checkbox, checked by
   default when `gh` is authenticated; see "GitHub repository"). A
   **Visibility** control beside it switches between **Private** (default) and
   **Public**.
4. **Startup script** (optional), the same `StartupScriptForm` the other tabs
   use.
5. Submit **Create project**. The app creates the repository, registers the
   project and navigates to `/projects/<slug>`, the same destination as the
   other tabs.

**New** is not the default tab. The defaults in `docs/workspaces.md` (desktop
starts with **Local Path**, the browser with **GitHub URL**) are unchanged; New
is added as a third tab. Because first-run onboarding is where a user with no
repository lands, the onboarding copy ("Add your first repository") should still
mention that they can create one; confirm the wording against
[client copy](../architecture/client-copy.md).

### Backend

Add one mutation and one query to `projectRouter`, and keep the work in the
`workspace` capsule next to the code it extends.

**`project.createNew`** (`trustedLocalProcedure`):

```ts
input: z.object({
  name: z.string().trim().min(1).max(100),
  // Absent: use the saved default directory. Present: the parent directory.
  parentDir: z.string().trim().min(1).optional(),
  startupScriptCommand: z.string().optional(),
  startupScriptPath: z.string().optional(),
    startupScriptTimeout: z.number().min(1).max(3600).optional(),
  // Personal account only in the first version; the owner is the `gh` user.
  github: z
    .object({ visibility: z.enum(['private', 'public']).default('private') })
    .optional(), // absent: do not create a GitHub repository
})
```

The router stays thin, as `create` and `createFromGithub` do. The sequence lives
in a new `ProjectManagementService.createNew` (or a small
`new-repository.service.ts` under `service/worktree/`, beside
`git-clone.service.ts`) and does the following:

1. **Name to directory.** Reuse the slug rule already inlined in
   `ProjectManagementService.create` (lowercase, `[^a-z0-9-]` to `-`, collapse,
   trim). Extract it into one exported helper so the preview, the directory and
   the slug cannot drift. Refuse a name that yields an empty slug, with the same
   error `create` gives.
2. **Resolve and check the destination**
   `join(parentDir ?? defaultDirectory, dirName)` through
   `checkProjectLocation`, which also enforces `FF_PROJECT_ROOT` and resolves
   symbolic links. Check _before_ touching the disk, as `createFromGithub` does
   for clones.
3. **Refuse unsafe destinations.** The destination must be absent, or an
   existing _empty_ directory. An existing non-empty directory is an error
   ("That folder already has files. Choose another name or parent directory.");
   an existing git repository is a different one that points at **Local Path**.
   A destination that is a symbolic link is refused. This is the one place the
   flow could destroy user data, so it never writes into a non-empty directory
   and never uses `rm -rf` on failure of anything it did not create (below).
4. **Create the repository** with argument-array spawning only
   (`execCommand`/`gitCommandC` from `src/backend/lib/shell`): `mkdir -p`, then
   `git init -b main`, then an initial commit
   (`git commit --allow-empty -m "Initial commit"`).
5. **Create the GitHub repository** when `github` is present (see "GitHub
   repository"). A failure here is recorded, not thrown: the local repository is
   already good and the project is still created.
6. **Register** by calling the existing `create` with the new path, so name,
   slug, collision retry, `worktreeBasePath` and `inspectProjectRepository` all
   behave as for any other project. Because step 5 ran first, `origin` already
   exists and `inspectProjectRepository` records `githubOwner` and `githubRepo`
   with no extra write.
7. **Roll back only what was created.** If step 4 or 6 fails and this call
   created the directory, remove it, as `GitCloneService.performClone` does
   (`destinationExistedBeforeClone`). If the destination pre-existed as an empty
   directory, leave the directory. Remove `.git` only when this call is the one
   that ran `git init`: a last look for `.git` runs immediately before it, so a
   repository that appeared after the first check is neither reinitialized nor
   removed on failure. A GitHub repository created in step 5 is **not** deleted
   automatically: deleting a remote repository is not something a rollback
   should do. Instead the failure response carries
   `orphanedGithubRepository: { url }`, and the New form shows a persistent
   banner (see "GitHub repository").

The result is `{ project, github }`, where `github` is `{ status: 'skipped' }`,
`{ status: 'created', url }` or `{ status: 'failed', reason }`, plus
`usedFallbackIdentity`.

Concurrency: two submissions of the same name race on `mkdir`/`git init`.
Serialize per destination with an in-flight map keyed by resolved path, the
mechanism `GitCloneService` already uses for clones.

**`project.suggestNewLocation`** (`publicProcedure` query, input `name`):
returns
`{ path, dirName, slug, exists, isEmpty, isGitRepository, parentDirectory, available }`
and throws for a location it would refuse (outside `FF_PROJECT_ROOT`, inside the
clone folder, a symbolic link, a name with no letters), so the form can show the
preview and disable submit with an explanation before the user clicks. It does
no writes. This replaces the client guessing paths and keeps the slug and
location logic on the server.

### Why an initial commit

Make the first commit rather than leaving the repository blank:

- `inspectProjectRepository` then records a `defaultBranch` that exists. Without
  a commit, `detectDefaultBranch` falls back to reading the unborn `HEAD`, which
  names a branch nothing points at.
- Worktrees branch from the default branch like every other project, so the
  workspace lifecycle needs no special case. The orphan path in
  `GitClient.createWorktree` stays for users who add a blank repository by hand.
- `gh repo create --push` needs a commit to push.

The commit is empty: no `README.md`, no `.gitignore`. The agent or the user adds
files in the first workspace.

The commit needs an author. If `user.name` and `user.email` are unset, git
refuses. **Decided:** fall back to a fixed identity
(`Factory Factory <noreply@factory-factory.invalid>`) passed as
`git -c user.name=... -c user.email=...` for this one commit only, never writing
global or repository config. A configured identity always wins. The result
reports `usedFallbackIdentity` so the UI can say so and point at
`git config user.name`. Record this in a decision record when implemented, since
a later reader cannot infer why a placeholder author appears in history.

### Where the repository goes

**Decided:** the default directory is a user setting, edited in the Admin UI.

- **Storage.** A nullable `newProjectDirectory` column on `UserSettings`
  (`prisma/schema.prisma`), owned by the `settings` capsule like every other
  Admin setting. `null` means "use the built-in default", which is
  `<baseDir>/projects` and is a new `projectsDir` value on `SystemConfig`
  (`config.service.ts`) with no environment override, so the setting is the only
  knob. This needs one additive migration; existing rows get `null` and behave
  as before. (An earlier draft proposed a `PROJECTS_DIR` environment variable
  instead; the setting replaces it.)
- **Admin UI.** A text field under **General** (`/admin`) next to the IDE and
  notification settings, saved with an explicit Save like other text fields
  ([Settings](../admin-settings.md)), as a new
  `src/client/features/settings/new-project-directory-section.tsx` built on
  `SettingsSection`/`SettingField` and `useUpdateUserSettings`. It explains the
  built-in default when empty, and a Reset action writes `null`. There is no
  folder picker today, so it is free text, as the Local Path field is.
- **Validation on save**, in `user-settings.trpc.ts` with Zod: trimmed, nonempty
  or `null`, absolute after expanding a leading `~`, and when `FF_PROJECT_ROOT`
  is set, inside it (`checkProjectLocation`). The directory is not required to
  exist; it is created on first use. Re-check at creation time, because the
  setting can predate a changed `FF_PROJECT_ROOT`.
- **Backups.** `UserSettings` is part of the export. Add the field to
  `export-data.schema.ts` as optional so older backups still import, and to the
  snapshot and import paths in
  `orchestration/data-backup/data-backup.service.ts`. On import the value is
  stored as exported and re-checked when a project is created (see "As built").
- **Capsule boundary.** The `workspace` capsule creates the repository and must
  not import `settings`. The router calls a small orchestration function in
  `src/backend/orchestration/` that reads the setting and passes the resolved
  parent directory into `projectManagementService.createNew`. Check
  `registry.ts` rules when wiring.

The directory is separate from `reposDir` for the collision reason above:
`reposDir` is `owner/repo` and is scanned case-insensitively by `getClonePath`;
projects created here are flat. Reusing `reposDir` with a reserved subfolder was
considered and rejected: a GitHub user or organization can be named anything,
including the reserved name. A user who sets the default to a folder inside
`reposDir` can still cause that collision; reject a value equal to or inside
`reposDir` on save.

### Frontend

- `src/client/routes/projects/new.tsx` already holds roughly twenty state fields
  for two forms and renders the tab set twice (onboarding and normal view).
  Adding a third source in the same style would make it worse. Extract the
  shared tab set into one component and add the New form as
  `src/client/features/project/new-project-form.tsx`, following the
  `ProjectRepoForm`/`GithubUrlForm` prop shape (`error`, `onSubmit`,
  `isSubmitting`, `submitLabel`, `footerActions`, `submitFullWidth`,
  `idPrefix`). Keep the refactor limited to what the third tab needs.
- `ProjectSource` becomes `'new' | 'local' | 'github'`.
- The form debounces `project.suggestNewLocation` with `useDebouncedValue`, as
  `checkFactoryConfig` does for the local path, and shows the resulting path and
  any reason submit is disabled.
- On success, `invalidateProjectLists` and `navigate('/projects/<slug>')`, the
  same as the other tabs. The empty board's existing "New workspace" action is
  the first-run next step.
- Copy follows [client copy](../architecture/client-copy.md); update
  `docs/workspaces.md` ("Desktop onboarding starts with...") and onboarding's
  "Add your first repository" wording.
- Add stories alongside `new.stories.tsx` and `project-repo-form.stories.tsx`
  per [Storybook](../storybook.md).

### GitHub repository

**Decided:** the New form has a checkbox, checked by default, that creates the
GitHub repository during project creation. Private is the default; Public is a
visible choice. The first version creates it under the authenticated personal
account only.

**Form behavior**

- The label names the destination: "Create a private repository on GitHub as
  `<user>`", with `<user>` from `project.checkGithubAuth`. Changing
  **Visibility** to Public rewrites the label to say "public". **Decided:**
  choosing Public has no confirmation dialog; the choice is explicit and visible
  in the label.
- **`gh` unavailable.** While authentication is loading the checkbox is
  disabled. When `gh` is missing or unauthenticated it is **unchecked and
  disabled** with the reason and the existing "Open Terminal to Login" action
  (`github-url-form.tsx` shows the pattern). Re-checking auth after the terminal
  closes (`handleTerminalClose`) enables it and it returns to checked. A person
  without `gh` is never failed on something they did not choose.
- **Name taken.** While the box is checked, a debounced
  `project.checkGithubRepoName` query (`gh repo view <user>/<slug>`, through the
  GitHub capsule) shows "That repository name is already taken on GitHub" before
  submit and disables submit until the name changes or the box is unchecked. It
  is advisory: the real create can still fail on a race.
- The pending label says what is happening ("Creating repository…"), since
  creating and pushing adds seconds on top of `git init`.

**Backend**

- Step 5 of `createNew` runs through a new function on the GitHub capsule
  barrel, so it shares the `gh` process budget
  (`src/backend/services/github/AGENTS.md`):
  `gh repo create <slug> --private|--public --source <repoPath> --remote origin --push`.
  With no owner argument `gh` uses the authenticated user, which is how
  personal-only falls out without extra code. The `workspace` capsule must not
  call `gh` directly; the orchestration function that reads the default
  directory also makes this call.
- The repository name is the folder name, `slugFromName(name)`, which is what
  the preview and the name-taken check use. The project's own slug can gain a
  `-2` suffix when another project has the same slug, so it can differ from
  both; the folder and the GitHub repository still match each other.
- **Order matters.** The GitHub step runs after the initial commit (push needs
  one) and before registration (so `inspectProjectRepository` sees `origin`).
- **Failure of the GitHub step.** Any failure leaves the local repository and
  the project in place and returns `github.status: 'failed'` with `gh`'s
  message. The client navigates to the project as usual and shows a notice:
  "Project created. Couldn't create the GitHub repository: <reason>." with a
  **Publish to GitHub** action.
- **Failure after the GitHub step.** If registration fails once the remote
  exists, the local directory is removed (it was created by this call) but the
  GitHub repository is kept. No project exists to carry a notice, so the New
  form shows a persistent `StatusCallout` banner (not a toast, which would
  disappear) that stays until dismissed or the form is resubmitted: "Couldn't
  create the project. A repository was already created on GitHub and was not
  deleted: <url>. Delete it on GitHub, or clone it from the GitHub URL tab." The
  banner links to the repository. Local Path is not offered because the folder
  this call created is gone; a pre-existing empty folder is kept, but it holds
  no repository either. Resubmitting with the same name fails the name-taken
  check, which points the user at the same repository.
- **Publish to GitHub** is the retry, and the path for projects that skipped the
  checkbox: `project.publishToGithub` (`trustedLocalProcedure`, input
  `{ projectId, visibility }`) runs the same `gh repo create` against the
  project's existing path, then writes `githubOwner` and `githubRepo` with
  `updateProjectSettings`. For a project that already points at a GitHub
  repository it instead finishes a first push that failed after `gh` created the
  repository (`pushFirstBranch`): it pushes only when `origin` has no branches
  yet, and otherwise refuses and says why.
- **Idempotence.** A second click while the first is running must not create two
  repositories; serialize per project, as the creation path does per
  destination.

**Why a default-on checkbox.** A project with no remote hits the same wall
later, when the user wants a pull request or Factory Factory's PR monitoring.
One click removes that step. The costs of default-on publishing are real, which
is why the default is private, the destination is named in the label, a missing
`gh` disables the box rather than failing, and a failure never loses the local
project.

**Phase 2: organizations.** Owner selection (`gh api user/orgs`, then
`gh repo create <org>/<slug>`) is deferred. Transferring a personal repository
to an organization afterwards is possible in GitHub but moves only some
configuration and leaves the stored `githubOwner` and `githubRepo` stale. Verify
that PR monitoring tolerates GitHub's redirect, and give projects a way to
refresh those values, before relying on transfers.

### Phase 3: seed the first workspace (optional)

A "describe what you want to build" field that seeds the first workspace prompt
is a natural follow-on, but it couples project creation to workspace creation
and agent configuration. Leave it out until phase 1 ships.

## Alternatives considered

| Option                                                        | Why not                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Allow `create` to take a non-repo path and `git init` it.** | Overloads an existing endpoint whose contract ("path is already a repository") the UI and `checkFactoryConfig` rely on, and risks initializing a repository in a directory the user mistyped. A separate, name-based mutation can safely require an absent or empty destination. |
| **Leave the repository blank (no commit).**                   | Works today through the orphan-worktree path but records a default branch that does not exist and blocks `gh repo create --push`. See "Why an initial commit".                                                                                                                   |
| **Place new projects under `reposDir`.**                      | Collides with the `owner/repo` clone layout and `getClonePath`'s probing.                                                                                                                                                                                                        |
| **Scaffold from templates.**                                  | Large surface (templates, versioning, trust) for something the first workspace's agent can do from a prompt. Revisit with evidence that users want it.                                                                                                                           |
| **Make GitHub creation opt-in rather than default-on.**       | Rejected in review: most projects want a remote, and one without it hits the same friction later. The default is private, and a missing `gh` disables the box instead of failing.                                                                                                |

## Risks and edge cases

- **Data loss.** Writing into an existing directory is the only dangerous path.
  The rules are: absent or empty only, and roll back only what this call
  created. Test both, including a directory that becomes non-empty between the
  check and `git init`.
- **Symbolic links and `FF_PROJECT_ROOT`.** Use `checkProjectLocation` on the
  final destination and store its real path, exactly as `create` does.
- **Git older than 2.28** lacks `git init -b`. Fall back to `git init` then
  `git symbolic-ref HEAD refs/heads/main`, or fail with a clear version message;
  decide when implementing.
- **Missing git identity.** Handled by the fallback in "Why an initial commit".
- **Stale setting.** The saved directory can later be deleted, unmounted or fall
  outside a changed `FF_PROJECT_ROOT`. Creation re-checks and fails with the
  "outside the project root" message or recreates a missing directory; the
  preview shows the problem before submit.
- **Name collisions.** A second project named `My App` yields slug `my-app-2`
  through the accessor's existing retry, but the directory is already taken by
  the first. Because the destination must be absent or empty, the second
  creation fails early with "folder exists" instead of silently reusing it. The
  preview surfaces this before submit.
- **Windows.** Reserved names (`con`, `nul`) and trailing dots in a directory
  name. The slug rule already restricts to `[a-z0-9-]`, which avoids most of
  them; add a reserved-name check if Windows is supported for this flow.
- **Backups.** Data export and import carry project paths
  (`orchestration/data-backup`); a project created here is an ordinary row and
  needs no change. The new settings field is covered in "Where the repository
  goes".

## Testing

Per [verification](../../CONTRIBUTING.md#verification), behavior is documented
by its tests.

- **Unit** (`project-management.service.test.ts`, next to existing tests): slug
  helper; absent, empty, non-empty and existing-repository destinations;
  `FF_PROJECT_ROOT` rejection and symbolic-link escape; rollback leaves
  pre-existing empty directories in place; concurrent same-name calls produce
  one repository.
- **Integration**, with real `git` in a temporary directory (the pattern in
  `archived-ref-cleanup.integration.test.ts`): the result is a repository with
  one commit on `main`; `inspectProjectRepository` reports
  `defaultBranch: 'main'` and no GitHub owner; a worktree created for it
  branches from `main` without the orphan path; no global git config is modified
  when identity falls back.
- **Settings**: saving the directory rejects relative paths, paths outside
  `FF_PROJECT_ROOT` and paths inside `reposDir`; `null` falls back to
  `<baseDir>/projects`; export and import round-trip the field, and an older
  backup without it still imports.
- **Router** (`project.router.test.ts`, `project.router.clone-location.test.ts`
  as models): trusted-local access only, input validation, both startup-script
  fields rejected together.
- **Client** (`new.test.tsx` as a model): tab present, preview rendered, submit
  disabled with a reason, success navigates to the project.
- **GitHub**: with `gh` mocked at the capsule barrel, covering the checkbox
  states (loading, unauthenticated, authenticated), private by default, Public
  switching the label, name-taken disabling submit, and failure still creating
  the project with the notice and **Publish to GitHub**. The `gh` argument list
  has no owner and uses `--private`/`--public`. `origin` exists before
  `inspectProjectRepository` runs, so `githubOwner` and `githubRepo` are set; a
  second publish on a project with an `origin` is refused.
- **In app**: run the [verify-in-app](../recipes/README.md) recipe for the
  first-run path, since the change is user-visible: fresh database, create a
  project, start a first workspace.

## Rollout

Phase 1 can ship on its own. It adds a mutation, a query, a `UserSettings`
column with its migration, an Admin setting and a tab. The migration is additive
and nullable, and the created project is an ordinary `Project` row.

Doc updates with phase 1: `docs/workspaces.md` (onboarding and Add project),
`docs/admin-settings.md` (the new General setting), the `workspace` capsule
guide map (`src/backend/services/workspace/AGENTS.md`) if a new file is added,
and the status line in [`docs/design/README.md`](README.md). Run
`pnpm check:migrations` and `pnpm check:prisma-schema` for the column, and
extend the backup tests under `src/backend/services/settings/resources/` and
`orchestration/data-backup/`.

## Decisions

Settled in review:

1. **Default directory:** a user setting in the Admin UI (General), stored on
   `UserSettings`, with a built-in fallback of `<baseDir>/projects`.
2. **Initial commit:** empty. No starter files.
3. **Missing git identity:** use a labelled fallback identity for that one
   commit: `Factory Factory <noreply@factory-factory.invalid>`.
4. **Default tab:** **New** is not the default.
5. **GitHub repository:** a checkbox on the New form, checked by default when
   `gh` is authenticated, creating a private repository on the personal account.
   Public is a visible option with no confirmation step. Organizations are
   deferred.
6. **Orphaned GitHub repository:** never deleted automatically; a persistent
   banner tells the user it exists.

## Open questions

1. **Stored GitHub owner and repo after a transfer.** Phase 2 (organizations)
   depends on whether the app copes when a repository moves. The values are
   copied onto the project when it is created and used for PR discovery, PR
   review, and the owner prefix of new branch names. Verify, and decide how a
   project refreshes them, before relying on transfers. Not needed for phase 1.

## As built

Phase 1 is implemented. The differences from the proposal above:

- **Orchestration.** The flow is
  `src/backend/orchestration/new-project.orchestrator.ts` with injected ports,
  wired as `services.newProject` in `app-context.ts`. The workspace capsule does
  not call `gh`; the GitHub capsule exports `createGithubRepository` and
  `checkRepositoryAvailability`. The repository service is built by
  `createNewRepositoryService()` in the composition root, as the
  `no-service-singleton` rule requires.
- **Result shape.** `project.createNew` returns
  `{ status: 'created', project, github, usedFallbackIdentity }` or
  `{ status: 'registration_failed', error, orphanedGithubRepository }`. Other
  failures throw.
- **Failed GitHub step.** The notice is a persistent toast with a **Publish to
  GitHub** action, because the form has already navigated to the project. The
  orphaned-repository banner is on the form, as designed.
- **Default directory field.** It explains the built-in default in its help text
  and does not show the resolved path, because the client does not know the base
  directory.
- **Settings validation.** `normalizeNewProjectDirectory` checks a child of the
  directory against `FF_PROJECT_ROOT`, so the root itself is a valid parent.
- **Import.** A backed-up directory that Settings would not accept on this
  machine (relative, outside `FF_PROJECT_ROOT`, in the clone folder) is dropped
  on import, so the built-in folder is used. Creation checks every parent again.
- **Publish to GitHub** (`project.publishToGithub`) exists as the retry action
  but has no button on the project page yet; the toast is its only entry point.
- **Clone-folder rule.** The rule that a project is not inside `REPOS_DIR`
  applies to the saved default when it is stored and to every parent and final
  folder used at creation, including one typed under Advanced. It compares both
  the paths as written and their real paths, so a symbolic link cannot carry a
  project into the clone folder. A destination that is itself a symbolic link is
  refused.
- **Partial create.** `gh repo create --push` can create the repository and add
  `origin`, then fail to push. The project is still created with `origin` set,
  and **Publish to GitHub** finishes the push when the remote is still empty. If
  registration then also fails, no banner names the repository, because the
  failure is not detected as a partial create.
- **Not done.** Windows reserved folder names are not checked.
