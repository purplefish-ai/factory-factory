# Snapshot orchestration

This directory owns what writes the workspace snapshot store: the event
collector's subscriptions and per-workspace coalescing, the projection of
committed rows, PR side effects (Linear completion, PR-opened notices to a
parent), and periodic reconciliation with its seed barrier and drift log. The
store and its merge rules belong to `src/backend/services/workspace/`.

Reconciliation is a repair path, not a staleness bound: slow Git work, the next
database read or a failed run delay the next repair.

Why:
[the board never waits for Git](../../../../docs/decisions/2026-11-13-the-board-never-waits-for-git.md).
