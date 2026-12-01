import { describe, expect, it, vi } from 'vitest';

vi.mock('@/backend/services/logger.service', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { InitializationSlotPool } from '@/backend/orchestration/workspace-lifecycle/init-queue/workspace-init-slots';
import { subscribeInitQueuePublication } from './init-queue-publication.orchestrator';

describe('subscribeInitQueuePublication', () => {
  it('publishes changed positions on enqueue, grant, interactive arrival and release', async () => {
    const pool = new InitializationSlotPool(() => 1);
    const store = { publishInitQueuePosition: vi.fn() };
    const unsubscribe = subscribeInitQueuePublication(pool, store);

    const running = await pool.acquire({ workspaceId: 'running', priority: 'background' });
    const childOne = pool.acquire({ workspaceId: 'child-1', priority: 'background' });
    pool.acquire({ workspaceId: 'child-2', priority: 'background' }).catch(() => undefined);
    expect(store.publishInitQueuePosition.mock.calls).toEqual([
      ['child-1', 0],
      ['child-2', 1],
    ]);

    store.publishInitQueuePosition.mockClear();
    pool.acquire({ workspaceId: 'manual', priority: 'interactive' }).catch(() => undefined);
    expect(store.publishInitQueuePosition.mock.calls).toEqual([
      ['manual', 0],
      ['child-1', 1],
      ['child-2', 2],
    ]);

    store.publishInitQueuePosition.mockClear();
    running.release();
    expect(store.publishInitQueuePosition.mock.calls).toEqual([
      ['child-1', 0],
      ['child-2', 1],
      ['manual', null],
    ]);

    unsubscribe();
    store.publishInitQueuePosition.mockClear();
    (await Promise.race([childOne, Promise.resolve(null)]))?.release();
    expect(store.publishInitQueuePosition).not.toHaveBeenCalled();
  });

  it('publishes the queue as it stands when it subscribes', async () => {
    const pool = new InitializationSlotPool(() => 1);
    await pool.acquire({ workspaceId: 'running', priority: 'background' });
    pool.acquire({ workspaceId: 'waiting', priority: 'background' }).catch(() => undefined);
    const store = { publishInitQueuePosition: vi.fn() };

    subscribeInitQueuePublication(pool, store);

    expect(store.publishInitQueuePosition.mock.calls).toEqual([['waiting', 0]]);
  });
});
