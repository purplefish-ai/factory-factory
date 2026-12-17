import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { acquireDataOwner, type DataOwner } from '@/backend/lib/data-directory-lock';
import { readGroupIdentity } from '@/backend/lib/owned-process-group';
import {
  ensureExclusiveRuntime,
  reserveRuntime,
} from '@/backend/services/session/service/lifecycle/runtime-ownership';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';
import { stopOwnedRuntimeGroup } from './acp-owned-group';

it.skipIf(process.platform === 'win32')(
  'terminates a real inherited child group and verifies disappearance',
  async () => {
    const child = spawn(
      process.execPath,
      [
        '-e',
        `
    const {spawn} = require('node:child_process');
    const descendant = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {stdio: 'ignore'});
    descendant.on('spawn', () => process.stdout.write(String(descendant.pid)));
    setTimeout(() => {}, 60000);
  `,
      ],
      { detached: true, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    try {
      const [output] = await once(child.stdout, 'data');
      const descendantPid = Number(String(output));
      expect(descendantPid).toBeGreaterThan(1);
      expect(process.kill(descendantPid, 0)).toBe(true);
      expect(await stopOwnedRuntimeGroup({ child, ownedProcessGroup: child.pid })).toBe(
        'LOCAL_RUNTIME_GROUP_STOPPED'
      );
      expect(() => process.kill(descendantPid, 0)).toThrow();
      expect(() => process.kill(-child.pid!, 0)).toThrow();
    } finally {
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          /* Already gone. */
        }
      }
    }
  },
  10_000
);

let db: IntegrationDatabase;
let owner: DataOwner;
let predecessorId: string;
vi.mock('@/backend/db', () => ({
  get prisma() {
    return db.prisma;
  },
}));

describe('persistent runtime ownership', () => {
  beforeEach(async () => {
    db = await createIntegrationDatabase();
    const root = join(db.tempDir, 'trees');
    const predecessor = await acquireDataOwner(db.databasePath, root);
    predecessorId = predecessor.id;
    await predecessor.release();
    owner = await acquireDataOwner(db.databasePath, root);
    await db.prisma.project.create({
      data: { id: 'p', slug: 'p', name: 'project', repoPath: db.tempDir, worktreeBasePath: root },
    });
    await db.prisma.workspace.create({ data: { id: 'w', projectId: 'p', name: 'workspace' } });
    await db.prisma.agentSession.create({
      data: { id: 's', workspaceId: 'w', provider: 'CODEX', workflow: 'implement' },
    });
  });
  afterEach(async () => {
    await owner.release();
    await destroyIntegrationDatabase(db);
  });

  it('does not signal a reused PID or start over an unverified owner', async () => {
    const signals: number[] = [];
    let starts = 0;
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], {
      detached: true,
      stdio: 'ignore',
    });
    try {
      await db.prisma.agentSession.update({
        where: { id: 's' },
        data: {
          runtimeOwnerId: predecessorId,
          runtimeIncarnationId: 'old',
          runtimeGroupId: child.pid,
          runtimeStartedAt: 'earlier-process',
        },
      });
      const result = await ensureExclusiveRuntime('s', owner, {
        signal: (target, signal) => {
          if (signal !== 0) {
            signals.push(target);
          }
          return process.kill(target, 0);
        },
      });
      if (result === 'available') {
        starts++;
      }
      expect(signals).toEqual([]);
      expect(starts).toBe(0);
      expect(result).toBe('unverified');
      await expect(reserveRuntime('s', owner, 'next')).rejects.toThrow(/verify/);
      expect(
        (await db.prisma.agentSession.findUniqueOrThrow({ where: { id: 's' } })).runtimeBlockReason
      ).toMatch(/verify/);
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('stops the proven predecessor and clears its record only after the group is gone', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], {
      detached: true,
      stdio: 'ignore',
    });
    try {
      const pid = child.pid!;
      await db.prisma.agentSession.update({
        where: { id: 's' },
        data: {
          runtimeOwnerId: predecessorId,
          runtimeIncarnationId: 'old',
          runtimeGroupId: pid,
          runtimeStartedAt: readGroupIdentity(pid),
        },
      });
      expect(await ensureExclusiveRuntime('s', owner)).toBe('available');
      expect(() => process.kill(-pid, 0)).toThrow();
      expect(
        (await db.prisma.agentSession.findUniqueOrThrow({ where: { id: 's' } })).runtimeOwnerId
      ).toBeNull();
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('reserves once, rejects a still-live group and ignores stale release', async () => {
    const claim = await reserveRuntime('s', owner, 'a');
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], {
      detached: true,
      stdio: 'ignore',
    });
    try {
      await claim.register(child);
      expect(await ensureExclusiveRuntime('s', owner)).toBe('busy');
      await expect(reserveRuntime('s', owner, 'b')).rejects.toThrow();
      child.kill('SIGKILL');
      await once(child, 'exit');
      await vi.waitFor(async () =>
        expect(await ensureExclusiveRuntime('s', owner)).toBe('available')
      );
      await reserveRuntime('s', owner, 'b');
      await claim.release();
      expect(
        (await db.prisma.agentSession.findUniqueOrThrow({ where: { id: 's' } }))
          .runtimeIncarnationId
      ).toBe('b');
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('leaves a group with a matching start time but unknown lineage alone', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], {
      detached: true,
      stdio: 'ignore',
    });
    try {
      const pid = child.pid!;
      await db.prisma.agentSession.update({
        where: { id: 's' },
        data: {
          runtimeOwnerId: 'unrelated-owner',
          runtimeIncarnationId: 'old',
          runtimeGroupId: pid,
          runtimeStartedAt: readGroupIdentity(pid),
        },
      });
      expect(await ensureExclusiveRuntime('s', owner)).toBe('unverified');
      expect(process.kill(-pid, 0)).toBe(true);
      await expect(reserveRuntime('s', owner, 'next')).rejects.toThrow(/verify/);
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('blocks incomplete registration and unsupported platform evidence', async () => {
    await db.prisma.agentSession.update({
      where: { id: 's' },
      data: { runtimeOwnerId: predecessorId, runtimeIncarnationId: 'old' },
    });
    expect(await ensureExclusiveRuntime('s', owner)).toBe('unverified');
    await db.prisma.agentSession.update({
      where: { id: 's' },
      data: { runtimeGroupId: 1234, runtimeStartedAt: 'time' },
    });
    expect(await ensureExclusiveRuntime('s', owner, { platform: 'win32' })).toBe('unverified');
  });
});
