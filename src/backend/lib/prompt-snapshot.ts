import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';

function withSnapshotDatabase(path: string, fn: (db: Database.Database) => void) {
  const db = new Database(path, { fileMustExist: true });
  try {
    db.transaction(() => fn(db))();
  } finally {
    db.close();
  }
}

function hasPromptTables(db: Database.Database) {
  return !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='PromptAuthority'")
    .get();
}

/** A pending instruction has no session authority to hold. Keep its text and
 * attachments for review, with no permission to admit it during restored setup. */
export function restoredCreationMetadata(value: unknown): unknown {
  if (!value || typeof value !== 'object' || !('initialInstruction' in value)) {
    return value;
  }
  const { initialInstruction, ...provenance } = value;
  if (
    initialInstruction &&
    typeof initialInstruction === 'object' &&
    'state' in initialInstruction &&
    initialInstruction.state === 'pending'
  ) {
    return provenance;
  }
  return value;
}

function removePendingInstructions(db: Database.Database) {
  if (
    !db.prepare("SELECT 1 FROM pragma_table_info('Workspace') WHERE name='creationMetadata'").get()
  ) {
    return;
  }
  // Apply the same rule as restoredCreationMetadata in place, without
  // transferring large attachments out of the private SQLite copy.
  db.exec(`UPDATE Workspace SET creationMetadata=json_remove(creationMetadata,'$.initialInstruction')
    WHERE json_extract(creationMetadata,'$.initialInstruction.state')='pending'`);
}

/** Only the private copy is stamped. Never export permission to signal a process. */
export function stampPromptSnapshot(copy: string) {
  withSnapshotDatabase(copy, (db) => {
    removePendingInstructions(db);
    if (hasPromptTables(db)) {
      if (
        db
          .prepare(
            "SELECT 1 FROM pragma_table_info('PromptAuthority') WHERE name='unusedProviderSessionId'"
          )
          .get()
      ) {
        db.exec(
          'UPDATE PromptAuthority SET unusedProviderSessionId=NULL, replacementRevision=NULL, deliveryFailure=NULL'
        );
      }
      db.exec(
        "UPDATE PromptAuthority SET hold=CASE WHEN hold='archive' THEN 'snapshot_archive' ELSE 'snapshot' END"
      );
    }
    if (
      db
        .prepare("SELECT 1 FROM pragma_table_info('AgentSession') WHERE name='runtimeOwnerId'")
        .get()
    ) {
      db.exec(
        'UPDATE AgentSession SET providerProcessPid=NULL, runtimeOwnerId=NULL,runtimeIncarnationId=NULL,runtimeGroupId=NULL,runtimeStartedAt=NULL,runtimeBlockReason=NULL'
      );
    }
  });
}

/** Consume once under the backend owner, before constructing any application services. */
export function initializeRestoredPrompts(path: string) {
  if (!existsSync(path)) {
    return;
  }
  withSnapshotDatabase(path, (db) => {
    if (
      !hasPromptTables(db) ||
      !db
        .prepare(
          "SELECT 1 FROM PromptAuthority WHERE hold IN ('snapshot','snapshot_archive') LIMIT 1"
        )
        .get()
    ) {
      return;
    }
    db.exec(`
    UPDATE PromptAuthority SET generation=lower(hex(randomblob(16))), revision=revision+1
    WHERE hold IN ('snapshot','snapshot_archive');
    UPDATE HumanSubmission SET generation=(SELECT generation FROM PromptAuthority WHERE sessionId=HumanSubmission.sessionId)
    WHERE disposition IN ('queued','claimed') AND sessionId IN (SELECT sessionId FROM PromptAuthority WHERE hold IN ('snapshot','snapshot_archive'));
    UPDATE PromptAuthority SET hold=CASE WHEN hold='snapshot_archive' THEN 'archive' ELSE 'restore' END
    WHERE hold IN ('snapshot','snapshot_archive');
   `);
  });
}
