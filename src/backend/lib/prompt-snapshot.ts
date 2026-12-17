import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';

function withPromptTables(path: string, fn: (db: Database.Database) => void) {
  const db = new Database(path, { fileMustExist: true });
  try {
    if (
      db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='PromptAuthority'").get()
    ) {
      db.transaction(() => fn(db))();
    }
  } finally {
    db.close();
  }
}

/** Only the private copy is stamped. Never export permission to signal a process. */
export function stampPromptSnapshot(copy: string) {
  withPromptTables(copy, (db) => {
    db.exec(
      "UPDATE PromptAuthority SET hold=CASE WHEN hold='archive' THEN 'snapshot_archive' ELSE 'snapshot' END"
    );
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
  withPromptTables(path, (db) => {
    if (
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
