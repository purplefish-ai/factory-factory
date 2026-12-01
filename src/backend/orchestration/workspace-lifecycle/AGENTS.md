# Workspace lifecycle orchestration

Coordination across capsules from a workspace's launch to its archive:
interactive launch, initialization and its retries, accepted renames, generated
names and conversation summaries, child workspaces, archive and recovery. The
[services guide](../../services/AGENTS.md) covers the capsules coordinated here.
Bare file names are in this directory; `src/` paths are from the repo root.

## Owns, and does not own

This directory owns the order of those steps and the in-process queues around
them: per-workspace rename serialization, the metadata inference queue and its
throttle, and the initialization sequence from worktree to the first agent
session. It does not own:

- Creation validation, persistence, worktrees, the snapshot store and the
  metadata rows: `src/backend/services/workspace/`.
- The setup, startup and run-script processes:
  `src/backend/services/run-script/`.
- Session creation, the session message queue and metadata inference
  (`generateWorkspaceMetadata`): `src/backend/services/session/`.
- The metadata prompt and its input bounds:
  `src/backend/prompts/workspace-metadata.ts`.
- Snapshot events and reconciliation: `src/backend/orchestration/snapshots/`.

## Public surface

There is no barrel. `src/backend/app-context.ts` composes launch, rename,
metadata, initialization, archive, children, follow-up, notification and retry
modules; `src/backend/orchestration/domain-bridges.orchestrator.ts` wires
initialization, launch, deletion capture and reconciliation;
`src/backend/orchestration/agents/` uses initialization, and the snapshot
collector is given `fireLifecycleNotification` (typed from
`workspace-children.orchestrator.ts`) for PR-opened notices to a parent.

## Invariants

- An interactive launch that resolves a provider (session capacity above zero,
  or an explicit model, account, access mode or reasoning effort) does so before
  it persists the workspace. `workspace-launch.orchestrator.test.ts`.
- For interactive and child launches, a failure to create the default session
  keeps the new workspace and still starts its initialization; a periodic-task
  launch keeps the workspace but fails without initializing it.
  `workspace-launch.orchestrator.test.ts`.
- Initialization persists READY, with or without a setup warning, before it
  starts the default agent session. `workspace-init-startup-order.test.ts`.
- Renames of one workspace are serialized within an application, each published
  before the next starts, and never wait on another workspace's rename.
  `workspace-rename.orchestrator.test.ts`.
- Metadata results ask to rename only a MANUAL workspace whose generated-name
  marker equals its current name. `workspace-metadata.orchestrator.test.ts`.
- Metadata inference runs at most once per workspace per two minutes, and a
  result superseded by newer conversation activity is never accepted.
  `workspace-metadata.orchestrator.test.ts`.
- Archive requests for one workspace in one process share the in-flight
  archive's result, so cleanup runs once. Taking over an ARCHIVING row (a
  request, or the `archive-recovery` job) needs a compare-and-swap claim on its
  `updatedAt` lease, which a live archive renews every 15 s: this process's
  interrupted attempt at once, other rows once two minutes stale; otherwise the
  request is acknowledged. `workspace-archive-concurrency.test.ts`.
- Delete runs inside `withArchiveExcluded`: it starts after this process's
  in-flight archive of the workspace settles, and archives requested meanwhile
  are refused, so the two never clean up together.
  `workspace-archive-concurrency.test.ts`,
  `src/backend/trpc/workspace-delete.router.test.ts`.
- Archive and delete stop sessions, the run script and terminals first and abort
  if any fails; only then does the leftover process sweep run, and its failure
  never blocks them. `workspace-archive.orchestrator.test.ts`.
- An archive snapshots the worktree once, before removal, committing onto the
  workspace's own branch only (otherwise aside, moving no branch, HEAD or
  index), and points `refs/factory-factory/archive/<id>` at it.
  `src/backend/services/workspace/service/worktree/archive-snapshot.integration.test.ts`.
- Archive rolls back to the previous status only before worktree removal starts
  (a taken-over row has none, so it fails). Once removal may have started, in
  this attempt or an earlier one (the "Archive incomplete:" marker, or an
  interrupted ARCHIVING row whose ref exists), a failure moves it to FAILED with
  the marker, never READY; nothing snapshots it again and setup retry refuses
  it. `workspace-archive-concurrency.test.ts`,
  `workspace-retry-authority.integration.test.ts`.
- Startup marks stale PROVISIONING workspaces FAILED unless their init script is
  still running, and queues leftover NEW workspaces not already pending;
  periodic reconciliation waits for that pass. `reconciliation.service.test.ts`.
- A setup retry of an event workspace is refused before any session, script or
  run linkage unless its initial delivery finished and no initial work is
  active, and also when its owner facts are missing.
  `workspace-retry-authority.integration.test.ts`.

## Map

- `workspace-launch.orchestrator.ts`: source policy for interactive, child and
  periodic-task launches.
- `workspace-init.orchestrator.ts`: worktree, then setup and startup phases
  (`workspace-init-script-pipeline.ts`) while the initial prompt is prepared
  (`workspace-init-initial-message.ts`), READY, then the default agent session;
  `workspace-init-cleanup.ts` handles failures and `init-queue/` admission.
- `workspace-retry-authority.ts`: whether and how a failed or warned workspace
  may retry setup.
- `workspace-rename.orchestrator.ts`: accepted renames and their publication.
- `workspace-metadata.orchestrator.ts`: the process-local metadata queue, a
  `jobRunner` job, enabled by `WORKSPACE_METADATA_ENABLED`.
- `workspace-follow-up.orchestrator.ts`: human follow-ups dismiss completed PRs.
- `workspace-children.orchestrator.ts`,
  `workspace-notification-delivery.orchestrator.ts`,
  `workspace-notification-persistence.orchestrator.ts`: child workspaces and
  notifications between parent and child.
- `workspace-archive.orchestrator.ts`, `workspace-deletion.orchestrator.ts`:
  archive, its takeover and deletion capture (the sweep itself is
  `src/backend/lib/worktree-process-sweep.ts`);
  `workspace-archive-recovery.orchestrator.ts`, the `archive-recovery` job.
- `reconciliation.service.ts`: startup and periodic recovery of workspaces that
  still need a worktree and of orphaned terminal sessions, and the archived-blob
  retention job.

## Decisions

- [Setup finishes before the agent starts](../../../../docs/decisions/2026-11-13-setup-finishes-before-the-agent-starts.md)
- [Slow startup recovery runs after readiness](../../../../docs/decisions/2026-11-13-slow-startup-recovery-runs-after-readiness.md)
- [The leftover process sweep matches location only](../../../../docs/decisions/2026-11-13-leftover-process-sweep-matches-location-only.md)
- [Archive moves forward after its snapshot](../../../../docs/decisions/2026-11-25-archive-moves-forward-after-its-snapshot.md)
- [Interrupted archives are taken over by lease](../../../../docs/decisions/2026-11-25-interrupted-archives-are-taken-over-by-lease.md)
