# CLI

## Boundaries

- When an application update may start, and the admission gate that drains agent
  work first, belong to the backend: see the
  [application update guide](../backend/services/application-update/AGENTS.md).
  This directory installs the update, reports its status while the backend is
  stopped, recovers an interrupted update and restarts the backend.
- The IPC messages and update status schema between this supervisor and the
  backend are `src/shared/application-updates.ts`.
- `db-backups/` has three writers: `src/backend/migrate-with-backup.ts` takes
  the `<database>-pre-migration-*.db` copies before migrations,
  `supervised-serve-session.ts` keeps a completed update's snapshot there under
  the same name when the new package had pending migrations and `db:migrate`
  left no new copy, and `ff backup` writes the `backup-*` directories.

## Production update path

- The update's `db:migrate` runs with `FF_ALLOW_MIGRATION_WITHOUT_BACKUP=1`
  because the supervisor's own snapshot is its backup; a failed snapshot still
  ends the update before the package moves.
- The cause in a failed update's status message is capped at 4,096 characters
  because the journal persists it; the full text goes to the log.
- Startup recovery runs before the installed SQLite probe, so a broken
  replacement can still relaunch the previous package.

## Output

`styleOut` colours text for stdout and `styleErr` for stderr, so colour is
judged on the stream the text goes to (`terminal-style.ts`).
