# Data backup orchestration

This directory owns which columns are exported and under which keys, how each
model is restored, the recovery manifest's coverage of every Prisma model, and
the inert import report for restored processes and workflows. Who may import
(`admin.importData`), where an imported path may live (`checkProjectLocation` in
the workspace capsule) and blob release afterwards belong elsewhere.

`data-backup-columns.test.ts` checks the column classification's shape, not the
hand-written mapping that fills it: it does not prove that export copies a
column, or that import restores it.

Why:
[backups use private SQLite transactions](../../../../docs/decisions/2026-11-13-backups-use-private-sqlite-transactions.md).
