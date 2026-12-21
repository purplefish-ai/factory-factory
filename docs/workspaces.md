# Workspaces

## Where to pick up work

Start at **Needs attention** on the board, in the sidebar or in the phone
drawer. Select a question or decision to open the right chat. Reading clears the
blue dot in this browser and leaves the item in place.

- **Needs attention** lists the oldest handoffs first. Look here for questions,
  approvals, decisions, errors, changes without a PR and PRs you need to act on.
  If you asked for an explanation or audit and there’s no PR or change to
  review, the answer stays here until you reply or mark it done. Select the card
  to open the answer in the original chat. A glowing waveform means the agent is
  still working.
- **Working** includes active turns, pending CI, required outside review and
  scheduled continuations. A running dev server alone doesn’t count. Questions
  and approvals take priority. An answer stays here while the agent monitors CI,
  runs subagents or pursues an active goal.
- **Done** holds completed work, including answers you marked done. The newest
  completed workspace comes first. Expand Done in the sidebar to see past
  conversations. Sending another prompt reopens a workspace.

Reply to continue, or select the **Mark done** checkmark on the row, card or
chat header. On a phone, use **More actions → Mark done**. This clears the
handoff and current review state across devices. **Undo** restores it. New
decisions, changed Git statistics or new review events can bring the workspace
back. Questions and approvals in live forms still require an explicit response.

Marking done leaves the conversation, files, running processes and PRs intact.
Archive separately when you want to remove the workspace.

Use `Alt+↑` or `Alt+↓` (Option on Mac) to move one row through Needs attention,
Working and Done. With the sidebar open, you can switch directly from a draft,
an inline prompt or the terminal. Your chat draft stays in its workspace. If
answering moves a workspace to Working, the next step starts there.

Use `Shift+↑` or `Shift+↓` as an alternative, or `Alt+Shift+↑` or `Alt+Shift+↓`
to step through Needs attention. `Alt+Shift+Enter` marks the current item done
and advances to the next one. These Shift shortcuts work in an empty composer.
With a draft, press `Esc` first to use them.

When you ask the agent to merge a PR, a confirmed merge can move the workspace
to Done once no chat is starting or working and no manual step remains. Routine
PR confirmations don’t replace the last human-facing answer. With summaries
enabled, the model can label the result or call out a remaining manual step,
such as restarting a job after deployment. The app verifies suggested actions
against the reply. Answers still appear when summarization is unavailable.

The board also has Todo for unstarted issues. Its sort menu lets you choose
Oldest first, Latest message or Created for Needs attention.

## Glossary

UI labels use these terms. Code identifiers, APIs and database fields keep their
existing names, shown in parentheses where they differ.

- **Project**: a repository Factory Factory manages. Each project has one board.
- **Board**: the project's landing page (`/projects/:slug/workspaces`), with
  Todo, Needs attention, Working and Done columns. Open it from **Board** in the
  sidebar or the current project in the header menu. The sidebar lists the same
  workspaces and preserves its open/closed preference across navigation.
- **Workspace**: one isolated Git worktree and branch, with its chats, terminals
  and pull requests. A workspace is what moves across the board. **New
  workspace** in the sidebar opens the new workspace; **New workspace** at the
  top of the board's Todo column (a main-pane toolbar shortcut on phones) stays
  on the board so several can be launched in a row. The retired
  `/projects/:slug/workspaces/new` URL opens the board's form.
- **Chat** (`session`): one conversation with a coding agent inside a workspace,
  shown as a tab such as "Chat 1". A workspace can have several. Search lists
  chats as **Chat** results.
- **Agent**: the coding agent (Claude or Codex) running in a chat, as in "Agent
  working".
- **Automation**: saved instructions and a trigger in the project's
  **Automations** section. A **scheduled automation** (`PeriodicTask`) runs on a
  cadence; an **event-triggered automation** starts a run when a configured
  event arrives. It is created paused and listens only after the user chooses
  **Enable**; today only GitHub issue `labeled` and `reopened` triggers can run.
  Each execution is a **run**, carried out by an agent. Use **Runs** for tool
  tabs and **Run history** for history headings, regardless of trigger kind. Use
  **Scheduled** and **Event-triggered** to describe or configure triggers.
- **Subagent** (`subagent`): a helper that the provider starts inside a chat. It
  works in the chat's workspace and appears in the workspace's **Subagents**
  tool tab and as a transcript tab. UI text spells it "subagent".
- **Child workspace**: a separate workspace, with its own branch and chats, that
  a workspace's agent creates for delegated work. The parent lists its children
  under **Child workspaces** in the **Subagents** tab, next to the other
  delegated work; board cards link parents and children.
- **Issue**: a GitHub or Linear issue assigned to you, shown in the board's Todo
  column and the sidebar's Todo group. Starting an issue creates a linked
  workspace.
- **Task**: not a separate object, so avoid it as a label. The board's former
  **New Task** button is **New workspace**; `PeriodicTask` in code is a
  scheduled automation.

### File change markers

