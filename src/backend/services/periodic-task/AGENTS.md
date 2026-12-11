# Periodic-task capsule

Scheduled automations: saved instructions that start a fresh workspace on a
cadence. The UI calls a `PeriodicTask` a scheduled automation, a
`PeriodicTaskExecution` a run, and the agent doing the work an agent. Stored
identifiers, the `periodicTask` tRPC router, the `periodic-task` session
workflow and panel key, and the `/projects/:slug/agents` routes keep their older
names.

The capsule owns the schedule, run admission and each run's outcome. Launching
the workspace belongs to `src/backend/orchestration/workspace-lifecycle/`,
session permissions to the session capsule, and the procedures' trust boundary
to `src/backend/trpc/periodic-task.trpc.ts`. It has no capability to archive,
stop or delete a workspace; a run leaves its workspace for a human.

Why:
[scheduled runs are reserved once and never replayed](../../../../docs/decisions/2026-11-13-scheduled-runs-are-reserved-once.md).
