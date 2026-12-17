# Parent-triggered adversarial review of child workspaces: audit

> **Status:** Findings, 2026-12-16, audited at `89713a637` on `main`, before the
> first slice below was built. The Problem, Answer, Evidence and Gaps sections
> describe that commit, not the code after this change; see
> [Implementation status](#implementation-status) for what has since landed.
> This records what existed and what did not; it does not select work. The fix
> is the already-written proposal
> [Adversarial review across child workspaces](child-workspace-adversarial-review.md),
> with the changes listed under [Recommendation](#recommendation).

## Implementation status

Built in the first slice (branch
`adeeshaek/parent-workspaces-have-way-triggering-adversarial`):

- A review turn now returns its outcome (`completed` with counts and whether it
  was posted, `no_output`, `unparseable`, `failed`) instead of ending silently.
- `adversarialReview.triggerForChildren`: expands to open PRs on all, chosen or
  PR-targeted children, answers per PR immediately, and rejects ids outside the
  parent.
- An in-memory queue: at most 3 reviews at once, one per child, idempotent while
  queued or running. The limit is a constant for now.
- Parent mail: one quiet `PROGRESS` mail per PR, and one `COMPLETION` rollup
  that wakes the parent and includes failures and skips. A single-PR batch sends
  only the completion.
- Parent-only MCP tools `list_child_workspaces` and
  `run_child_adversarial_reviews`. The run tool is offered and callable only in
  `followup` chats, so Ratchet, scheduled, event-driven and review sessions
  never see it. The MCP launch context now carries the session workflow.
- The MCP path reuses the existing pattern: `createChild`, also a
  `trustedLocalProcedure`, is already called the same way without a token. The
  new call is not yet exercised end to end against a real server; the MCP tests
  use a stub.

Built in the second slice (branch `adeeshaek/child-review-admin-limit-and-ui`):

- Admin setting `maxConcurrentChildReviews` (1 to 10, default 3) in the
  Adversarial review section. The queue reads it at each request, so a change
  applies when the next batch is queued, and that raise starts waiting reviews
  at once. A failed read keeps the last limit applied.
- `workspace.listChildren` returns, per child, an `agentStatus` from its
  non-review sessions only (working, waiting for you, or idle) and a `reviews`
  map per PR: `queued` with its place in line, `running`, or a recent outcome
  kept in memory for up to 24 hours (capped at 500 entries). The board column
  and sidebar are unchanged and still count a running review.
- The **Review children** button on the Child workspaces panel (shown only when
  a child has an open PR) asks first, naming the PR count, the reviewer, the
  concurrency and whether reviews are posted, then queues the batch and toasts
  the counts.
- Each child row shows what its own agent is doing, then one line per PR review,
  and the panel header tallies running and queued reviews. The Subagents pane
  embeds this panel, so it shows the same rows.

Not built: a per-PR cooldown, which is deliberately deferred, and a durable
queue, so a restart drops queued reviews and the 24-hour history.

## Problem

A parent workspace should be able to start an adversarial review of its
children's pull requests, either every open PR or chosen ones, and get the
outcome back from the children without opening each one. A previous attempt to
use this did not work. The question was whether the capability is still in the
codebase.

## Answer

**At `89713a637` the capability was not in the codebase, and never had been.**
What shipped is the single-PR review and the checkout-context fix. The
parent-triggered batch review and its completion feedback were designed and
documented, then never implemented. The likely source of the memory that it was
built is the design doc itself: it is long, specific and written in the present
tense ("the parent agent gets a new MCP tool"), and the work it was written for
(#3079, #3080) landed only its step 1.

### Evidence

- `run_child_adversarial_reviews`, `list_child_workspaces`, `triggerForChildren`
  and any "review children" UI string appear **only in design-doc commits**
  (`32cebf6a8`, `b2d1733f4`, `373c49426`, `6ccc45649`). `git log --all -S` finds
  no commit that adds them to source on any branch.
- At that commit, `docs/design/README.md` and the doc's own header both said
  step 1 was the only step implemented.
- The parent's MCP tools are exactly `list_projects`, `spawn_child_workspace`,
  `send_message_to_child` and `archive_child_workspace`
  (`src/backend/mcp/workspace-mcp-server.ts:67-165`, array at `:158`). Every
  session also gets mail, Linear, automation, Slack, widget and PR-link tools.
  None starts or reports a review.
- The only server entry point is `adversarialReview.trigger`
  (`src/backend/trpc/adversarial-review.trpc.ts`): one `workspaceId`, one
  optional `prId`. Its only callers are `useTriggerAdversarialReview`
  (`src/client/features/workspace/use-workspace-mutations.ts`) and the
  `appContext` wiring. The Child workspaces panel has no review action.
- `workspace.listChildren` (`src/backend/trpc/workspace/children.trpc.ts:59-95`)
  returns each child's `prs` and `kanbanColumn`, with no review or agent status.

## What does work today

| Piece                                                                      | State                                                                                                                                                         |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Single review of one workspace PR (toolbar button, PR chip menu)           | Works. Admin-configured reviewer provider/model, plan mode, read-only.                                                                                        |
| Review posted to the PR as a `COMMENT` review with an authenticated marker | Works. See the [decision](../decisions/2026-09-30-adversarial-reviews-comment-with-an-authenticated-marker.md).                                               |
| Correct code context for PRs that are not checked out (step 1)             | Works: `adversarial-review-checkout-context.ts`.                                                                                                              |
| Findings reaching the child                                                | Works, indirectly. The PR poll sees the marker-tagged review as actionable (`pr-actionable-review.ts:139-148`) and queues it to the child's own conversation. |
| Finished reviews free their session slot                                   | Works. The turn stops its session in `finally`.                                                                                                               |

## Gaps, ordered by how much they block the goal

1. **No parent entry point.** There is no MCP tool and no UI action that takes a
   parent or a set of children. Reviewing every PR means opening each child and
   clicking per PR.
2. **No way to target PRs.** `trigger` has no batch form, no filter and no way
   for an agent to discover child or PR IDs. A parent agent has no
   `list_child_workspaces`, so it knows children only from its own earlier spawn
   results.
3. **No feedback to the parent.** Reviews are fire-and-forget
   (`void runAdversarialReviewTurn(...)`, `adversarial-review.orchestrator.ts`).
   The result reaches only the PR comment and the child's conversation. Nothing
   is mailed to the parent, and `listChildren` has no review state. A parent
   cannot tell that a review finished, failed or found nothing.
4. **Failures are silent, which likely explains the failed attempt.**
   `runAdversarialReviewTurn` returns with only a log line when the reviewer
   produces no assistant message or findings that fail to parse. With
   `postReviewToGitHub` off, the findings stay only in the review session's
   transcript, and that session is stopped when the turn ends. The caller
   already got `status: 'started'` in every case. From the UI this looks like a
   review that started and then vanished.
5. **The messaging workaround cannot work.** The documented workaround, using
   `send_message_to_child` to ask each child to "review your PR", has no
   adversarial path to call. Children have no review tool and mail is retrieved
   by the recipient on its own initiative. At best the child reviews itself with
   its own model, which is the same-model self-review the feature exists to
   avoid.
6. **No concurrency control.** A burst of reviews each creates a session and
   starts a reviewer process immediately, bounded only by the per-workspace
   session limit. Nothing limits reviews globally or per child.
7. **Child status is misleading.** A running review session counts as the
   child's agent working, so a child under review looks identical to one doing
   its own work.
8. **Active-review detection is narrow.** `findActiveAdversarialReviewSession`
   matches only `RUNNING` sessions of the review workflow for that PR. That is
   correct for a single call, but a queue needs its own record of queued jobs
   for idempotency.

## How the feature would work

This is the recommended shape, built on the existing proposal. Names are
provisional.

### Flow

1. **Discover.** The parent agent calls `list_child_workspaces` (read-only). It
   returns, per child, the id, name, project, a one-line agent status and each
   attached PR (id, number, state, URL) with its latest review outcome. The
   Child workspaces panel shows the same data to the user.
2. **Trigger.** The user says "run adversarial review on all my children" or
   "review the PRs on api-refactor". The agent calls
   `run_child_adversarial_reviews` with no arguments (every child), a list of
   `childWorkspaceIds`, or a list of `prIds` (targeted PRs). The **Review
   children** button does the same for all children, after a confirmation dialog
   that states the PR count, the reviewer model and whether reviews are posted
   to GitHub.
3. **Expand and answer immediately.** One server-side orchestrator expands the
   input to attached, open PRs of non-archived children and returns one row per
   PR straight away: `queued`, `already_active`, `skipped` (typed reason such as
   merged, no PR, no worktree, session limit) or `failed`. One PR failing never
   aborts the rest. The tool call does not wait for reviews to finish.
4. **Run.** Each queued PR becomes an in-memory job. A job starts when a global
   slot is free (Admin setting, default 3) and its child has no other review
   running. At that point, and not before, it creates the session and runs the
   existing review turn: the Admin-configured reviewer, plan mode, read-only,
   against that PR's own code.
5. **Post.** The review is posted to the PR as today (a `COMMENT` review with
   the marker), and the PR poll delivers it to the child's own conversation, so
   the child's agent fixes the findings with its own context.
6. **Report back.** On completion, failure or skip, the orchestrator sends one
   `CHILD_TO_PARENT` mail per PR (`taskKey` `adversarial-review:<prId>`): the
   outcome, finding counts by severity and a trimmed summary. The parent agent
   is woken by the mail like any other child report, and `list_child_workspaces`
   shows the same state for polling. A review started from inside a child sends
   no parent mail.

### Components

| Layer        | Change                                                                                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Orchestrator | Try form of the trigger with typed skip reasons; turn returns its outcome; batch expansion; in-memory queue with global and per-child limits.           |
| tRPC         | `adversarialReview.triggerForChildren`; `workspace.listChildren` gains agent status (review sessions excluded) and per-PR review status.                |
| MCP          | Parent-only `run_child_adversarial_reviews` and `list_child_workspaces`, listed only when child workspaces are enabled and the workspace has no parent. |
| Mail         | One `CHILD_TO_PARENT` mail per PR via the existing mail service.                                                                                        |
| Client       | **Review children** button and per-PR review rows in the Child workspaces panel.                                                                        |
| Settings     | Admin: maximum concurrent reviews.                                                                                                                      |

Nothing changes for workspaces without children, for the single-PR review, or
for the PR poll and delivery path.

## Downsides and risks to the app

**Does it degrade the app's ability as a whole?** Not by design, and the main
cost is contained, but it is not free. Each risk below has a mitigation; the
ones marked **must** are launch requirements.

| Risk                                                                                                                       | Impact                                                                                                                                                                                                                                | Mitigation                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Tool-list growth.** Two more tools in the parent's list, each with a description the model reads on every turn.          | Small token cost and a small chance of the model reaching for the tool unprompted. Only parent workspaces with child workspaces enabled see them; every other session is unchanged. The parent list goes from 5 to 7 workspace tools. | Keep descriptions short. The description says to call it only when the user asks in their current message. **Must:** limit the run tool to interactive chat sessions so Ratchet, event-driven, scheduled and review sessions never see it. This needs the session workflow plumbed into the MCP launch context, which does not exist today. |
| **Load spike.** A batch starts several reviewer processes that read diffs and fetch refs.                                  | Slow machine, CPU or memory pressure, provider rate limits, other workspaces' sessions starved.                                                                                                                                       | **Must:** the global concurrency limit and one-per-child rule ship with the batch, not after. Queued jobs hold no process or session slot.                                                                                                                                                                                                  |
| **Provider cost.** Every PR is a full reviewer run on the Admin-configured model.                                          | A "review everything" request across many children is a large, easily repeated spend.                                                                                                                                                 | Confirmation dialog states the count and model. The agent tool relies on the permission preset, as `spawn_child_workspace` does.                                                                                                                                                                                                            |
| **GitHub noise and identity.** Reviews post under the user's `gh` identity.                                                | Many comments on many PRs from one click, visible to collaborators.                                                                                                                                                                   | Same marker and `COMMENT` semantics as today. `postReviewToGitHub` off keeps reviews in-app, and the dialog says which mode applies.                                                                                                                                                                                                        |
| **Re-review loops.** Completion mail wakes the parent, Ratchet can fix every finding, and a fresh review finds fresh nits. | An agent that re-reviews on its own initiative never stops, burning cost and churning PRs.                                                                                                                                            | Tool description forbids re-running in response to mail. This is guidance, not a limit. A per-PR cooldown is the follow-up if loops show up.                                                                                                                                                                                                |
| **Prompt injection through PRs.** PR text and diffs are untrusted and reach the reviewer and, via findings, the child.     | Same exposure as the existing single review. The batch tool widens how many PRs are read, not what the reviewer may do (read-only plan mode).                                                                                         | Keep the existing fencing of PR data as untrusted. Do not let mail bodies or review text choose the tool's arguments; the tool is gated to the user's current message.                                                                                                                                                                      |
| **Mail clutter.** One mail per PR.                                                                                         | A 20-PR batch is 20 inbox items and 20 parent wake-ups.                                                                                                                                                                               | Consider coalescing into one mail per child, or a single batch summary once the last job finishes. Open question.                                                                                                                                                                                                                           |
| **Lost state on restart.** The queue and recent outcomes are in memory.                                                    | A backend restart drops queued and running reviews with no mail.                                                                                                                                                                      | Accepted for v1, matching single reviews today. The tool and UI should say so rather than imply durability.                                                                                                                                                                                                                                 |
| **Misleading status.** If review sessions count as agent activity, children under review look busy.                        | The parent misreads a child as working on its own task.                                                                                                                                                                               | Compute child agent status without review sessions, and show review status separately. Board and sidebar behavior is deliberately left unchanged.                                                                                                                                                                                           |
| **Extra surface to maintain.** A queue, a settings field and a tool with its own tests.                                    | Ongoing cost, and a queue is new in-process concurrency state.                                                                                                                                                                        | Keep the queue small and in-memory, and cover limits, idempotency and failure with tests.                                                                                                                                                                                                                                                   |

Not affected: single-PR review behavior, the PR poll, Ratchet delivery, session
limits for other workflows, and workspaces without children.

## Recommendation

Implement the existing proposal rather than redesign it. Its problem statement
matches what the audit found, and its scope is right. Three adjustments, from
this audit:

1. **Build the failure path first.** Step 2 (a try form with typed skip reasons
   and a turn that returns its outcome) is the prerequisite for everything else
   and also fixes finding 4. A review that produces no findings should return
   `failed` or `no_output`, not nothing. Parent mail must report these, not only
   successes.
2. **Ship a thin vertical slice, with the concurrency limit in it.** The queue
   and mail steps are large, but an unbounded batch is the main operational
   risk, so the smallest change that makes the feature real is: a batch
   orchestrator that calls the existing trigger per PR through a small queue
   (global limit, one review per child), a parent-only
   `run_child_adversarial_reviews` tool with an optional `childWorkspaceIds` and
   optional `prIds` list, and `CHILD_TO_PARENT` mail on completion. Only the
   Admin setting for the limit follows later; the limit itself ships with the
   batch, as the Downsides table requires.
3. **Add targeting, which the proposal states only loosely.** "Every PR or
   chosen PRs" should be explicit: `list_child_workspaces` returns PR IDs, and
   the tool accepts child IDs, PR IDs, or neither (all). Expansion of children
   to PRs happens server-side so the agent cannot start a review it was not
   offered.

### Open questions

- **MCP authorization (resolved by pattern, not yet by a live run).** Existing
  parent tools call tRPC through `callTrpcMutation` without a bearer token, and
  `createChild` is a `trustedLocalProcedure` called that way, so the new
  `triggerForChildren` procedure follows the same path. Confirm with one real
  batch before relying on it.
- **Who is mailed.** Mail goes to the parent that requested the batch. Decide
  whether a review a user starts from a child's own UI should also notify its
  parent. The proposal says no.
- **Tool gating (done).** The tool is limited to `followup` chat sessions. The
  MCP launch context now carries the session workflow; a history attach passes
  `followup`, since that is what the session becomes once it commits.
- **Re-review loops.** With Ratchet on, review findings trigger fixes, and a
  parent agent re-reviewing unprompted has no stopping point. The proposal
  handles this with tool-description guidance. Decide whether a per-PR cooldown
  is needed at launch.

## Verification gaps

I read the code and history; I did not run the app or reproduce the failed
attempt, so the cause in finding 4 is inferred. To confirm, trigger a review on
a child PR with `postReviewToGitHub` off, and with a reviewer that returns
malformed findings, and check the logs for
`Failed to parse adversarial review findings`.
