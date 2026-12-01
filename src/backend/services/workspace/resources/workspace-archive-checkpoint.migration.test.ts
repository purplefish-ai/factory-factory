import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';

it('backfills only the exact historical marker on FAILED and ARCHIVING and retains the stale lease', () => {
  const db = new Database(':memory:');
  try {
    db.exec(
      `CREATE TABLE Workspace(id TEXT PRIMARY KEY, status TEXT, initErrorMessage TEXT, updatedAt TEXT DEFAULT 'original-lease')`
    );
    const insert = db.prepare('INSERT INTO Workspace (id,status,initErrorMessage) VALUES (?,?,?)');
    const cases = [
      ['failed', 'FAILED', 'Archive incomplete: removal failed', 1],
      ['retry', 'ARCHIVING', 'Archive incomplete: removal failed', 1],
      ['ref-only', 'ARCHIVING', null, 0],
      ['case', 'FAILED', 'archive incomplete: setup output', 0],
      ['middle', 'FAILED', 'setup: Archive incomplete:', 0],
      ['ready', 'READY', 'Archive incomplete: setup output', 0],
    ] as const;
    for (const [id, status, message] of cases) {
      insert.run(id, status, message);
    }
    db.exec(
      readFileSync(
        'prisma/migrations/20261201180000_archive_attempt_checkpoint/migration.sql',
        'utf8'
      )
    );
    insert.run('fresh', 'FAILED', 'Archive incomplete: setup command failed');
    for (const [id, , , expected] of [...cases, ['fresh', 'FAILED', '', 0] as const]) {
      expect(
        db
          .prepare(
            'SELECT archiveIncomplete, archiveAttemptId, updatedAt FROM Workspace WHERE id = ?'
          )
          .get(id)
      ).toEqual({
        archiveIncomplete: expected,
        archiveAttemptId: null,
        updatedAt: 'original-lease',
      });
    }
  } finally {
    db.close();
  }
});
