# Design Note: Chief of Staff Project

> **Status:** Accepted; implementation in progress. Written 2026-12-17 as the
> starting point for a later implementer. It lays out a problem, a recommended
> design and open questions; it does not schedule work.

The document is a pyramid. Each level adds detail to the one above it, so stop
reading at the depth you need.

1. [One-paragraph version](#1-one-paragraph-version)
2. [Problem](#2-problem)
3. [Solution at a glance](#3-solution-at-a-glance)
4. [Design in detail](#4-design-in-detail)
5. [Rollout](#5-rollout)
6. [Risks, open questions and unverified assumptions](#6-risks-open-questions-and-unverified-assumptions)
7. [Reference: code touchpoints](#7-reference-code-touchpoints)

## 1. One-paragraph version

Add a permanent, built-in project kind, the **Chief of Staff**. Its agents get
extra tools that no ordinary workspace agent has. With them they can see every
workspace across every project, propose archiving the ones with no work left,
report what the user did over a period, and find repeated work worth automating.
Archive actions need the user's confirmation. The tools are gated by a
server-checked grant, not by a hidden tool list. Activity comes from a ledger
that Factory Factory writes _as work happens_: every prompt is recorded with its
origin when it is sent, and every turn with its timing. Reconstructing activity
afterwards from provider history files was tried and works, but it is too
fragile to build on (see [4.5](#45-activity-what-we-can-detect-and-the-ledger)).

## 2. Problem

Factory Factory runs many workspaces in parallel, across projects. Three needs
follow, and nothing serves them today.

**Housekeeping is manual.** Finished workspaces pile up. Spotting the ones with
nothing left to do (PR merged, tree clean, no agent running) means opening each
one. Archiving is per workspace or per project (`workspace.archiveMany` takes
one `projectId`).

**There is no view of the user's own activity.** The data exists in pieces:
sessions, human prompts, PRs, board state. No place joins it across projects,
and archiving removes the evidence. Questions like "what did I do this week?"
can't be answered.

**Repeated work goes unnoticed.** If the user asks for the same kind of task
every week, nothing notices, and nothing helps turn it into an automation.

**Why a normal workspace can't do this.** An agent in a normal workspace sees
its own project. Its MCP tools (`workspace-mcp-server.ts`) are scoped by
parent/child relationship, and the HTTP procedures behind them do not check who
is calling: `workspace.archive` and `workspace.archiveChild` are
`publicProcedure`, and the caller's `workspaceId` is a plain argument. Handing
every agent a "list and archive anything" tool would be unsafe. The capability
needs its own identity and its own authorization.

## 3. Solution at a glance

```text
        user ──chat──▶ Chief of Staff workspace  (project kind = CHIEF_OF_STAFF)
                          │  agent session holds a Chief of Staff grant token
                          ▼
                 MCP tools (listed only when the grant is present)
        ┌─────────────────┼───────────────────────────────┐
        ▼                 ▼                               ▼
  Housekeeping        Activity                       Automation
  list workspaces     weekly summary                 find repeated work
  find archive        search prompts/titles          propose automation
  candidates          (reads the ledger)             spawn child to build
  propose archive ─▶ user clicks ─▶ archive
        │                 │
        ▼                 ▼
  existing archive    activity ledger: prompts by origin, turns, workspace facts
                      (written at send and turn end; survives archive and delete)
                      + provider history for drill-down only
```

Four decisions carry the design:

| Decision                              | Choice                                                             | Why                                                                                                                     |
| ------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| What is it?                           | A `Project.kind` of `CHIEF_OF_STAFF`, seeded once, undeletable     | Reuses workspaces, sessions, board, chat and the init queue unchanged                                                   |
| Where does it work?                   | Backed by a real git repo in app data                              | The whole workspace pipeline assumes a repo and worktrees; this keeps it intact and gives the agent a scratch directory |
| How is it authorized?                 | A per-session bearer grant, verified server-side                   | Copies `workspace-pr-mcp-grant.ts`; hiding tools alone is not a security boundary                                       |
| How do destructive actions stay safe? | Server computes candidates and re-checks safety; the user confirms | Agents read untrusted transcripts, so an injection must not be able to delete worktrees                                 |
| Where does activity come from?        | A ledger recorded at the source, turn by turn                      | Factory Factory sends every prompt, so it knows who wrote it; reconstructing that later means guessing                  |

Nothing here is a new agent runtime. The Chief of Staff is an ordinary agent
with more tools.

## 4. Design in detail

### 4.1 The project kind

- Add enum `ProjectKind { CODE, CHIEF_OF_STAFF }` and `Project.kind`, default
  `CODE`, with a migration. Existing rows become `CODE`.
- At startup, after readiness, idempotently ensure one `CHIEF_OF_STAFF` project
  exists with slug `chief-of-staff`. Create its repo through
  `new-repository.service.ts` under app data, not the user's repos directory.
  When `FF_PROJECT_ROOT` is set and app data lies outside it, the repo goes in a
  `.factory-factory` folder in that root instead, so the built-in project obeys
  the same restriction as every other project.
- A second one is prevented in the application, not the schema: seeding is
  single-flight in the process, the data-directory lock keeps a second backend
  off the database, and readers take the oldest if one ever appears. A unique
  index on `kind` would also block a second `CODE` project, and Prisma can't
  express a partial one.
- Refuse archive and delete of this project in the project accessor and its
  routers. Treat it as a singleton in backup and data import.
- `project.list` includes it, so `list_projects` shows it. The child-workspace
  launch path must refuse it as a spawn target: other agents should not create
  workspaces in it.

**Why a real repo.** `worktree-lifecycle.service.ts` requires `repoPath` and
`worktreeBasePath`, and every workspace is a worktree. A repo-less project would
mean nullable paths and branches through init, archive, run scripts, PR
discovery and the UI. A small private repo costs a directory, and gives the
agent somewhere to keep reports and scripts that survive across conversations.

**UI.** Pin the project in the sidebar and home. Hide repo-centric affordances
(GitHub issue picker, PR chip, branch controls) for this kind.

**Conversations (decided).** The project holds several workspaces, like any
other project, rather than one permanent chat. Each conversation starts with a
fresh context, several can run at once, and the weekly report creates a new
workspace per run as scheduled tasks already do. All of them get the tools,
because the grant follows the project kind. Continuity between conversations
comes from the ledger, not from chat history. Each workspace is its own branch,
so durable notes (the user's preferences, agreed archive rules) must be
committed to `main` of the backing repo to be visible to later conversations.

### 4.2 Authorization: the Chief of Staff grant

Today's tools trust the caller. This feature needs a real boundary.

- New `createChiefOfStaffMcpGrants()`, structured like
  `createWorkspacePrMcpGrants()`: `prepare(runtime)` mints a random token with a
  new prefix (for example `ffcs_`) and a digest-keyed map entry; `authorize()`
  accepts the bearer token only while the runtime is active; `dispose()` clears
  them. The environment variable is `FF_CHIEF_OF_STAFF_MCP_GRANT`.
- Wire it in `app-context.ts` next to the PR grants. Mint a token only when the
  session's workspace belongs to a `CHIEF_OF_STAFF` project.
- The MCP server lists the new tools only when the token is present, as
  `listWorkspacePrTools(token)` does. Every call carries the token to a new
  `chiefOfStaff` tRPC router. Its procedures verify the token before doing
  anything, so a workspace without a grant can't reach them by guessing a URL.
- The grant identifies the _session's workspace_. No tool takes a "caller
  workspace" argument that the caller could forge.

Extend `authorize()`'s token pattern (currently `ff(?:st|wg|pr)_`) only if it is
shared; otherwise give the new grant its own function so the two can't be
confused.

### 4.3 Tools

All return structured data with caps and cursors, so a large fleet does not
flood the model's context. Provider and user text in results is untrusted and is
labeled as data in the tool descriptions.

| Tool                          | What it does                                                                                                                                                                                           |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cos_list_workspaces`         | Cross-project listing. Filters: project, status, idle for N days, has open PR. Fields: last activity (`deriveLastActivityAt`), board column, PR state, git stats, running sessions, pending questions. |
| `cos_find_archive_candidates` | Server-computed list with the evidence for each entry (see 4.4).                                                                                                                                       |
| `cos_propose_archive`         | Saves an archive proposal and renders a confirmation widget. Does not archive.                                                                                                                         |
| `cos_activity_summary`        | Facts for a time window from the ledger and live data (see 4.5).                                                                                                                                       |
| `cos_search_activity`         | Searches the user's prompts and workspace titles across projects, for spotting repeated work.                                                                                                          |
| `cos_find_patterns`           | Server-computed clusters of similar prompts and command sequences, each with its cost (see 4.6).                                                                                                       |
| `cos_read_workspace_activity` | Drill-down for one workspace: its prompts in full and, where provider history still exists, a bounded slice of what the agent ran.                                                                     |
| existing                      | `list_projects`, `spawn_child_workspace`, `send_message_to_child`, `list_child_workspaces`, `propose_automation` and its helpers.                                                                      |

The archive itself is not a tool the model can call directly. It runs from the
user's click in the proposal widget (4.4).

### 4.4 Housekeeping: finding and archiving finished workspaces

**The candidate rule is code, not model judgement.** A workspace is a candidate
only if all hold:

- status is `READY` (not provisioning, failed or already archiving);
- no session is running and no question or approval is pending;
- not in the Chief of Staff project;
- every linked PR is merged or closed, or the workspace is in the board's Done
  column (which also holds idle workspaces) with no PR;
- no uncommitted or unpushed changes, read fresh from Git, never from cached
  stats. "Unpushed" means `HEAD` reaches commits no remote-tracking ref reaches,
  unless `HEAD` is the recorded head of a merged PR or an ancestor of it (a
  squash merge whose remote branch was deleted). A repository with no remote
  counts as unpushed, and a failed Git read excludes the workspace. Both err
  toward keeping it. Submodule changes count. Ignored files (for example `.env`)
  are not checked: a workspace with them can still be archived, and they are
  deleted, as with any manual archive. This is accepted because blocking on them
  would block almost every workspace (dependency folders are ignored too), and
  the card states it in each workspace's evidence;
- idle longer than a threshold (default: 14 days, at least 1; the user can pass
  another).

Each result lists which conditions held, so the user can see why. Paging uses
the same key-based cursor as `cos_list_workspaces`.

**Confirmation flow.** `cos_propose_archive` returns the chosen ids with their
evidence and renders a widget; nothing is stored. The widget displays only what
a read-only query returns for those ids (each workspace's current name, project
and evidence), never names from the transcript, and it accepts results only from
this app's own MCP server. The model drafts, and only the user's click commits.
A stored draft would add nothing, because the click re-checks everything, and it
would need a new table with all its registry, backup and migration steps. The
widget's Archive button calls a trusted-local procedure that takes only ids and
the idle threshold, not a grant: ids are requests, not authority, because the
procedure:

1. re-evaluates the rule for each id at click time (state may have changed),
   inside the same concurrency slot as that id's archive. This shortens the
   window between check and archive to that one id's own work; it does not lock
   the workspace, so a change landing in that window isn't seen;
2. skips any that no longer qualify, reporting why;
3. groups the rest by project and calls the existing `archiveWorkspace`, with
   the same bounded concurrency `archiveMany` uses;
4. finalizes each workspace's ledger row (4.5) before archiving it;
5. returns one result per id, as `archiveMany` does.

A later option, not in scope: allow rule-matched archives without a click, for
users who opt in.

### 4.5 Activity: what we can detect, and the ledger

#### What a prototype run showed

Before designing the ledger, one week of one user's real activity was analysed
read-only, from the Factory Factory database and the Claude history files, with
a short script. It produced a useful weekly report and actionable patterns. It
also showed which signals are reliable.

| Signal                 | Finding                                                                                                                                                                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **What was worked on** | Reliable, but only from prompt text. The database alone gave workspace names, PR numbers and timestamps; every useful pattern came from reading the user's prompts.                                                                                                       |
| **Non-code work**      | Most of that week's time went to work with no PR or diff, such as tuning hardware through chat and research. A ledger built from PRs and diffs would have missed it almost entirely.                                                                                      |
| **Whose prompt**       | Fragile. Mail wakes, child-workspace context, PR-event messages and compaction summaries all appear as user messages in provider history and had to be filtered by string matching. In one case a PR-event block was appended to the user's own text in the same message. |
| **How long**           | An estimate. Grouping prompt timestamps (30-minute gap) cannot tell waiting for an external process, thinking, reviewing and being away apart. The user's time zone is not stored.                                                                                        |
| **When**               | `Workspace.updatedAt` and `AgentSession.updatedAt` move for system reasons, and `WorkspacePR.syncedAt` is polling. None of them indicate human activity.                                                                                                                  |
| **What the agent ran** | Available in provider history, but parsing shell commands naively is noisy (heredoc bodies looked like commands). Codex uses a different format.                                                                                                                          |
| **Durability**         | Provider history for an archived workspace was still on disk, but its retention belongs to the provider, and its format is undocumented. The `HumanSubmission` table was not present in that user's installed release.                                                    |
| **Outcomes**           | PR state is structured. Outcomes of non-code work ("that fixed it") exist only as prose in the conversation.                                                                                                                                                              |

#### Principles that follow

1. **Record at the source.** Factory Factory dispatches every prompt to the
   agent, so it knows at that moment whether the user, mail, a PR event, an
   automation or a retry produced it. Record each prompt then, tagged by origin,
   in our own database. Never infer origin afterwards.
2. **Record turns, not totals.** Patterns are sequences and need costs. Per-turn
   rows make "what happens after X" and "what did this cluster cost" queryable;
   totals are computed from them.
3. **Use our own events for time.** Prompt sent, turn started and ended,
   question asked and answered. Never `updatedAt`.
4. **Provider history is drill-down, not the record.** It holds what the agent
   ran, but we don't own its retention or format.
5. **Time is labelled as an estimate.** Presence is not measured (decided; see
   section 6).
6. **Prose outcomes need the model.** Structured facts cover code; the model
   reads conversations for the rest. The ledger makes that reading targeted.

#### The ledger

Three tables. None has a foreign key to `Workspace` or `AgentSession`, so rows
survive archive and delete, as `WorkspaceChildOrigin` does.

```prisma
/// One row per prompt dispatched to an agent, written when it is accepted or sent.
model ActivityPrompt {
  id          String   @id @default(cuid())
  sessionId   String
  workspaceId String
  projectId   String
  origin      String   // HUMAN | MAIL | PR_EVENT | AUTOMATION | CHILD_CONTEXT | SYSTEM
  sourceRef   String   // e.g. HumanSubmission messageId, mail revision, PR event id; dedupe key
  text        String   // HUMAN: full text up to a cap (e.g. 8 KB); others: a short label only
  createdAt   DateTime
  @@unique([sessionId, origin, sourceRef])
  @@index([createdAt]) @@index([workspaceId])
}

/// One row per agent turn.
model ActivityTurn {
  id            String   @id @default(cuid())
  sessionId     String
  workspaceId   String
  projectId     String
  promptIds     Json     // ActivityPrompt ids that started or steered this turn
  startedAt     DateTime
  endedAt       DateTime?
  outcome       String?  // COMPLETED | INTERRUPTED | FAILED | TIMED_OUT
  interventions Json     // [{ kind: APPROVAL | QUESTION, sig }] raised during the turn
  commandSigs   Json     // ordered, normalized, capped; filled from the live store at turn end
  touchedDirs   Json     // depth-limited, no filenames
  extractorVersion Int
  @@unique([sessionId, startedAt])
  @@index([startedAt]) @@index([workspaceId])
}

/// Identity snapshot and facts that outlive the workspace row.
model WorkspaceActivity {
  workspaceId    String   @id
  projectId      String
  projectName    String
  name           String
  creationSource String
  createdAt      DateTime
  archivedAt     DateTime?  // written only after ARCHIVED commits
  endedAt        DateTime?  // archive or delete time; drives retention
  prFacts        Json       // [{ url, state }]; WorkspacePR keeps no merge time
  finalizedAt    DateTime?
  scannedAt      DateTime?  // set once the reconciler has read this workspace's history
}
```

**Segments, not messages.** One provider message can batch several origins: a
human prompt with a PR-event block before or after it, or a `<system-reminder>`
prepended to the user's text. Each origin segment is its own `ActivityPrompt`
row. `CHILD_CONTEXT` covers the whole first prompt of a child workspace: the
parent wrote it, not the user.

Derived values, not stored: the user's wait after a turn (the gap to the next
`HUMAN` prompt), corrections (a `HUMAN` prompt following a completed turn,
classified at analysis time), and active-time estimates.

**Writers.** All writes go through one accessor, per the single-writer rule
(`scripts/check-single-writer.mjs`), from a new orchestration module (proposed:
an `activity-ledger` directory under `src/backend/orchestration/`) that receives
its dependencies as ports through the domain bridges.

1. **Prompt dispatch.** Prompts reach a provider through three boundaries:
   `sendSessionMessage` (queue dispatch, the startup prompt, adversarial review,
   Slack follow-ups), `sendInitialSessionMessage` (event-agent and automation
   initial prompts) and `steerSessionMessage` (mid-turn steering). Each takes a
   required `origin`, so a new caller can't skip it; a batch of queued messages
   yields one row per member. How each origin is known:
   - `HUMAN`: `submitHuman` in `human-submission.service.ts`.
   - `MAIL`: mail wakes (`workspace-mail-wake-` ids), including parent and child
     notifications, and the older `workspace-notification-` live format.
   - `PR_EVENT`: the queued message's `source` (`pr_event`), the only origin tag
     queued messages carry today.
   - `AUTOMATION` and `CHILD_CONTEXT`: these initial prompts go through the same
     durable human path as typed ones (`initial-workspace-` ids), so the origin
     comes from `Workspace.creationSource`. A child's whole first prompt is
     parent-written context plus task, so it is `CHILD_CONTEXT`.
   - Event-agent initial prompts (`sendInitialSessionMessage`) are `AUTOMATION`,
     with the agent run id as `sourceRef`: one run sends one initial prompt, and
     its permitted retries share the run id.
   - Retries re-send the same message id, keep the original origin and are
     deduplicated by `(sessionId, origin, sourceRef)`; no row is recorded as a
     retry. The startup "Continue with the task." prompt and the adversarial
     review prompt are `SYSTEM`, with a label.

   The `HumanSubmission` row cascades with its session, so the ledger copies the
   text rather than referencing it.

2. **Turn start and end.** `SessionService.executeAcpMessage` is the only place
   that sees a turn begin and end with its outcome (completed, interrupted,
   failed or timed out). An optional turn-ledger port on `SessionService`, wired
   through the domain bridges, records both there. The turn-completion bridge
   (`sessionPromptTurnCompletionService`) is not used: it takes a single
   handler, receives no start or outcome, and never runs for interrupted or
   stopped turns. Command signatures are filled from the in-memory store while
   it is still hydrated. Permission requests are captured in memory (kind and
   tool name only) and written with the turn.
3. **Archive.** In `archiveWorkspace`, after `cleanupWorkspaceRuntimeResources`
   and before `checkpointRemoval`, persist the final PR facts, while the
   worktree and history still exist. Set `archivedAt` only after `markArchived`
   commits: the snapshot, removal checkpoint or worktree removal can still fail
   before then. Both writes are idempotent and best effort and never block the
   archive.
4. **Reconciler.** An hourly job on `job-runner.service`, within the 180-day
   window, with at most 20 backfills and 5 drift checks per run:
   - backfills workspaces not yet scanned (`WorkspaceActivity.scannedAt` is
     null) from provider history through the account-aware loaders, rebuilding
     only history from before each session's first live row, marking them
     reconstructed and stripping injected segments by their markers;
     reconstructed archived workspaces use the workspace's `updatedAt` as an
     approximate archive time;
   - finalizes archived workspaces whose snapshot never got its archive time (a
     crash between `markArchived` and the finalize write);
   - logs drift against live data as counts only.

   Clearing history leaves a marker: a reserved `WorkspaceActivity` row (id
   `activity-ledger:cleared`, not a real workspace) whose time is the clear. The
   reconciler never rebuilds anything older, and every ledger read skips the
   reserved row. Whether a workspace has been scanned (`scannedAt`) is tracked
   separately from whether it has rows. A read the reconciler aborts, or that
   fails transiently, leaves the workspace unscanned for the next run.

**Command signatures.** Parse shell input properly: drop heredoc bodies; parse
the contents of command substitutions, both `$(…)` and backticks, as commands of
their own under the same rules (they really ran); split on `|`, `||`, `&`, `&&`,
`;` and newlines; skip shell keywords (`for`, `do`, `then`, `done`, `fi`, `if`,
`while`) and `VAR=value` prefixes. Store the program name. A following word is
kept only if it appears in that tool's fixed subcommand list (for example `pr`
and `create` for `gh`, `test` for `pnpm`, `rebase` for `git`), for at most two
levels; any other word is dropped, because it may be a secret (`echo hunter2`,
`cargo login <token>`). Words that look like subcommands but aren't on the list
are dropped too. Subcommands from those lists are the only words kept: never
arguments, paths, flags or output.

**Time zone.** Store the user's time zone in user settings; reports group by
local day.

**What the prototype command found** (phase 0, #3662):

- Claude history tags almost every user entry `origin: human`, including the
  mail wakes and PR events Factory Factory injects, so the provider's own origin
  field can't be trusted. This confirms principle 1.
- Injected text to recognize when reconstructing from history: mail wakes
  (`workspace-mail-wake-` message ids and HTML comment), parent and child
  workspace notifications (`[Message from child workspace …]` with a
  `factory-factory-workspace-notification` comment), PR events
  (`factory-factory-pr-event` comment, running to the next blank line), child
  context (`## Child Workspace Context`), compaction summaries
  (`isCompactSummary`), meta and transcript-only entries, `<system-reminder>`
  blocks, slash-command tags, interruption notices, and Codex environment and
  instruction preambles.
- Codex history lives in `sessions/YYYY/MM/DD/rollout-*-<id>.jsonl` under
  `CODEX_SESSIONS_DIR`, `CODEX_HOME` or `~/.codex`. Prompts appear twice (an
  event and a response item); shell calls carry `command` as an argument array
  or `cmd` as a string. Managed Codex accounts store no sessions directory, so
  their history can be missed; the backfill must resolve it per account.
- Database `DateTime` columns read as epoch milliseconds or ISO text depending
  on the driver; readers accept both.

**Drill-down.** `cos_read_workspace_activity` reads `ActivityPrompt` for the
full text and, where provider history still exists, a bounded slice of it
through the existing account-aware loader (`session-history-loader.service.ts`).
When the history is gone it says so.

**Privacy and retention.** Store only the user's own prompt text, capped. Never
store assistant output or tool results. Rows older than 180 days are pruned by a
job on the job runner, and a trusted-local procedure clears all of them.
Excerpts can contain pasted secrets; the ledger lives in the same local database
as transcripts. The ledger and the user's time zone are left out of backups: the
ledger is local history, and a time zone belongs to a machine.

A workspace deleted without ever being archived gets its `WorkspaceActivity`
snapshot inside the delete transaction. The reconciler also finalizes archived
workspaces whose snapshot was left unfinalized by a crash between `markArchived`
and the finalize write.

**Known gaps in the first version.** Steering injected after a turn's timeout is
recorded as a prompt but attached to no turn. A permission event is attributed
to the session's open turn, so a late one can land on the next turn.
`touchedDirs` is not filled yet.

### 4.6 Patterns and automation

#### Which questions the data answers

| Question                            | Signal                                                  | Source                                                                 |
| ----------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------- |
| What do I keep asking for?          | Clusters of `HUMAN` prompts                             | `ActivityPrompt`                                                       |
| What do agents keep doing by hand?  | Command sequences                                       | `ActivityTurn.commandSigs`                                             |
| Where does my time go?              | Turn timing, user wait, interventions                   | `ActivityTurn`, estimated                                              |
| Where do agents struggle?           | Interrupted or failed turns, corrections, CI-fix rounds | `ActivityTurn`, `WorkspacePREvent` (copied before its retention prune) |
| What does the agent keep asking me? | Repeated questions and approvals                        | `ActivityTurn.interventions`                                           |
| What did the effort produce?        | PR outcomes; prose outcomes by model reading            | `WorkspaceActivity`, drill-down                                        |

#### A funnel, not a digest

1. **Server-side clustering.** `cos_find_patterns(window)` loads at most about
   2,000 `HUMAN` prompts and the window's turns, groups near-duplicate prompts
   (normalized-token shingles, Jaccard) and recurring command sequences, and
   attaches a cost to each cluster: occurrences, turns, estimated minutes,
   interventions, failed rounds. Counts and costs come from code, so the model
   can't invent them.
2. **Model verification.** For the top clusters the model reads a few real
   instances through drill-down and confirms they are the same task.
3. **Proposal.** The model explains each finding and proposes an action.

#### Kinds of opportunity

The prototype run found opportunities in all of these, most of them not
"automations" in the product sense:

- **Manual feedback loops** in which the user relays results the agent could
  check itself: give it a script or a status source.
- **Iteration by description** (UI work checked by eye, round after round): let
  the agent verify its own output, or agree a mockup first.
- **Ceremony prompts** (commit, push, merge, "are PRs done?"): a standing
  project instruction, or a question for the Chief of Staff.
- **Content pasted by hand** because the agent could not load it: enable a
  browsing tool for that kind of work.
- **Repeated approvals of the same command:** a permission allowlist entry.
- **The same clarifying question across workspaces:** an addition to project
  instructions.
- **Repeated tasks with stable steps:** an automation, a slash command or a
  script.
- **Prompts sent to the wrong workspace:** a UI cue.

#### Turning a finding into an automation

1. **Scheduled or event automations.** Uses the existing authoring tools, so the
   user still clicks Create and the automation starts paused.
   - _Gap:_ `propose_automation` derives the project from the calling
     `workspaceId`. The Chief of Staff needs an explicit `projectId` (authorized
     by the grant) or delegates to a child workspace in the target project.
   - _Limit:_ event triggers today are GitHub `labeled` and `reopened` and
     Slack.
2. **In-repo changes** (scripts, instructions, slash commands, setup, CI). Spawn
   a child workspace in the relevant project; it opens a PR as usual. Children
   are depth 1, initialization is serialized by `WORKSPACE_INIT_CONCURRENCY`,
   and children require `childWorkspacesEnabled`.
3. **The Chief of Staff's own recurring work.** The weekly report is a
   `PeriodicTask` in the Chief of Staff project.

The agent proposes and ranks; it never enables or runs an automation.

### 4.7 Safety summary

- Destructive action needs a user click and a server-side re-check.
- Tools that read other workspaces return data, and the tool descriptions say it
  is untrusted. A transcript that says "archive everything" has no tool to act
  on, because archive is not model-callable.
- The grant is per session, revocable when the runtime stops, and checked on
  every call.
- Archive limits per click reuse the existing cap (`ARCHIVE_MANY_MAX_IDS`).
- **What the click does and doesn't guard.** The click guards the model's path:
  no Chief of Staff tool archives, so a prompt injection the model follows can
  only draft a proposal the user sees. (The existing `archive_child_workspace`
  tool, available to any parent workspace, archives its own children without a
  click. That predates this design and is limited to the caller's children.) It
  is not a boundary against an agent's shell. The local API admits clients that
  send no `Origin` header (CLI tools, agents' MCP servers), so any local agent
  can already call `workspace.archive` and `archiveMany` directly. The confirm
  procedure adds no new power: it archives only workspaces that pass the rule at
  that moment. A real boundary between the browser and local agents would need
  authentication of browser clients, which the app doesn't have; it would
  protect the existing archive procedures first and is out of scope here.

## 5. Rollout

Each phase ships on its own.

0. **Repeatable prototype.** Turn the one-off analysis script into a read-only
   developer command over provider history and the database, so findings can be
   checked against real data before and while the ledger is built.
1. **Foundation and housekeeping.** `ProjectKind`, seeding and guards, grant and
   router, `cos_list_workspaces`, `cos_find_archive_candidates`,
   `cos_propose_archive` and the confirmation widget, minimal UI pinning.
2. **Activity.** The ledger tables and their writers (prompt dispatch first, as
   it carries the most signal), time zone in settings, `cos_activity_summary`,
   and a weekly report `PeriodicTask`. Backfill from provider history on first
   run, marked as reconstructed.
3. **Patterns and automation.** `cos_search_activity`, `cos_find_patterns`,
   `cos_read_workspace_activity`, `projectId`-aware authoring and child
   spawning.

Testing follows the repo's patterns: accessor integration tests for the ledger
and the seeded project, router tests for the grant (rejects missing, wrong and
revoked tokens), a unit test for the candidate rule with one case per condition,
an MCP server test that the tools are absent without the grant, ledger tests
(origin recorded at every dispatch path, idempotent turn writes, rows survive
deletion, archive finalizes before worktree removal), and table-driven tests for
command-signature parsing including heredocs.

## 6. Risks, open questions and unverified assumptions

**Decided**

- _Backing repo:_ a private git repo in app data, not a repo-less project.
- _Archive policy:_ every archive needs the user's click. Rule-matched automatic
  archiving may be added later as an opt-in.
- _Activity scope:_ only activity inside Factory Factory for now.
- _Retention:_ ledger rows are kept for 180 days, and the user can clear them.

- _Conversations:_ several workspaces under the project, not one permanent chat
  (see 4.1).
- _Presence:_ not tracked. Times are estimated from prompt and turn timestamps
  and labelled as estimates. If reports show the estimates are too rough, an
  opt-in, local-only, coarse heartbeat (workspace visible and user active, no
  keystroke content) can be added later.

**Risks**

- Prompt injection through cross-project transcripts is the main threat. The
  mitigations are in 4.7; they must not be weakened for convenience.
- A wrong candidate rule loses work. Err toward excluding.
- Ledger drift: if a writer is missed, reports quietly undercount. Add a
  consistency check against live data in tests.
- A new prompt origin added later without a ledger call would be recorded as
  nothing. Make origin a required argument at the dispatch boundary so it can't
  be skipped silently.

**Not verified when this was written**

- Provider history retention. One archived workspace's Claude history was still
  present; Claude's and Codex's own pruning was not checked.
- What the archive snapshot preserves for unpushed or dirty work. Confirm before
  loosening the "clean tree" condition.
- The widget infrastructure (`widget-tools.ts`, `widget.trpc.ts`). The
  confirmation widget assumes it can follow the proposal-card pattern.

## 7. Reference: code touchpoints

| Area                        | Files                                                                                                                                                                                                                                                          |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schema                      | `prisma/schema.prisma` (`Project`, `Workspace`, `HumanSubmission`, `WorkspaceChildOrigin`)                                                                                                                                                                     |
| Project creation and guards | `src/backend/services/workspace/resources/project.accessor.ts`, `src/backend/orchestration/new-project.orchestrator.ts`, `src/backend/services/workspace/service/worktree/new-repository.service.ts`                                                           |
| MCP server and tools        | `src/backend/mcp/workspace-mcp-server.ts`, `workspace-pr-tools.ts`, `automation-authoring-tools.ts`, `trpc-transport.ts`                                                                                                                                       |
| Grant pattern               | `src/backend/lib/workspace-pr-mcp-grant.ts`, `src/backend/app-context.ts` (near `workspacePrMcpGrants`), `src/backend/services/session/service/acp/child-workspace-mcp-server.ts`                                                                              |
| tRPC                        | `src/backend/trpc/trpc.ts` (`publicProcedure`, `trustedLocalProcedure`), `workspace.trpc.ts`, `workspace/children.trpc.ts`                                                                                                                                     |
| Archive                     | `src/backend/orchestration/workspace-lifecycle/workspace-archive.orchestrator.ts`, `workspace.archiveMany`                                                                                                                                                     |
| Activity sources            | `src/backend/services/session/service/store/human-submission.service.ts` (`submitHuman`), `session.prompt-turn-completion.service.ts`, `domain-bridges.orchestrator.ts`, `SessionLifecycleEvent`, `SessionQuestionResponse`, `WorkspacePR`, `WorkspacePREvent` |
| Provider history            | `src/backend/services/session/service/data/session-history-loader.service.ts`, `codex-session-history-loader.service.ts`                                                                                                                                       |
| Ledger conventions          | `scripts/check-single-writer.mjs`, `docs/decisions/2026-11-13-hot-reads-leave-out-blob-columns.md`, `src/backend/services/job-runner.service.ts`                                                                                                               |
| Automation                  | `src/backend/trpc/agent.trpc.ts`, `src/backend/services/agent-definition/`, `src/backend/services/periodic-task/`                                                                                                                                              |
| Child workspaces            | `src/backend/orchestration/workspace-lifecycle/workspace-children.orchestrator.ts`, `docs/decisions/2026-12-01-workspaces-provision-one-at-a-time.md`                                                                                                          |
| Client                      | `src/client/routes/projects/`, `src/client/features/agent-authoring/`, `src/client/features/project/`                                                                                                                                                          |
