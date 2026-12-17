import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { mkdir, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { windowsProcessIdentity, laterWindowsTime } from './windows-process-identity';

const identity = z.object({
  pid: z.number().int().positive(),
  startedAt: z.string().min(1),
  windowsCreatedAt: z.string().optional(),
});
const record = z.object({
  id: z.uuid(),
  predecessorId: z.uuid().optional(),
  holder: identity.optional(),
  backend: identity.optional(),
  token: z.uuid().optional(),
  url: z.string().optional(),
});
type Identity = z.infer<typeof identity>;
type OwnerRecord = z.infer<typeof record>;

export interface DataOwner {
  readonly id: string;
  readonly predecessorId?: string;
  readonly worktreeRoot: string;
  readonly databasePath: string;
  handoff(): string;
  publish(url: string): void;
  assertCurrent(): void;
  assertExclusive(databasePath?: string): void;
  release(): Promise<void>;
}

function startedAt(pid: number): string | undefined {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
      return undefined;
    }
    throw error;
  }
  // Older launchers check this sentinel literally. Store creation time
  // separately so a rollback cannot mistake a live owner for a dead one.
  if (process.platform === 'win32') {
    return 'win32-live';
  }
  // Unreadable process state is never evidence of death. Fix locale and time
  // zone so a launcher and its successor compare the same representation.
  const start = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='], {
    encoding: 'utf8',
    env: { LC_ALL: 'C', TZ: 'UTC' },
    timeout: 5000,
  }).trim();
  if (!start) {
    throw new Error(`Cannot verify the start time of process ${pid}`);
  }
  return start;
}

function alive(identity: Identity | undefined) {
  if (!identity) {
    return false;
  }
  const current = startedAt(identity.pid);
  if (process.platform === 'win32') {
    return (
      current !== undefined &&
      !(
        identity.windowsCreatedAt &&
        laterWindowsTime(identity.windowsCreatedAt, windowsProcessIdentity(identity.pid))
      )
    );
  }
  return current === identity.startedAt;
}

function canonicalDatabase(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  // A dangling symlink is ambiguous. Only a genuinely missing leaf can be
  // canonicalized using its parent before the first migration creates it.
  return lstatSync(path, { throwIfNoEntry: false })
    ? realpathSync(path)
    : join(realpathSync(dirname(path)), basename(path));
}

// SQLite serializes changes to both sidecars together, including after a
// crash. Keep these separate from the application DB (restored on rollback).
// Never unlink a sidecar: another writer could have the old inode open.
function withRecords<T>(
  database: string,
  trees: string,
  action: (
    a: OwnerRecord | undefined,
    b: OwnerRecord | undefined,
    save: (owner: OwnerRecord) => void
  ) => T
): T {
  const db = new DatabaseSync(database);
  try {
    db.exec('PRAGMA busy_timeout=5000');
    db.prepare('ATTACH DATABASE ? AS trees').run(trees);
    db.exec('BEGIN IMMEDIATE');
    const read = (schema: 'main' | 'trees') => {
      db.exec(
        `CREATE TABLE IF NOT EXISTS ${schema}.ownership (id INTEGER PRIMARY KEY, data TEXT NOT NULL)`
      );
      const row = db.prepare(`SELECT data FROM ${schema}.ownership WHERE id=1`).get();
      return row && record.parse(JSON.parse(String(row.data)));
    };
    const result = action(read('main'), read('trees'), (owner) => {
      const data = JSON.stringify(owner);
      for (const schema of ['main', 'trees']) {
        db.prepare(`INSERT OR REPLACE INTO ${schema}.ownership VALUES (1, ?)`).run(data);
      }
    });
    db.exec('COMMIT');
    return result;
  } finally {
    db.close();
  }
}

function conflict(owner: OwnerRecord) {
  return new Error(
    `Factory Factory is already running${owner.url ? ` at ${owner.url}` : ''} with this database or worktree directory. Use pnpm dev:sandbox or set BASE_DIR to an isolated directory.`
  );
}

function requireIdle(owner: OwnerRecord) {
  if (alive(owner.backend)) {
    throw conflict(owner);
  }
}

export async function acquireDataOwner(
  databasePath: string,
  worktreeRoot: string,
  handoff?: string
): Promise<DataOwner> {
  const database = canonicalDatabase(resolve(databasePath));
  await mkdir(worktreeRoot, { recursive: true });
  const root = await realpath(worktreeRoot);
  const transaction = <T>(action: Parameters<typeof withRecords<T>>[2]) =>
    withRecords(`${database}.ff-owner`, join(root, '.ff-owner'), action);
  const me = identity.parse({
    pid: process.pid,
    startedAt: startedAt(process.pid),
    windowsCreatedAt:
      process.platform === 'win32' ? windowsProcessIdentity(process.pid) : undefined,
  });
  const claimed = transaction((a, b, save) => {
    if (handoff !== undefined) {
      if (!(
        a &&
        b &&
        a.id === b.id &&
        a.token === handoff &&
        b.token === handoff &&
        alive(a.holder)
      )) {
        throw new Error('The Factory Factory data owner handoff is stale or invalid.');
      }
      requireIdle(a);
      const next = { ...a, backend: me };
      save(next);
      return next;
    }
    for (const current of [a, b]) {
      if (current && (alive(current.holder) || alive(current.backend))) {
        throw conflict(current);
      }
    }
    const next: OwnerRecord = {
      id: randomUUID(),
      predecessorId: a && a.id === b?.id ? a.id : undefined,
      holder: me,
    };
    save(next);
    return next;
  });
  const role = handoff === undefined ? 'holder' : 'backend';
  const current = (a?: OwnerRecord, b?: OwnerRecord): a is OwnerRecord =>
    [a, b].every(
      (value) =>
        value?.id === claimed.id &&
        value[role]?.pid === me.pid &&
        value[role]?.startedAt === me.startedAt
    );
  function update(change?: (value: OwnerRecord) => void) {
    transaction((a, b, save) => {
      if (!current(a, b)) {
        throw new Error('Factory Factory no longer owns this database and worktree directory.');
      }
      if (change) {
        change(a);
        save(a);
      }
    });
  }
  const exclusive = (value: OwnerRecord) => {
    if (role !== 'holder') {
      throw new Error('Only the launcher can hand off data ownership.');
    }
    requireIdle(value);
    // Revoke the departed child's credential before any snapshot or restore.
    value.token = undefined;
  };
  return {
    id: claimed.id,
    predecessorId: claimed.predecessorId,
    worktreeRoot: root,
    databasePath: database,
    assertCurrent: () => update(),
    assertExclusive(path) {
      if (path && canonicalDatabase(resolve(path)) !== database) {
        throw new Error('The launcher does not own this database.');
      }
      update(exclusive);
    },
    handoff() {
      const token = randomUUID();
      update((value) => {
        exclusive(value);
        value.backend = undefined;
        value.token = token;
      });
      return token;
    },
    publish(url) {
      update((value) => {
        if (role === 'holder') {
          exclusive(value);
          value.backend = me;
        }
        value.url = url;
      });
    },
    release() {
      return Promise.resolve().then(() =>
        transaction((a, b, save) => {
          if (!current(a, b)) {
            return;
          }
          a[role] = undefined;
          if (role === 'holder') {
            a.token = undefined;
            if (a.backend?.pid === me.pid) {
              a.backend = undefined;
            }
          }
          save(a);
        })
      );
    },
  };
}
