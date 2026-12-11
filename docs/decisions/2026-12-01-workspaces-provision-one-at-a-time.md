# Workspaces provision one at a time

Decided on 2026-12-01; the design record, removed later, is
`git show 4549a7585:docs/design/workspace-initialization-queue.md`.

## Context

A parent agent that spawned many child workspaces started every child's
initialization at once. Each one fetched from and added a worktree to the same
repository, ran its setup scripts and started an agent process, and concurrent
`git worktree add` calls failed on Git's locks. Nothing bounded initializations
across workspaces; the existing queue only serialized one workspace's attempts.

## Decision

Every initialization (interactive, child, periodic, retry, reconciliation and
event) waits for a slot in one process-wide queue, sized by
`WORKSPACE_INIT_CONCURRENCY` (default 1). A workspace waits while NEW, and an
event run waits before it records SETUP, so neither the stale PROVISIONING sweep
nor the event setup deadline counts queue time. The slot covers worktree
creation, setup scripts and the default session's start, and is released before
the first turn is dispatched: a parent's first turn often spawns children, which
would otherwise wait forever on the parent's slot. Launches and retries a person
starts go before child, periodic, event and recovery work.

## Consequences

- Concurrent initializations no longer collide in Git, setup scripts or agent
  startup.
- A burst of children becomes ready one after another; ten take roughly ten
  setup durations. A waiting workspace says so on its card, in its setup log and
  in the `spawn_child_workspace` result.
- Waiting initializations are admitted work, so an application update waits for
  the queue to drain.
- Raising the limit above 1 allows two Git setups in one repository at once
  again.
