# Workspace lifecycle orchestration

This directory owns the order of the steps from a workspace's launch to its
archive and the in-process queues around them: per-workspace rename
serialization, the metadata inference queue and its throttle, the initialization
sequence, and admission to provisioning in `init-queue/` (slot limit, priority
order, waiting positions).

Every initializer takes its provisioning slot inside its workspace's tail, never
the other way round, so no two can each hold the lock the other waits for. A
test pins the event launch path; a new initializer path is not checked.

## Decisions

- [Setup finishes before the agent starts](../../../../docs/decisions/2026-11-13-setup-finishes-before-the-agent-starts.md)
- [Slow startup recovery runs after readiness](../../../../docs/decisions/2026-11-13-slow-startup-recovery-runs-after-readiness.md)
- [The leftover process sweep matches location only](../../../../docs/decisions/2026-11-13-leftover-process-sweep-matches-location-only.md)
- [Archive moves forward after its snapshot](../../../../docs/decisions/2026-11-25-archive-moves-forward-after-its-snapshot.md)
- [Interrupted archives are taken over by lease](../../../../docs/decisions/2026-11-25-interrupted-archives-are-taken-over-by-lease.md)
- [Workspaces provision one at a time](../../../../docs/decisions/2026-12-01-workspaces-provision-one-at-a-time.md)
