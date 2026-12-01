# Archive moves forward after its snapshot

Decided on 2026-11-25, after 48 concurrent archives timed out in the middle of
`git worktree remove`.

The
[archive lease decision](2026-11-25-interrupted-archives-are-taken-over-by-lease.md)
superseded the marker and ref policy on 2026-12-01 with a persisted removal
checkpoint. The snapshot and forward-recovery behavior below motivated that
change.

## Context

Archive stopped runtimes, committed uncommitted work (`git add -A`, then
`git commit`), removed the worktree and marked the workspace ARCHIVED. Any
failure rolled the workspace back to its previous status. When removal timed out
half way, the gutted worktree came back as READY; archiving it again committed
thousands of file deletions onto the user's branch. A detached HEAD's archive
commit became unreachable once the worktree was gone, and a HEAD on another
branch had that branch advanced.

## Decision

- One snapshot per attempt, after runtimes stop and before worktree removal
  begins. When HEAD is on the workspace's own branch (`branchName`), uncommitted
  work is committed onto it as before. Otherwise it is committed aside through a
  copy of the index (`GIT_INDEX_FILE`, `add -A`, `write-tree`,
  `commit-tree -p HEAD`), moving no branch, HEAD or index. Whenever the worktree
  has a commit to point at, `refs/factory-factory/archive/<id>` points at the
  snapshot; a clean tree's snapshot is HEAD, and a clean worktree with no
  commits gets no ref. The committed paths are logged, bounded to 50 with counts
  per status.
- Before removal starts, a failure rolls back to the previous status. Once it
  has started, a failure moves the workspace to FAILED with an
  `Archive incomplete: <reason>. Archive again to finish.` message, never READY.
  The boundary is "removal attempted", so it holds however removal works.
- Removal may have started when the row carries that marker, or when an
  interrupted ARCHIVING row (startup recovery, or an in-process resume) already
  has its ref, which is written just before removal. Such an attempt skips the
  snapshot, and any failure keeps the marker. The marker is read from the row
  the ARCHIVING transition returns, not from the caller's possibly stale copy.
- Setup retry refuses a FAILED row with the marker (availability, router, state
  machine and the conditional write). Every setup retry clears
  `initErrorMessage`, so the marker cannot outlive a workspace becoming active,
  and an ARCHIVED workspace has no path back.

The ref rule applies only to ARCHIVING rows: a READY or FAILED row without the
marker is always snapshotted, so a ref left by an older attempt can never stop a
later snapshot of an active workspace.

Rejected: a schema column recording that removal started. The marker and the ref
answer the same question without a migration, and the marker is already what the
user sees. The cost is that the marker shares `initErrorMessage`: a setup
failure whose own message began with `Archive incomplete:` would be read as one.
Every writer of that column is application code, and no setup failure path
builds a message with that prefix.

Rejected: committing deletions only below a threshold. Agents delete files
legitimately; the snapshot must instead never run on a worktree that removal may
have touched.

## Consequences

- Archive refs accumulate under `refs/factory-factory/archive/`; removing them
  belongs with branch cleanup.
- A workspace rolled back to READY by an incomplete archive before this change
  carries neither marker nor ref, so archiving it again still snapshots it.
- Deletion uses the same snapshot rule before removing the worktree.
