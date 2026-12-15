import { describe, expect, it, vi } from 'vitest';
import { createDoneEntryWriter } from './done-entry-persistence.orchestrator';

describe('createDoneEntryWriter', () => {
  it('writes one workspace in order and keeps going after a failure', async () => {
    const order: Array<[string, string | null]> = [];
    let releaseFirst!: () => void;
    const recordDoneEntry = vi.fn((workspaceId: string, doneSince: string | null) => {
      order.push([workspaceId, doneSince]);
      if (order.length === 1) {
        return new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      if (doneSince === 'fails') {
        return Promise.reject(new Error('locked'));
      }
      return Promise.resolve();
    });
    const logger = { warn: vi.fn() };
    const writer = createDoneEntryWriter({ recordDoneEntry }, logger);

    writer.write('ws', '2026-12-15T10:00:00.000Z');
    writer.write('ws', null);
    writer.write('other', '2026-12-15T11:00:00.000Z');
    await vi.waitFor(() => expect(order).toHaveLength(2));
    // The second write for `ws` waits behind the first; other workspaces do not.
    expect(order).toEqual([
      ['ws', '2026-12-15T10:00:00.000Z'],
      ['other', '2026-12-15T11:00:00.000Z'],
    ]);
    releaseFirst();
    writer.write('ws', 'fails');
    writer.write('ws', '2026-12-15T12:00:00.000Z');
    await writer.drain();
    expect(order.slice(2)).toEqual([
      ['ws', null],
      ['ws', 'fails'],
      ['ws', '2026-12-15T12:00:00.000Z'],
    ]);
    expect(logger.warn).toHaveBeenCalledWith('Failed to persist Done entry', {
      workspaceId: 'ws',
      error: 'locked',
    });
  });

  it('drains writes queued while it waits, so shutdown leaves the latest value stored', async () => {
    const stored = new Map<string, string | null>();
    let releaseFirst!: () => void;
    let calls = 0;
    const recordDoneEntry = vi.fn(async (workspaceId: string, doneSince: string | null) => {
      calls += 1;
      if (calls === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      stored.set(workspaceId, doneSince);
    });
    const writer = createDoneEntryWriter({ recordDoneEntry }, { warn: vi.fn() });

    writer.write('ws', '2026-12-15T10:00:00.000Z');
    let drained = false;
    const drain = writer.drain().then(() => {
      drained = true;
    });
    // A quick exit and reentry while the first write is still in flight.
    writer.write('ws', null);
    writer.write('ws', '2026-12-15T10:05:00.000Z');
    await vi.waitFor(() => expect(calls).toBe(1));
    expect(drained).toBe(false);
    releaseFirst();
    await drain;
    expect(stored.get('ws')).toBe('2026-12-15T10:05:00.000Z');
    await expect(writer.drain()).resolves.toBeUndefined();
  });
});
