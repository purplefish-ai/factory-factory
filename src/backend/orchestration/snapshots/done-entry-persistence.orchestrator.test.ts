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
    const write = createDoneEntryWriter({ recordDoneEntry }, logger);

    write('ws', '2026-12-15T10:00:00.000Z');
    write('ws', null);
    write('other', '2026-12-15T11:00:00.000Z');
    await vi.waitFor(() => expect(order).toHaveLength(2));
    // The second write for `ws` waits behind the first; other workspaces do not.
    expect(order).toEqual([
      ['ws', '2026-12-15T10:00:00.000Z'],
      ['other', '2026-12-15T11:00:00.000Z'],
    ]);
    releaseFirst();
    write('ws', 'fails');
    write('ws', '2026-12-15T12:00:00.000Z');
    await vi.waitFor(() => expect(order).toHaveLength(5));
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
});
