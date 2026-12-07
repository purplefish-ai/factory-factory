# Workspace initialization queue

The in-process queues every workspace initialization waits in: the per-workspace
tails that keep one workspace's attempts apart, and the process-wide
provisioning slots that bound how many workspaces set up at once. The
[workspace lifecycle guide](../AGENTS.md) covers the initialization they gate.
Bare file names are in this directory; `src/` paths are from the repo root.

## Owns, and does not own

This directory owns admission to provisioning: the slot limit, priority order,
waiting positions and the pending check. It does not own:

- What an initialization does once admitted, its failure cleanup and the parent
  notice: `../workspace-init.orchestrator.ts`, `../workspace-init-cleanup.ts`.
- The event launch that also waits here:
  `src/backend/orchestration/agents/event-run/`.
- Publishing positions to the board:
  `src/backend/orchestration/snapshots/init-queue-publication.orchestrator.ts`
  and the store's `publishInitQueuePosition`.

## Public surface

`workspace-init-queue.ts`, re-exported by `../workspace-init.orchestrator.ts`:
`enqueueWorkspaceInitializationTask`, `workspaceInitQueue` (`acquire`,
`snapshot`, `onChange`), `expectWorkspaceSlotRequest`,
`getWorkspaceInitQueuePosition` and `isWorkspaceInitializationPending`. The one
`InitializationSlotPool` (`workspace-init-slots.ts`) is private to that module.

## Invariants

- At most `WORKSPACE_INIT_CONCURRENCY` (default 1) initializations provision at
  once, ordinary, retry and event alike; people's launches and retries go before
  child, periodic, event and reconciliation work, FIFO within each. Stale
  PROVISIONING recovery only cleans up and takes no slot.
  `workspace-init-slots.test.ts`, `../workspace-init-queue.test.ts`.
- Every initializer takes its slot inside its workspace's tail, never the other
  way round, so no two can each hold the lock the other waits for.
  `src/backend/testing/event-launch-queue.integration.test.ts`.
- An ordinary initialization waits while NEW, and an event run before it records
  SETUP, so neither the stale PROVISIONING sweep nor the event setup deadline
  counts queue time. `../workspace-init-queue.test.ts`,
  `src/backend/testing/event-launch-queue.integration.test.ts`.
- No slot is held through an agent turn: initialization releases it once the
  default session has started, the READY-with-warning setup rerun once its
  scripts finish, and both on every failure. `../workspace-init-queue.test.ts`,
  `src/backend/trpc/workspace/init.router.test.ts`.
- A READY-with-warning retry responds when provisioning starts. The workspace
  tail serializes setup and dispatch through completion, and init status polling
  reports progress. `src/backend/trpc/workspace/init.router.test.ts`.
- A position is reported only for a workspace waiting in the pool, or queued in
  its tail and not yet asking (at the end of its priority's line, or behind its
  own running attempt), never for one whose turn runs after its slot.
  `../workspace-init-queue.test.ts`,
  `src/backend/trpc/workspace/init.router.test.ts`.
- An event run aborted while waiting leaves the queue with confirmed cleanup,
  and one that loses ownership leaves within a second.
  `src/backend/testing/event-launch-queue.integration.test.ts`.
- Each failed initialization of a child notifies its parent once, as a blocker,
  without waiting for delivery. `../workspace-init-queue.test.ts`.

## Map

- `workspace-init-slots.ts`: `InitializationSlotPool`, the counting semaphore
  with priority, abort and change listeners.
- `workspace-init-queue.ts`: the tails, the pool instance and its facade, and
  waiting positions.

## Decisions

- [Workspaces provision one at a time](../../../../../docs/decisions/2026-12-01-workspaces-provision-one-at-a-time.md)
