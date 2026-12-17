// The workspace Run script waits for this link before starting its tunnel.
import { lstatSync, mkdirSync, readlinkSync, realpathSync, symlinkSync, unlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sandboxPaths } from './paths.mjs';
import { isOwnGroup, isSameProcess } from './process-group.mjs';
import { readSandboxRecord } from './record.mjs';

function stalePreview(target, root, system) {
  const baseDir = dirname(target);
  const paths = sandboxPaths(baseDir);
  if (
    target !== paths.portFile ||
    dirname(baseDir) !== realpathSync(root) ||
    !basename(baseDir).startsWith('sb-')
  ) {
    return false;
  }
  // --clean may already have removed the whole sandbox.
  if (!lstatSync(baseDir, { throwIfNoEntry: false })) {
    return true;
  }
  const record = readSandboxRecord(paths.sandboxJson);
  if (record?.baseDir !== baseDir) {
    return false;
  }
  const processes = system.listProcesses();
  return (
    !isSameProcess(processes, { pid: record.pid, startedAt: record.pidStartedAt }) &&
    !(
      record.pgid &&
      isOwnGroup(processes, record.pgid, { leaderStartedAt: record.pgidStartedAt, baseDir }, system)
    )
  );
}

// Keep the lock file in place. SQLite releases its write lock on process death,
// so two launchers can never both decide to unlink the same stale preview.
export function reserveWorkspacePort(cwd, root, system) {
  const preview = join(cwd, '.context', 'sandbox-port');
  mkdirSync(dirname(preview), { recursive: true });
  const lockPath = `${preview}.lock`;
  // SQLite follows links and holds a write reservation for the preview's lifetime.
  const existing = lstatSync(lockPath, { throwIfNoEntry: false });
  if (existing && (!existing.isFile() || existing.nlink !== 1)) {
    throw new Error(`Invalid workspace preview lock: ${lockPath}`);
  }
  const lock = new DatabaseSync(lockPath);
  try {
    lock.exec('BEGIN IMMEDIATE');
    const current = lstatSync(preview, { throwIfNoEntry: false });
    if (current) {
      const target = current.isSymbolicLink() && readlinkSync(preview);
      if (!target || !stalePreview(target, root, system) || readlinkSync(preview) !== target) {
        throw new Error(`Workspace preview already in use or unrecognized: ${preview}`);
      }
      unlinkSync(preview);
    }
  } catch (error) {
    lock.close();
    if (error.errcode === 5) {
      // SQLITE_BUSY
      throw new Error(`Workspace preview already reserved: ${preview}`, { cause: error });
    }
    throw error;
  }
  let published;
  return {
    publish(portFile) {
      symlinkSync(portFile, preview);
      published = portFile;
    },
    release() {
      try {
        if (
          published &&
          lstatSync(preview, { throwIfNoEntry: false })?.isSymbolicLink() &&
          readlinkSync(preview) === published
        ) {
          unlinkSync(preview);
        }
      } finally {
        lock.close();
      }
    },
  };
}
