# Workspace capsule

Projects, workspaces and their side tables; worktrees; the in-memory workspace
snapshot store. The store (`service/snapshot/`) owns how updates merge into an
entry: one clock per field group, removal tombstones, PR revision fences, the
complete-summary claim, derived state and `waitingSince`.

## Decisions

- [Side tables flatten under their original names](../../../../docs/decisions/2026-11-13-workspace-side-tables-flatten-under-original-names.md)
- [The run-script row caches config and persists runtime](../../../../docs/decisions/2026-11-13-run-script-row-caches-config-and-persists-runtime.md)
- [Worktree cleanup matches canonical paths only](../../../../docs/decisions/2026-11-13-worktree-cleanup-matches-canonical-paths-only.md)
- [Worktree removal detaches, then reclaims](../../../../docs/decisions/2026-11-25-worktree-removal-detaches-then-reclaims.md)
- [The PR collection revision counts detached rows](../../../../docs/decisions/2026-11-13-pr-collection-revision-counts-detached-rows.md)
