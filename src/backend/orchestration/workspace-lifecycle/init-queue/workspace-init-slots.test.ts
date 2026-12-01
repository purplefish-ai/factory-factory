import { describe, expect, it, vi } from 'vitest';

vi.mock('@/backend/services/logger.service', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import {
  type InitializationQueueSnapshot,
  InitializationSlotPool,
  type InitializationSlot,
} from './workspace-init-slots';

function track(promise: Promise<InitializationSlot>) {
  const state: { slot?: InitializationSlot; error?: unknown } = {};
  promise.then(
    (slot) => {
      state.slot = slot;
    },
    (error: unknown) => {
      state.error = error;
    }
  );
  return state;
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('InitializationSlotPool', () => {
  it('grants up to the limit and queues the rest until a slot is released', async () => {
    const pool = new InitializationSlotPool(() => 1);
    const first = track(pool.acquire({ workspaceId: 'a', priority: 'background' }));
    const second = track(pool.acquire({ workspaceId: 'b', priority: 'background' }));
    await flush();

    expect(first.slot).toBeDefined();
    expect(second.slot).toBeUndefined();
    expect(pool.snapshot()).toEqual({
      active: ['a'],
      waiting: [{ workspaceId: 'b', priority: 'background' }],
    });

    first.slot?.release();
    await flush();
    expect(second.slot).toBeDefined();
    expect(pool.snapshot()).toEqual({ active: ['b'], waiting: [] });
  });

  it('serves waiters FIFO within a priority and interactive waiters first', async () => {
    const pool = new InitializationSlotPool(() => 1);
    const holder = track(pool.acquire({ workspaceId: 'holder', priority: 'background' }));
    pool.acquire({ workspaceId: 'child-1', priority: 'background' }).catch(() => undefined);
    pool.acquire({ workspaceId: 'child-2', priority: 'background' }).catch(() => undefined);
    pool.acquire({ workspaceId: 'manual-1', priority: 'interactive' }).catch(() => undefined);
    pool.acquire({ workspaceId: 'manual-2', priority: 'interactive' }).catch(() => undefined);
    await flush();

    expect(pool.snapshot().waiting.map((entry) => entry.workspaceId)).toEqual([
      'manual-1',
      'manual-2',
      'child-1',
      'child-2',
    ]);
    holder.slot?.release();
    await flush();
    expect(pool.snapshot().active).toEqual(['manual-1']);
  });

  it('ignores a second release of the same slot', async () => {
    const pool = new InitializationSlotPool(() => 1);
    const first = track(pool.acquire({ workspaceId: 'a', priority: 'background' }));
    const second = track(pool.acquire({ workspaceId: 'b', priority: 'background' }));
    const third = track(pool.acquire({ workspaceId: 'c', priority: 'background' }));
    await flush();

    first.slot?.release();
    first.slot?.release();
    await flush();

    expect(second.slot).toBeDefined();
    expect(third.slot).toBeUndefined();
    expect(pool.snapshot().active).toEqual(['b']);
  });

  it('frees the slot when the holder releases it after its task throws', async () => {
    const pool = new InitializationSlotPool(() => 1);
    const run = async (workspaceId: string) => {
      const slot = await pool.acquire({ workspaceId, priority: 'background' });
      try {
        throw new Error('git failed');
      } finally {
        slot.release();
      }
    };
    await expect(run('a')).rejects.toThrow('git failed');
    await expect(run('b')).rejects.toThrow('git failed');
    expect(pool.snapshot()).toEqual({ active: [], waiting: [] });
  });

  it('reads the limit on each grant', async () => {
    let limit = 1;
    const pool = new InitializationSlotPool(() => limit);
    const first = track(pool.acquire({ workspaceId: 'a', priority: 'background' }));
    const second = track(pool.acquire({ workspaceId: 'b', priority: 'background' }));
    const third = track(pool.acquire({ workspaceId: 'c', priority: 'background' }));
    await flush();
    expect(second.slot).toBeUndefined();

    limit = 2;
    first.slot?.release();
    await flush();
    expect(second.slot).toBeDefined();
    expect(third.slot).toBeDefined();
  });

  it('treats a non-positive limit as one', async () => {
    const pool = new InitializationSlotPool(() => 0);
    const first = track(pool.acquire({ workspaceId: 'a', priority: 'background' }));
    const second = track(pool.acquire({ workspaceId: 'b', priority: 'background' }));
    await flush();
    expect(first.slot).toBeDefined();
    expect(second.slot).toBeUndefined();
  });

  it('removes an aborted waiter without granting it', async () => {
    const pool = new InitializationSlotPool(() => 1);
    const holder = track(pool.acquire({ workspaceId: 'holder', priority: 'background' }));
    const controller = new AbortController();
    const aborted = track(
      pool.acquire({ workspaceId: 'event', priority: 'background', signal: controller.signal })
    );
    const next = track(pool.acquire({ workspaceId: 'next', priority: 'background' }));
    await flush();

    const reason = new Error('run stopped');
    controller.abort(reason);
    await flush();
    expect(aborted.error).toBe(reason);
    expect(pool.snapshot().waiting.map((entry) => entry.workspaceId)).toEqual(['next']);

    holder.slot?.release();
    await flush();
    expect(next.slot).toBeDefined();
    expect(aborted.slot).toBeUndefined();
  });

  it('rejects at once when the signal is already aborted', async () => {
    const pool = new InitializationSlotPool(() => 1);
    const controller = new AbortController();
    controller.abort(new Error('gone'));
    await expect(
      pool.acquire({ workspaceId: 'a', priority: 'background', signal: controller.signal })
    ).rejects.toThrow('gone');
    expect(pool.snapshot()).toEqual({ active: [], waiting: [] });
  });

  it('notifies listeners on enqueue, grant, release and cancellation', async () => {
    const pool = new InitializationSlotPool(() => 1);
    const snapshots: InitializationQueueSnapshot[] = [];
    const unsubscribe = pool.onChange((snapshot) => snapshots.push(snapshot));
    const controller = new AbortController();

    const first = track(pool.acquire({ workspaceId: 'a', priority: 'background' }));
    track(pool.acquire({ workspaceId: 'b', priority: 'background', signal: controller.signal }));
    await flush();
    controller.abort();
    await flush();
    first.slot?.release();
    unsubscribe();
    pool.acquire({ workspaceId: 'c', priority: 'background' }).catch(() => undefined);

    expect(snapshots).toEqual([
      { active: ['a'], waiting: [] },
      { active: ['a'], waiting: [{ workspaceId: 'b', priority: 'background' }] },
      { active: ['a'], waiting: [] },
      { active: [], waiting: [] },
    ]);
  });

  it('keeps notifying after a listener throws', async () => {
    const pool = new InitializationSlotPool(() => 1);
    const seen: number[] = [];
    pool.onChange(() => {
      throw new Error('listener failed');
    });
    pool.onChange((snapshot) => seen.push(snapshot.active.length));
    const slot = await pool.acquire({ workspaceId: 'a', priority: 'background' });
    slot.release();
    expect(seen).toEqual([1, 0]);
  });
});
