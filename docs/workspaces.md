# Workspaces: Glossary and Progression Model

The [glossary](#glossary) is current. Everything after it is the
[historical progression model](#historical-progression-model).

## Glossary

UI labels use these terms. Code identifiers, APIs and database fields keep their
existing names, shown in parentheses where they differ.

- **Project**: a repository Factory Factory manages. Each project has one board.
- **Board**: the project's landing page (`/projects/:slug/workspaces`), with
  Todo, Working, Waiting and Done columns. Open it from **Board** in the sidebar
  or the current project in the header menu. The sidebar lists the same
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
Working and Waiting counts beside every active project, including zeros,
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

## Phone navigation

Every page uses two header rows on phones: the sidebar menu and path or page
title first, then status and action controls. Workspace headers put project and
family navigation beside the workspace name in the first row, keeping the
content height stable between pages. `e2e/workspace-header.spec.ts` checks the
layout.

On the Kanban board, Search and **New workspace** live in a toolbar in the main
pane, with visible labels and room for touch targets. In narrow message
composers, Options and Usage keep their icons while hiding their labels and
percentage; usage details remain available in the popover.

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

## Historical progression model

> **Historical workspace progression model.** The Ratchet fixer workflow and
> related PR state described here have been replaced by PR monitoring. Use
> [workspace capsule](../src/backend/services/workspace/AGENTS.md) and
> [PR monitoring](../src/backend/orchestration/pull-requests/AGENTS.md) for
> current behavior. The sections below describe earlier behavior and may refer
> to renamed or removed APIs and tests.

This document defines the workspace lifecycle, Kanban ownership, and PR Ratchet
model.

Goals:

- one clear mental model for workspace progression;
- one canonical derivation for `WORKING`, `WAITING`, and `DONE`;
- distinct signals for live session activity and background PR/Ratchet activity;
- explicit handling for human-attention states, exhausted retries, and archive
  behavior.

## Terms

- `workspace.status`: provisioning lifecycle (`NEW`, `PROVISIONING`, `READY`,
  `FAILED`, `ARCHIVING`, `ARCHIVED`).
- `prState`: high-level pull-request state (`NONE`, `DRAFT`, `OPEN`,
  `CHANGES_REQUESTED`, `APPROVED`, `MERGED`, `CLOSED`).
- `prCiStatus`: cached CI snapshot (`UNKNOWN`, `PENDING`, `SUCCESS`, `FAILURE`).
- `ratchetEnabled`: workspace-level toggle for automated PR progression.
- `ratchetState`: projection of the PR observation, never stored (`IDLE`,
  `CI_RUNNING`, `CI_FAILED`, `MERGE_CONFLICT`, `REVIEW_PENDING`, `READY`,
  `MERGED`). See "Where Ratchet State Lives".
- `flowPhase`: derived PR/Ratchet phase (`NO_PR`, `CI_WAIT`, `RATCHET_VERIFY`,
  `RATCHET_FIXING`, `READY`, `MERGED`).
- `ciObservation`: interpretation of the cached CI snapshot:
  - `NOT_FETCHED`: `prCiStatus` is `UNKNOWN` — checks have not been read for
    this PR yet;
  - `CHECKS_PENDING`, `CHECKS_FAILED`, `CHECKS_PASSED` for `prCiStatus`
    `PENDING`/`FAILURE`/`SUCCESS`, or `CHECKS_UNKNOWN` for any other value;
  - `NO_CHECKS` is a member of the type but is not currently produced by the
    derivation — it used to mean "an old enough snapshot reports no checks",
    gated by a wall-clock grace period that distinguished it from `NOT_FETCHED`.
    That grace period was removed, so `UNKNOWN` now always reads as
    `NOT_FETCHED`.
- `isWorking`: live agent-session activity only. PR/CI/Ratchet progress does not
  set this field; that background ownership is represented by `flowPhase`,
  `ciObservation`, `hasMergeConflict`, and `dispatchStalled` when deriving
  `statusReason` (and, through it, the Kanban column).
- `statusReason`: derived user-facing reason such as `Needs permission`,
  `Waiting for CI`, `No session started`, or `Fixing review comments`.

## Sources of Truth

PR/Ratchet flow is derived in:

- `src/backend/services/workspace/service/state/flow-state.ts`

The user-facing `statusReason` (next-action ownership) is derived in:

- `src/shared/workspace-status-reason.ts`

The Kanban column is a pure projection of `statusReason.code`, not an
independent derivation, in:

- `src/shared/kanban-column-projection.ts`

The derived outputs are assembled and projected by:

- `src/backend/lib/workspace-derived-state.ts`;
- `src/backend/services/workspace/service/query/workspace-query.service.ts`;
- `src/backend/trpc/workspace.trpc.ts`.

The service-level `isWorking` output remains session-only even when the
resulting Kanban column is `WORKING` because CI or Ratchet automation owns the
next action.

## Lifecycle State Machine

Workspace provisioning transitions are enforced by
`src/backend/services/workspace/service/lifecycle/state-machine.service.ts`:

- `NEW -> PROVISIONING`;
- `PROVISIONING -> READY | FAILED`;
- `READY -> ARCHIVING | PROVISIONING`;
- `FAILED -> PROVISIONING | NEW | ARCHIVING`;
- `ARCHIVING -> READY | FAILED | ARCHIVED`;
- `ARCHIVED` is terminal.

Invalid transitions throw `WorkspaceStateMachineError`.

## PR and Ratchet Progression

The Ratchet capsule's monitor loop uses the shared
`SERVICE_INTERVAL_MS.ratchetPoll` interval of two minutes. It evaluates `READY`,
Ratchet-enabled workspaces with PRs, refreshes their Ratchet state from live
GitHub data, and dispatches fixer sessions when the decision policy requires
one.

The PR scheduler in
`src/backend/orchestration/pull-requests/scheduler.service.ts` uses
`SERVICE_INTERVAL_MS.schedulerPrSync` to sync stale PR snapshots and discover
new PRs every three minutes. Page-load `syncPRStatus` calls and these periodic
syncs converge cached PR state; see
[terminal PR polling](decisions/2026-11-13-terminal-pr-polling-backoff.md) for
how background polling paces merged and closed PRs.

Enabling Ratchet through `workspace.toggleRatcheting` also starts a background
`ratchetService.checkWorkspaceById(...)` evaluation so the workspace does not
have to wait for the next two-minute monitor cycle.

## Kanban as Next-Action Ownership

The column is no longer derived independently from the label.
`deriveWorkspaceStatusReason` (`src/shared/workspace-status-reason.ts`) computes
a single `WorkspaceStatusReason` — the `code` the label renders — and
`kanbanColumnForStatusReason` (`src/shared/kanban-column-projection.ts`) looks
the column up from that same `code` through
`KANBAN_COLUMN_BY_STATUS_REASON_CODE`, a total
`Record<WorkspaceStatusReasonCode, KanbanColumn | null>`. Because the map is
total, a new reason code with no column mapping is a compile error rather than a
silent `WAITING`.

`deriveWorkspaceStatusReason` accepts:

- `lifecycle`, `hasHadSessions`;
- `isWorking`, `isSessionStarting`;
- `pendingRequestType`, `hasSessionRuntimeError`;
- `flowPhase`, `ciObservation`, `prState`, `prCiStatus`, `ratchetState`;
- `ratchetEnabled`, `hasMergeConflict`, `dispatchStalled`;
- `mode`, `autoIterationStatus`;
- `hasBackgroundProcesses`: a session summary's `backgroundTaskCount` (agent
  background tasks, shells included) or a `STARTING`/`RUNNING`/`STOPPING`
  `runScriptStatus` (`hasWorkspaceBackgroundProcesses`).

Only a merged or closed PR reads `hasBackgroundProcesses`; before that the dev
server and agent shells do not change the reason, so they cannot mask it.
`ratchetDispatchOutcome`/`ratchetDispatchRetryCount` are not read directly;
`dispatchStalled` subsumes the retry-exhaustion check below.

The reason is the first non-null result of these functions, tried in order:

| Order | Function                     | Produces                                                                                                            |
| ----- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 1     | `deriveArchiveReason`        | `ARCHIVING`/`ARCHIVED` (column `null`, off the board)                                                               |
| 2     | `derivePendingRequestReason` | `NEEDS_PERMISSION`/`NEEDS_PLAN_APPROVAL`/`NEEDS_ANSWER` (`WAITING`)                                                 |
| 3     | `deriveTerminalPrReason`     | `MERGED` (`DONE`), `PR_CLOSED` (`DONE`), or `BACKGROUND_PROCESSES_RUNNING` (`WAITING`)                              |
| 4     | `deriveSessionErrorReason`   | `SESSION_ERROR` (`WAITING`)                                                                                         |
| 5     | `deriveLifecycleReason`      | `WAITING_FOR_SETUP`/`SETTING_UP` (`WORKING`) or `SETUP_FAILED` (`WAITING`)                                          |
| 6     | `deriveActiveReason`         | `AGENT_WORKING`/`STARTING_SESSION` (`WORKING`)                                                                      |
| 7     | `deriveMonitoringReason`     | `PR_RECIPIENT_REQUIRED`/`PR_DELIVERY_ERROR`/`PR_UPDATES_PAUSED`/`PR_UPDATE_QUEUED` (`WAITING`)                      |
| 8     | `deriveRatchetTroubleReason` | `PR_DELIVERY_ERROR`/`MERGE_CONFLICT` (`WAITING`)                                                                    |
| 9     | `derivePrFlowReason`         | `WAITING_FOR_CI` (`WORKING`), or `PR_NEEDS_ATTENTION`/`CHECKING_PR`/`READY_TO_MERGE`/`READY_FOR_REVIEW` (`WAITING`) |
| 10    | `deriveIdleReason`           | `NO_SESSION_STARTED`/`READY_FOR_NEXT_PROMPT` (`WAITING`, exhaustive fallback)                                       |

A pending request (2) outranks a terminal PR (3): an agent still waiting on the
user keeps the card in Waiting instead of Done. While no session is working or
starting, terminal PR state (3) outranks a session error (4), a FAILED lifecycle
and everything below it; a working or starting session skips (3) and reads its
own reason from (4) onward. An idle merged or closed PR whose workspace still
runs agent background tasks or a dev server reads `BACKGROUND_PROCESSES_RUNNING`
in Waiting, because the user still owns stopping them; it reads `MERGED` or
`PR_CLOSED` once they end
([why](decisions/2026-12-08-merged-workspaces-with-live-work-stay-in-waiting.md)).
Archive state (1) outranks everything, including a terminal PR — an archiving
workspace with a merged PR still reads as `ARCHIVING`, not `MERGED`.

`deriveRatchetTroubleReason` (8) is where the old per-read exhausted-retry rule
now lives, as persisted state rather than a recomputation: `dispatchStalled` on
the PR's `WorkspacePRRatchet` row is set when a settled dispatch achieved
nothing for an unchanged snapshot key, or when a `DIED` fixer exhausts its
retries, and cleared by `resetSettledDispatch` (a PR aggregate change) or
`disable`. While it is set, Ratchet-enabled workspaces report
`PR_DELIVERY_ERROR` (`WAITING`) instead of whatever the CI/review flow would
otherwise select. A live merge conflict reports `MERGE_CONFLICT` (`WAITING`)
through the same function ahead of the flow check. Neither applies without a PR.

Archiving and archived workspaces derive a `null` column, which keeps them off
the active board. The column is never persisted: `kanbanColumnForStatusReason`
runs on every read against the same `statusReason` the label uses, so the board,
the sidebar, the snapshot stream, and the child-workspace panel cannot disagree
about it — the label and the column used to be derived independently and could.

There is also one project-scoped read behind it. `workspace.listForProject`
returns every live workspace in a project with its derived state, and the board
and the sidebar select what they render from that single list — the board
dropping rows whose column is `null`. Actions on several workspaces, such as
Archive All and the board's selection mode, send the IDs the user confirmed to
`workspace.archiveMany` rather than asking the server to re-derive a column, so
the server never archives a workspace the confirmation did not count.

## Where the PR Cache Lives

Everything the app knows about a workspace's pull requests lives in a
`WorkspacePR` collection — one row per attached PR — rather than columns on
`Workspace`. Each row stores `url`, `number`, head/base branches, `state`,
`reviewState`, `ciStatus`, `hasMergeConflict`, `syncedAt`, `ciFailedAt`,
`ciLastNotifiedAt`, and the `reviewLast*` cursors. `workspace-pr.accessor.ts` is
the only writer.

The split says something the old layout hid: this is a cache, not a source of
truth. Every field is a copy of GitHub state or a cursor into it — except
`ciLastNotifiedAt`, application-owned bookkeeping for CI-failure notifications —
and losing the whole row costs one refresh. Sitting beside the workspace's own
durable identity, that was invisible.

PR discovery scheduling lives on a separate per-workspace `WorkspacePRDiscovery`
row, created with the workspace, because discovery claims its backoff before any
PR exists; `WorkspacePR` rows are added when PRs attach and tombstoned (via
`detachedAt`) on detach.

Reads flatten the row back onto the workspace under the old `pr*` names, so
derived state, the snapshot stream and the client see the shape they always did
for the active PR; the snapshot wire also carries the `prs` collection and an
aggregate `prSummary`. `syncedAt` is the one rename: on `Workspace` it was
`prUpdatedAt`, which read as GitHub's PR `updated_at` but always held the
caller's own observation time.

Two consequences worth knowing:

- **Discovery polling no longer counts as workspace activity.** Claiming a
  discovery attempt used to write a `Workspace` column, which bumped `updatedAt`
  and floated PR-less workspaces to the top of any `updatedAt`-ordered list on
  every poll. The claim now writes only its own row (`WorkspacePRDiscovery`).
  The compare-and-swap is unaffected — the retry count still moves — and the
  guards on `status`, `branchName` and `updatedAt` are relation filters.
- **Three composite indexes are gone.** `[status, prUrl]`,
  `[status, prUrl, prDiscoveryNextCheckAt]` and `[status, prUpdatedAt]` cannot
  span tables. The PR-sync and PR-discovery queries are now joins, filtering
  `status` on `Workspace` and the rest against indexes on `WorkspacePR` and
  `WorkspacePRDiscovery`.

## Where Ratchet State Lives

Nowhere: `ratchetState` is not stored. It is a pure function of the PR
observation, computed by `deriveRatchetState`
(`src/shared/core/ratchet-state.ts`) from `ratchetEnabled` plus four
`WorkspacePR` columns — `state`, `ciStatus`, `reviewState` and
`hasMergeConflict`. The projection happens at the accessor boundary that already
flattens the side tables, so every read that used to get a column gets a
computed value under the same name, and no write can put the two out of step.

What that replaced:

- **A 127-line transition table** (`ratchet-state-machine.ts`) that permitted
  all 49 of its 49 state pairs. `isValidRatchetTransition` could not return
  false and `assertValidRatchetTransition` could not throw. Its own header
  called it "a tripwire for future refactors rather than restricting today's
  graph"; it was documentation, and it is gone along with its 89-line test.
- **A compare-and-swap on `state`**, which existed to keep the `fromState` on
  `RATCHET_STATE_CHANGED` accurate. No consumer of that event reads `fromState`
  or `toState` — the handler only asks for an authoritative re-projection. The
  CAS on `enabled` survives, because "was ratcheting disabled while this check
  ran" is a real question; the state half is gone, and with it the `superseded`
  branch in `finishRatchetCheck`.
- **Two settling writes.** Disabling a workspace, and `markPrClosed` with its
  three-attempt CAS retry loop, both existed to force `state` to `IDLE`. A
  disabled workspace and a closed PR both derive to `IDLE`, so the toggle and
  the PR sync are now the whole transition — and the window in which
  `ratchetState` disagreed with `ratchetEnabled` is closed by construction.

**One column was added, not just removed.** `WorkspacePR.hasMergeConflict`
(GitHub's `mergeStateStatus == DIRTY`) was observed on every ratchet fetch but
never persisted: the ratchet folded it into `RatchetState.MERGE_CONFLICT` and
stored that. So the trade is one derived enum column for one observed boolean.

The migration backfills it from `state = 'MERGE_CONFLICT'`, which under-reports:
a failing build outranked a conflict in the derivation, so a PR with both was
stored as `CI_FAILED` and migrates as clean. That is accepted rather than
patched. The dispatch snapshot key carries a conflict too (`|merge:conflict`)
but it records whenever the last fixer was dispatched, not the last observation,
so it cannot distinguish a live conflict from one resolved after its dispatch.
While CI is failing the derivation returns `CI_FAILED` and never reads the flag,
and a ratchet check that turns CI green writes the true flag in the same
statement — but the PR-sync poller writes `ciStatus` without touching
`hasMergeConflict`, so if it observed green first the derivation would report
`READY` for a PR GitHub still calls `DIRTY`.

So the migration nulls `lastCheckedAt` on exactly those rows — open PRs whose
ratchet state was `CI_FAILED`, the only state that could mask a conflict. The
ratchet poll orders by `lastCheckedAt` ascending and SQLite sorts NULLs first,
so they are re-observed on the first cycle after the migration and the flag is
established from a live fetch rather than guessed at. Over-reporting would be
visible — a spurious conflict badge, and a conflict fixer dispatched against a
clean PR — which is why no value is inferred.

**The ratchet check persists the whole observation, not just CI.** This is the
part that makes the projection sound: `ratchetState` is read from the cache, so
anything a check saw and kept to itself is something no later read can derive.
That used not to matter — the check wrote its conclusion straight into a `state`
column, so a merge or a new changes-requested review reached the app even while
the cache lagged the PR-sync poller. `recordPrObservation` now writes `prState`,
`prReviewState`, `prCiStatus` and `hasMergeConflict` together. The github
capsule's PR observation service folds draft status and review decisions into
`observation.prState`, which `acceptMonitoredObservation` persists to
`WorkspacePR.state`. The write is guarded on the PR identity the observation was
fetched for: the aggregate compare-and-swap reads its guard inside the write
transaction, so it catches a racing write but not a workspace re-pointed at a
new PR while the check was off fetching — and a stale `MERGED` stamped onto a
fresh PR would drop it out of the ratchet poll set. The guard keys on the PR
URL, with the number checked only when the cache has populated one — so a
re-point that swaps the URL is caught even if the new number is still unknown,
and even if a failed re-point left the old number cached. A null cached number
is still treated as "not known yet" for the number check, since discovery
attaches a url without a number; the URL check still applies.

`recordPrObservation` also publishes `PR_SNAPSHOT_UPDATED` for every applied
write, the same event the PR-sync poller publishes — otherwise a merge the
ratchet saw first would reach the database and stop there, leaving the client on
`OPEN` and the linked Linear issue uncompleted until the poller came round.
`PR_DISPATCH_INVALIDATED` is gone: it had one emitter and one handler and fired
only when a settled dispatch was reset, which is now carried as
`ratchetDispatchChanged` on the snapshot event. The conflict flag also joins the
aggregate change detector and its compare-and-swap guard, so a conflict
appearing or clearing invalidates a settled dispatch like any other aggregate
field and the two writers cannot race.

**Behaviour changes worth knowing:**

- A PR snapshot update now always triggers an authoritative ratchet projection,
  where it used to do so only when the dispatch record moved. That is what stops
  a snapshot showing `prState: MERGED` next to a `ratchetState` left over from
  the previous ratchet poll.
- The ratchet poll set reads both closed and merged off `WorkspacePR.state`. It
  used to ask two tables — `pr.state != CLOSED` and `ratchet.state != MERGED` —
  for the same fact.

What is shared across PRs lives on `WorkspaceRatchet`: the workspace toggle
(`enabled`), the check time, and one active fixer slot (`activePrId`,
`activeSessionId`). The per-PR dispatch tuple — snapshot key, outcome, retry
count, `dispatchStalled` — lives on `WorkspacePRRatchet` rows, one per attached
PR. `workspace-ratchet.accessor.ts` writes the shared row and
`workspace-pr-ratchet.accessor.ts` the per-PR rows, both enforced by the
owned-side-table rule in `check-single-writer`. `enabled` stays next to the
active slot because every conditional ratchet write guards on it in the same
statement it writes.

Reads flatten the shared row back onto the workspace under the old `ratchet*`
names (`enabled`, `lastCheckedAt`, `activeSessionId`, `activePrId`). When
exactly one PR is attached, its per-PR dispatch fields flatten under the
`ratchetDispatch*` names; with multiple PRs, `prSummary` supplies aggregate
state rather than projecting the active fixer's dispatch fields, so derived
state, the snapshot stream and the client see the shape they always did.
`dispatchSnapshotKey` is the one rename: on `Workspace` it was
`ratchetLastCiRunId`, whose schema comment described it as a misnomer kept to
avoid a migration. It holds the full dispatch snapshot key — PR number, CI
signature, review activity, merge conflict — not a CI run id.

`WorkspaceRatchet` is created with every workspace, so no workspace can exist
that its row-guarded writes would silently skip; `WorkspacePRRatchet` is created
with each `WorkspacePR`. Backups export the per-PR collection and dispatch
histories at `schemaVersion: 5`; version 4 imports normalize into that shape.

## Cached and Live State Propagation

Persisted snapshot entries include `ratchetDispatchStalled`, so reconciliation
and snapshot-derived Kanban state read the same exhausted-dispatch conclusion as
full workspace queries rather than recomputing it. `ratchetDispatchOutcome` and
`ratchetDispatchRetryCount` are also on the snapshot entry, but only for the
detail view's dispatch history — the column projection reads `dispatchStalled`
directly and does not derive exhaustion from them.

Ratchet dispatch changes publish `ratchet_dispatch_changed` as an invalidation
after successful dispatch-record mutations. PR resets and Ratchet toggles use
the same invalidation model. The event collector serializes and coalesces those
invalidations per workspace, re-reads the authoritative Ratchet fields from the
database, and reruns the projection when another mutation lands during a read.
This prevents a delayed older callback from overwriting a newer dispatch or
reset. Direct Ratchet CI observations use the same aggregate-change reset and
full dispatch-tuple compare-and-swap as scheduled PR snapshots, so `FAILURE` to
`PENDING` clears exhausted ownership without overwriting a concurrent `RUNNING`
fixer. Fresh `prCiStatus` observations still travel directly on Ratchet state
events, while `ratchetState` is always re-read authoritatively — which, now that
it is derived, means recomputed from the PR row rather than re-read from a
column. Projection reads retry transient failures with bounded backoff and are
cancelled on collector stop or reconfiguration.

Durable cached-column refreshes serialize their complete read/derive/write
operation per workspace and retry transient failures. Their final write is
conditional on the lifecycle and ownership tuple that was read; a lifecycle or
Ratchet race causes a fresh derivation instead of a stale write, preserving
archived columns. Event-collector timestamps are strictly monotonic so later
same-millisecond updates cannot be rejected as stale by the snapshot store. The
collector owns and removes every domain listener and cancels pending
projection/coalescer work on stop or reconfiguration. Session activity remains a
live overlay and is the only source of the public `isWorking` flag.

## Ratchet Animation

The Ratchet button animates only when `flowPhase === 'CI_WAIT'` and Ratchet is
enabled. Push interceptors and other utility animation triggers are not part of
the current model.

## Invariants

1. Archive state is handled before every visible Kanban column, including a
   terminal PR: an archiving workspace with a merged PR still reads as
   `ARCHIVING`, not `MERGED`.
2. A pending request wins over terminal PR state. Terminal PR state wins over a
   session error and automation-owned states, and reads
   `BACKGROUND_PROCESSES_RUNNING` (Waiting) while agent background tasks or a
   dev server still run.
3. Human-attention state (a pending request or a session runtime error) wins
   over active session, Ratchet-stalled, and flow state.
   Ratchet-stalled/merge-conflict state is checked after active session and
   auto-iteration ownership but before PR/CI flow state, so a live session still
   reads as `AGENT_WORKING` even while `dispatchStalled` is set.
4. `isWorking` reports session activity only; Kanban `WORKING` may instead be
   owned by setup, CI, or Ratchet automation.
5. `CIStatus.UNKNOWN` maps directly to the `NOT_FETCHED` `ciObservation`. The
   wall-clock grace period that used to precede `NO_CHECKS` was removed.
6. Enabling Ratchet triggers an immediate background evaluation.
7. The Kanban column is a total-map lookup on `statusReason.code`
   (`KANBAN_COLUMN_BY_STATUS_REASON_CODE`); it cannot diverge from the label
   because both come from the same `statusReason`, and an unmapped reason code
   is a compile error.

## Testing Coverage

Key tests are located at:

- PR/Ratchet flow derivation:
  `src/backend/services/workspace/service/state/flow-state.test.ts`;
- next-action ownership (`statusReason`):
  `src/shared/workspace-status-reason.test.ts`;
- the Kanban column projection, including a check that every status-reason code
  resolves: `src/shared/kanban-column-projection.test.ts`;
- lifecycle transitions and lifecycle-driven cache updates:
  `src/backend/services/workspace/service/lifecycle/state-machine.service.test.ts`;
- query projections:
  `src/backend/services/workspace/service/query/workspace-query.service.test.ts`;
- Ratchet visual-state helpers:
  `src/client/features/workspace/ratchet-state.test.ts`;
- snapshot propagation and reconciliation:
  `src/backend/services/workspace/service/snapshot/workspace-snapshot-store.service.test.ts`
  and
  `src/backend/orchestration/snapshots/snapshot-reconciliation.orchestrator.test.ts`;
- live event propagation:
  `src/backend/orchestration/snapshots/event-collector.orchestrator.test.ts`.
