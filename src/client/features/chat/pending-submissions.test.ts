import { expect, it, vi } from 'vitest';
import type { QueueMessageInput } from '@/shared/websocket';
import type { PendingStore } from './pending-submission-storage';
import { PendingSession, type PromptStatus } from './pending-submissions';

const frame: QueueMessageInput = {
  type: 'queue_message',
  id: 'draft-id',
  text: 'one',
  generation: 'old',
  voiceMode: true,
  attachments: ['first', 'second'].map((id) => ({
    id,
    name: id,
    type: 'text/plain',
    data: 'YWJj',
    size: 3,
  })),
};
const status: PromptStatus = {
  capability: 'durable-human-prompts-v1',
  storageScope: 'local',
  generation: 'current',
  revision: 4,
  hold: null,
  attempts: [],
  submissions: [],
};

function fixture(initial: QueueMessageInput[] = [frame]) {
  const data = new Map(initial.map((row) => [row.id, row]));
  const store: PendingStore = {
    list: async () => structuredClone([...data.values()]),
    write: async (_scope, _session, message, previous) => {
      if (previous) {
        data.delete(previous);
      }
      data.set(message.id, structuredClone(message));
    },
    remove: async (_scope, _session, ids) => {
      for (const id of ids) {
        data.delete(id);
      }
    },
  };
  const sentQueueFrames: unknown[] = [];
  const lookup = vi.fn(
    async (_input: { sessionId: string; messageIds: string[] }): Promise<PromptStatus> => status
  );
  const resolve = vi.fn(async (): Promise<'resolved' | 'stale'> => 'resolved');
  const resume = vi.fn(async () => 'resolved' as const);
  const onChange = vi.fn();
  const settled = vi.fn();
  const open = () =>
    new PendingSession({
      sessionId: 'session',
      store,
      lookup,
      resolve,
      resume,
      send: (message, options) => {
        sentQueueFrames.push([message, options]);
        return true;
      },
      onChange,
      settled,
    });
  return { open, onChange, settled, lookup, resolve, resume, data, sentQueueFrames };
}

it('looks up pending IDs before any reconnect send', async () => {
  for (const committed of [true, false]) {
    const { open, lookup, data, sentQueueFrames } = fixture();
    const session = open();
    if (committed) {
      lookup.mockResolvedValue({
        ...status,
        submissions: [{ messageId: frame.id, revision: 1, disposition: 'queued' }],
      });
    }
    await session.refresh();
    expect(lookup).toHaveBeenLastCalledWith({ sessionId: 'session', messageIds: [frame.id] });
    expect(sentQueueFrames).toHaveLength(0);
    expect(data.size).toBe(committed ? 0 : 1);
    expect(session.view.missing).toEqual(committed ? [] : [frame]);
  }
});

it('recovers ordered attachments and voice through reload and replaces only by explicit action', async () => {
  const { open, sentQueueFrames, data } = fixture([]);
  const first = open();
  await first.refresh();
  await first.handoff!.save(frame);
  first.close();
  const next = open();
  await next.refresh();
  expect(sentQueueFrames).toHaveLength(0);
  await next.replace(frame.id);
  expect(sentQueueFrames).toEqual([
    [
      {
        ...frame,
        id: expect.any(String),
        generation: 'current',
        capability: status.capability,
        replaces: frame.id,
      },
      { queuePolicy: 'drop' },
    ],
  ]);
  expect(data.has(frame.id)).toBe(false);
  expect(data.size).toBe(1);
});

it('uses the displayed revision in two tabs and refetches after the losing decision', async () => {
  const { open, lookup, resolve } = fixture([]);
  const a = open(),
    b = open();
  const attempt = {
    id: 'attempt',
    revision: 6,
    messageIds: ['one'],
    text: 'one',
    canResolve: true,
  };
  lookup.mockResolvedValue({ ...status, hold: 'paused', attempts: [attempt] });
  await Promise.all([a.refresh(), b.refresh()]);
  resolve.mockResolvedValueOnce('resolved').mockResolvedValueOnce('stale');
  lookup.mockResolvedValue({ ...status, revision: 5 });
  await Promise.all([a.decide(attempt, 'continue'), b.decide(attempt, 'resend')]);
  expect(resolve.mock.calls).toEqual(
    ['continue', 'resend'].map((action) => [
      { sessionId: 'session', generation: 'current', id: 'attempt', revision: 6, action },
    ])
  );
  expect(a.view.attempts).toEqual([]);
  expect(b.view.attempts).toEqual([]);
});

it.each(['restore', 'interrupted-stop'])(
  'reauthorizes only the %s revision and generation the user reviewed',
  async (hold) => {
    const { open, lookup, resume } = fixture([]);
    const session = open();
    lookup.mockResolvedValue({ ...status, hold });
    await session.refresh();
    const reviewed = session.view;
    lookup.mockResolvedValue({ ...status, generation: 'changed', revision: 6, hold: 'authority' });
    await session.refresh();
    await reviewed.resume?.();
    expect(resume).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'session',
      generation: 'current',
      revision: 4,
    });
  }
);