The **Changes** tab shows **M** for modified files, **A** for added files, **D**
for deleted files, and **New** for untracked files (Git's `??` status). New
files exist on disk but have not been staged with `git add`; the marker is not
an error. Git enumerates these files using the repository's ignore rules, so
ignored artifacts inside new directories stay out of Changes.

## Navigation and first run

The project menu in the header lists projects and includes **Create project**
and **Manage projects**. Switching projects keeps the current Board, Automations
or Reviews section, including the event-triggered automation view. Menu links
support opening a project in another tab. On desktop, clicking the project name
opens its board and the chevron opens the menu; until a project is selected, the
name opens the menu instead. On phones, the name or chevron opens the menu.
Selecting the current project in the menu opens its board. The opened menu shows
Needs attention and Working counts beside every active project, including zeros,
matching the sidebar. Counts appear once project data loads and refresh when the
menu opens; breadcrumbs show only the project name. On phones, names stay
expanded when they fit and use initials when space is limited. The following
breadcrumb identifies the section.

The home page restores the saved project only while it appears in the active
project list; otherwise it opens the first active project. A missing project
provides **Go to projects** to choose another repository.

With no projects, onboarding uses the full page without an empty sidebar.
Desktop onboarding starts with **Local Path**; the browser starts with **GitHub
URL**. Both sources remain available, and a **New** tab creates a repository
from a project name (see below).

### Creating a new project

**New** asks for a project name and previews the folder it will create inside
the default directory from [Settings](admin-settings.md#new-projects); Advanced
sets another parent directory for one project. The folder must be absent or
empty. The app runs `git init` on `main`, makes one empty commit and opens the
project. The **Create a private repository on GitHub** box is checked when `gh`
is signed in: the repository is created under your personal account and the
commit is pushed. Visibility can be changed to Public beside it. When `gh` is
missing or signed out the box is unchecked and disabled, with a way to sign in.
A failed GitHub step still creates the project, with a notice and a **Publish to
GitHub** action; if the repository was created but its first push failed, that
action finishes the push. If the project cannot be created after the GitHub
repository exists, the form keeps a banner linking to the repository, which is
not deleted; clone it from the GitHub URL tab to continue.

## The Chief of Staff project

The **Chief of Staff** is a built-in project that exists from first launch. It
appears first in the project menu, on the Projects page and wherever projects
are switched, marked with a briefcase icon. It has its own private repository in
the app's data folder, so it cannot be archived and its repository path cannot
be changed.

It works like any other project for conversations: **New workspace** on its
board starts a workspace with its own chats, and several can run at once. Each
workspace begins with a fresh context. The Chief of Staff sees workspaces across
your projects and proposes archiving finished ones, which you confirm; later it
will report on activity.

Controls that need a code repository are hidden here: its Todo column lists no
issues and only starts workspaces, and the sidebar has no Todo group; Create PR
and the PR chip, the dev server setup button, the GitHub branch link, and the
startup script and issue-tracking settings, which show a "Built-in project"
note. Onboarding still asks for your first project when only the Chief of Staff
exists.

## Phone navigation

Every page uses two header rows on phones: the sidebar menu and path or page
title first, then status and action controls. Workspace headers put project and
family navigation beside the workspace name in the first row, keeping the
content height stable between pages. `e2e/workspace-header.spec.ts` checks the
layout.

On the Kanban board, Search and the new-workspace button (label **New**,
accessible name **New workspace**) live in a toolbar in the main pane, with
visible labels and room for touch targets. In narrow message composers, Options
and Usage keep their icons while hiding their labels and percentage; usage
details remain available in the popover.

On narrow Automations panels, the automation list and editor share one vertical
scroll surface. Selecting an automation brings its editor into view; wide panels
retain independent list and editor scrolling.

## Recover missing workspace PR links

Use the trusted-local Workspace PR recovery API to preview links from saved
Claude parent and native subagent sessions. This is useful when a session opened
a pull request on a different branch and its workspace never recorded the URL.
Preview reads provider history and GitHub metadata. It does not attach PRs.

Set `ff_api` to your local Factory Factory backend URL, including its port.
Write a `scope.json` file with the workspace IDs and time range to inspect:

```json
{
  "workspaceIds": ["workspace-id"],
  "from": "2026-12-01T00:00:00Z",
  "to": "2026-12-03T00:00:00Z",
  "candidateLimit": 50
}
```

The range may span up to seven days. Narrow the scope if the preview reports
truncation or incomplete history. An `ambiguous` row is for inspection only. The
preview also shows existing and explicitly detached links.

```sh
curl --fail-with-body --get "$ff_api/api/trpc/workspacePrRecovery.preview" \
  --data-urlencode "input=$(jq -c '{json: .}' scope.json)" \
  > preview.json
jq '.result.data.json' preview.json
```

For each `eligible` row you want to attach, copy its `workspaceId`, `repo`,
`number` and `evidenceId` into a JSON array in `selected.json`. Apply with the
same scope used for preview:

```sh
jq -c --slurpfile selected selected.json '. + {selected: $selected[0]} | {json: .}' scope.json |
  curl --fail-with-body "$ff_api/api/trpc/workspacePrRecovery.applySelected" \
    --header 'Content-Type: application/json' --data-binary @-
```

Apply checks the evidence again before attaching. Re-run preview if it reports
`evidence_unavailable`. Explicitly detached links stay detached. New links
appear in the workspace PR menu, with the latest details after GitHub sync.
