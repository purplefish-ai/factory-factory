import { lstatSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { DataOwner } from '@/backend/lib/data-directory-lock';
import { UnknownAppliedMigrationsError, type UnknownMigrationPolicy } from '@/backend/migrate';
import { MigrationBackupError } from '@/backend/migrate-with-backup';

// A snapshot may predate a provider effect even when both releases understand
// durable prompts. Never automatically restore one over a durable database.
export function assertLegacyPromptRollback(
  databasePath: string,
  backup: string,
  owner: DataOwner
): void {
  assertLegacyPromptDatabase(backup, 'snapshot');
  // SQLite may need to replay a hot journal from an interrupted migration
  // before it can inspect the live schema. The snapshot is always read-only.
  assertLegacyPromptDatabase(databasePath, owner);
}

function assertLegacyPromptDatabase(path: string, owner: 'snapshot' | DataOwner): void {
  const source = owner === 'snapshot' ? 'snapshot' : 'live';
  // Recovery runs before probing the replacement's native SQLite binding.
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (file?.isSymbolicLink()) {
    const name = source === 'live' ? 'live database' : 'backup snapshot';
    throw new Error(
      `Automatic rollback refused. The ${name} is a symbolic link. Preserve the files and recover manually using the original database location.`
    );
  }
  if (owner !== 'snapshot') {
    // Revoke the departed backend's handoff token before opening the live
    // database for journal recovery or replacing a missing database.
    owner.assertExclusive(path);
  }
  if (!file && source === 'live') {
    // A WAL may contain committed writes absent from the pre-update snapshot.
    for (const suffix of ['-wal', '-shm', '-journal']) {
      if (lstatSync(path + suffix, { throwIfNoEntry: false })) {
        throw new Error(
          `Automatic rollback refused. The live database is missing but its SQLite sidecar ${suffix} remains. Preserve the files and recover manually.`
        );
      }
    }
    return;
  }
  if (!file?.isFile()) {
    throw new Error(
      `Automatic rollback refused. The ${source} database is missing or is not a regular file.`
    );
  }
  const db = new DatabaseSync(path, { readOnly: source === 'snapshot' });
  try {
    const table = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? COLLATE NOCASE"
    );
    if (
      table.get('HumanSubmission') ||
      table.get('PromptAttempt') ||
      (table.get('_prisma_migrations') &&
        db
          .prepare('SELECT 1 FROM _prisma_migrations WHERE migration_name = ?')
          .get('20261217180000_durable_human_prompts'))
    ) {
      throw new Error(
        'Automatic rollback refused. The snapshot may predate a durable prompt delivery. Keep both databases and recover with a compatible Factory Factory release.'
      );
    }
  } finally {
    db.close();
  }
}

/** Set to `1` to start an `ff` command on a database with migrations this build does not ship. */
export const ALLOW_UNKNOWN_MIGRATIONS_ENV = 'FF_ALLOW_UNKNOWN_MIGRATIONS';

/**
 * Development worktrees on different branches can share one database, so
 * `ff serve --dev` only warns. Everything else refuses unless explicitly overridden.
 */
export function resolveUnknownMigrationPolicy(options: {
  dev?: boolean;
  env: Record<string, string | undefined>;
}): UnknownMigrationPolicy {
  return options.dev || options.env[ALLOW_UNKNOWN_MIGRATIONS_ENV] === '1' ? 'warn' : 'refuse';
}

/**
 * Startup failure text for a migration error, with recovery advice for a
 * downgrade. Only `ff serve` has a development mode to suggest.
 */
export function describeMigrationFailure(
  error: unknown,
  options: { suggestDevMode?: boolean } = {}
): string {
  if (error instanceof UnknownAppliedMigrationsError) {
    const choices = options.suggestDevMode
      ? `use \`ff serve --dev\` or set ${ALLOW_UNKNOWN_MIGRATIONS_ENV}=1`
      : `set ${ALLOW_UNKNOWN_MIGRATIONS_ENV}=1`;
    return (
      `${error.message}\n` +
      '  If these migrations came from a development branch that shares this database, ' +
      `${choices} to start anyway.`
    );
  }
  if (error instanceof MigrationBackupError) {
    return error.message;
  }
  return `Migration failed: ${error instanceof Error ? error.message : String(error)}`;
}