it('bounds status requests and recognizes a replacement accepted in another tab', async () => {
  const rows = Array.from({ length: 257 }, (_, i) => ({ ...frame, id: String(i) }));
  const { open, lookup, data } = fixture(rows);
  lookup.mockImplementation(async ({ messageIds }) => ({
    ...status,
    submissions: messageIds.includes('256')
      ? [{ messageId: 'new', replaces: '256', revision: 0, disposition: 'queued' }]
      : [],
  }));
  await open().refresh();
  expect(lookup.mock.calls.map(([input]) => input.messageIds.length)).toEqual([0, 256, 1]);
  expect(data.has('256')).toBe(false);
  expect(data.size).toBe(256);
});

it('settles only confirmed or explicitly retired IDs', async () => {
  const { open, lookup, settled } = fixture([
    frame,
    { ...frame, id: 'confirmed' },
    { ...frame, id: 'replace' },
  ]);
  const session = open();
  lookup.mockResolvedValue({
    ...status,
    submissions: [{ messageId: 'confirmed', revision: 4, disposition: 'queued' }],
  });
  await session.refresh();
  expect(settled.mock.calls).toEqual([[['confirmed']]]);
  await session.discard(frame.id);
  await session.replace('replace');
  expect(settled.mock.calls).toEqual([[['confirmed']], [[frame.id]], [['replace']]]);
});

it('withdraws the old generation during stop even if an earlier lookup finishes late', async () => {
  const { open, lookup, onChange } = fixture();
  const session = open();
  await session.refresh();
  expect(session.handoff?.generation).toBe('current');
  expect(session.view.busy).toBe(false);
  const published: (string | undefined)[] = [];
  onChange.mockImplementation(() => published.push(session.handoff?.generation));
  const old = Promise.withResolvers<PromptStatus>();
  const stopped = { ...status, generation: 'next', revision: 5 };
  lookup.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ ...stopped, hold: 'stop' });
  const reading = session.refresh();
  await Promise.resolve();
  const stopping = session.refresh('stopping');
  expect(session.handoff).toBeUndefined();
  expect(session.view).toMatchObject({ busy: true, missing: [frame] });
  old.resolve(status);
  await Promise.all([reading, stopping]);
  expect(session.view.hold).toBe('stop');
  expect(session.view.busy).toBe(true);
  expect(published.every((generation) => generation === undefined)).toBe(true);
  lookup.mockResolvedValue({ ...stopped, revision: 6 });
  await session.refresh();
  expect(session.handoff?.generation).toBe('next');
  expect(session.view.hold).toBeNull();
  expect(session.view).toMatchObject({ busy: false, missing: [frame] });
});

it('withdraws the handoff before restarting a read across generations', async () => {
  const { open, lookup, onChange } = fixture(
    Array.from({ length: 257 }, (_, i) => ({ ...frame, id: String(i) }))
  );
  const session = open();
  await session.refresh();
  const published: (string | undefined)[] = [];
  onChange.mockImplementation(() => published.push(session.handoff?.generation));
  lookup.mockResolvedValueOnce(status).mockResolvedValue({ ...status, generation: 'next' });
  await session.refresh();
  expect(published).toEqual([undefined, 'next']);
});

it('explains unavailable actions after a failed status refresh', async () => {
  const { open, lookup, resume, data } = fixture();
  const session = open();
  lookup.mockResolvedValue({ ...status, hold: 'restore' });
  await session.refresh();
  lookup.mockRejectedValueOnce(new Error('offline'));
  await session.refresh();
  await session.view.resume?.();
  expect(session.view.error).toMatch(/action was not sent/i);
  await session.discard(frame.id);
  expect(resume).not.toHaveBeenCalled();
  expect(data.has(frame.id)).toBe(true);
});

it('clears old drafts before publishing a storage scope change', async () => {
  const { open, lookup, onChange, data } = fixture();
  const session = open();
  await session.refresh();
  expect(session.view.missing).toEqual([frame]);
  const visible: string[][] = [];
  onChange.mockImplementation(() => visible.push(session.view.missing.map((row) => row.id)));
  lookup.mockResolvedValue({ ...status, generation: 'new', storageScope: 'other' });
  await session.refresh();
  expect(visible).toEqual([[]]);
  expect(session.handoff).toBeUndefined();
  expect(data.has(frame.id)).toBe(true);
});

it('offers an explicit new conversation only for missing history and binds it to the displayed revision', async () => {
  const { lookup, open, resume, sentQueueFrames } = fixture([]);
  lookup.mockResolvedValue({ ...status, hold: 'missing' });
  const session = open();
  await session.refresh();
  expect(resume).not.toHaveBeenCalled();
  await session.view.startNew?.();
  expect(resume).toHaveBeenCalledWith({
    sessionId: 'session',
    generation: 'current',
    revision: 4,
    startNew: true,
  });
  lookup.mockResolvedValue({ ...status, revision: 5, hold: 'delivery' });
  await session.refresh();
  expect(session.view.startNew).toBeUndefined();
  await session.view.resume?.();
  expect(resume).toHaveBeenLastCalledWith({
    sessionId: 'session',
    generation: 'current',
    revision: 5,
  });
  expect(sentQueueFrames).toEqual([]);
});
