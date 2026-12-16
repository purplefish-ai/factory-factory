import { expect, expectTypeOf, it } from 'vitest';
import {
  type BatchMessage,
  type BatchSubject,
  type SlackCollection,
  partition,
  readyAt,
} from './agent-collection';

const root: BatchMessage = {
  version: 1,
  provider: 'SLACK',
  action: 'message',
  workspaceId: 'T1',
  appId: 'A1',
  channelId: 'C1',
  actorId: 'U1',
  actorType: 'HUMAN',
  subtype: null,
  eventTs: '1731430000.00000000000000000001',
  threadTs: null,
  text: 'A',
  occurredAt: '2026-12-16T00:00:00.000Z',
  observedAt: '2026-12-16T00:00:00.000Z',
  sourceUrl: 'https://slack.com/archives/C1/p1',
};
const correction = { ...root, eventTs: '1731430000.00000000000000000002', text: 'B' };
const reply = {
  ...root,
  actorId: 'U2',
  eventTs: '1731430001.001',
  threadTs: root.eventTs,
  text: 'C',
};

function groups(mode: SlackCollection['groupBy']) {
  const groups = Map.groupBy([root, correction, reply], (message) => partition(message, mode));
  return Array.from(groups.values(), (messages) =>
    messages.map((message) => message.text).join('')
  );
}

it('groups a root, a standalone correction and another author’s reply by the selected scope', () => {
  expect(groups('THREAD')).toEqual(['AC', 'B']);
  expect(groups('SENDER')).toEqual(['AB', 'C']);
  expect(groups('CHANNEL')).toEqual(['ABC']);
});

it('keeps one sender’s replies together within a thread and separate from top-level posts', () => {
  const sender = (message: BatchMessage) => partition(message, 'SENDER');
  const ownReply = { ...reply, actorId: root.actorId };
  expect(sender(ownReply)).toBe(sender({ ...ownReply, eventTs: '1731430002.001' }));
  expect(sender(ownReply)).not.toBe(sender(reply));
  expect(sender(ownReply)).not.toBe(sender({ ...ownReply, threadTs: correction.eventTs }));
  expect(sender(ownReply)).not.toBe(sender(root));
  expect(sender({ ...root, threadTs: root.eventTs })).toBe(sender(root));
});

it.each(['THREAD', 'SENDER', 'CHANNEL'] as const)(
  'isolates installations and channels in %s mode',
  (mode) => {
    const key = partition(root, mode);
    for (const scope of [{ workspaceId: 'T2' }, { appId: 'A2' }, { channelId: 'C2' }]) {
      expect(partition({ ...root, ...scope }, mode)).not.toBe(key);
    }
    expect(partition({ ...root, appId: 'A1:X' }, mode)).not.toBe(
      partition({ ...root, channelId: 'X:C1' }, mode)
    );
  }
);

it('extends the quiet deadline from the last receipt but caps it from the first receipt', () => {
  const policy: SlackCollection = { groupBy: 'THREAD', quietSeconds: 15, maxSeconds: 120 };
  expect(readyAt(0, 12_000, policy)).toBe(27_000);
  expect(readyAt(0, 119_000, policy)).toBe(120_000);
  expect(readyAt(250, 119_250, policy)).toBe(120_250);
});

it('keeps the classifier input limited to ordered roles and text', () => {
  expectTypeOf<BatchSubject>().toEqualTypeOf<{
    kind: 'SLACK_BATCH';
    messages: { role: 'TRIGGER' | 'CONTINUATION'; text: string }[];
  }>();
});
