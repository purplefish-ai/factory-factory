# Adversarial review across child workspaces

> **Status:** Largely implemented. Checkout context, outcomes, the batch
> trigger, the queue and its Admin setting, parent mail, the parent MCP tools,
> child status and the panel button are built; the typed try form of step 2 is
> open. See the
> [audit](parent-triggered-child-adversarial-review-audit.md#implementation-status).
> It builds on the shipped adversarial review
> ([why it comments with a marker](../decisions/2026-09-30-adversarial-reviews-comment-with-an-authenticated-marker.md))
> and the child workspace (`src/backend/orchestration/workspace-lifecycle/`)
> runtime. The full proposal is
> `git show 4549a7585:docs/design/child-workspace-adversarial-review.md`.

## Problem

A parent workspace cannot review every open PR on its children in one action.
`adversarialReview.trigger` takes one workspace and PR, the parent's MCP server
has no review tool, and asking each child to review its own PR is the same-model
self-review this feature exists to avoid. Reviews are fire-and-forget, so
nothing tells the parent when one finished or failed. The Subagents pane shows
only each child's lifecycle and board column, and a running review looks like
the child's own agent working.

## Proposal

- **Entry points.** A parent-only MCP tool, `run_child_adversarial_reviews`
  (with `list_child_workspaces`), and a **Review children** button on the
  parent's Child workspaces panel. Both call one batch orchestrator in
  `adversarial-review.orchestrator.ts`, which expands each non-archived child to
  every attached open PR and returns one row per PR right away: queued, already
  active, skipped with a typed reason, or failed. One PR's failure does not
  abort the batch.
- **Queue.** A review is an in-memory job until a slot opens: a global limit
  (new Admin setting, default 3), at most one running review per child, and the
  session created only at dequeue, so queued reviews hold no process or session
  slot. Idempotency covers queued jobs too. A child at its session limit when
  its job comes up is skipped and the parent is told; it is not retried.
- **Completion mail.** Each review the parent requested sends one
  `CHILD_TO_PARENT` mail per PR with the outcome, counts and a trimmed summary,
  `taskKey` `adversarial-review:<prId>`. A review started inside a child sends
  no parent mail.
- **Child status.** `workspace.listChildren` returns each child's agent status
  computed without review sessions, plus a review status per PR (queued with
  position, running, or a recent outcome kept in memory for 24 hours).
  Workspace-wide status (board, sidebar) is unchanged.

## Non-goals

Per-batch reviewer overrides, reviewing changes without a PR, surviving a
backend restart (the queue is in memory, as single reviews are today), automatic
re-review on push, and a forced approval step for the tool.

## Reviewing PRs that are not checked out

Implemented. A workspace can have several PRs but one checked-out branch, so the
orchestrator picks the reviewer's code context per PR: `checked_out` when the
worktree is that PR's head, `fetched_head` after fetching `refs/pull/<n>/head`
into a private ref, or `diff_only`. The orchestrator fetches and the reviewer
never writes; the fetch touches only the object store and one private ref. A
`diff_only` prompt does not suggest `gh`, because Codex's read-only sandbox has
no network and a denied escalation ends the turn with no findings. Branch names
in the prompt are fenced as untrusted data.

## Plan

1. Checkout context (done).
2. Split the trigger into a try form with typed skip reasons and a turn that
   returns its outcome (done: the turn returns its outcome; the typed try form
   is still open, and skips are reported by the batch runner).
3. The queue (done, in memory), then the concurrency setting (done, Admin
   setting, default 3).
4. The batch orchestrator and `triggerForChildren` procedure (done).
5. Parent completion mail (done: quiet per-PR progress plus one rollup).
6. Child status in `listChildren` (done: agent status without review sessions,
   plus per-PR review status).
7. MCP tools (done), then the panel button and Subagents pane rows (done).
