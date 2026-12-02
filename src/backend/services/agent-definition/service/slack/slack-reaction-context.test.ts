import { expect, it, vi } from 'vitest';
import {
  readSlackThreadMessages,
  resolveSlackReactionContext,
  type SlackReactionContextConfig,
  type SlackReactionContextEvent,
} from './slack-reaction-context';

const root = '1700000000.000100';
const target = '1700000001.000200';
const reaction = '1700000003.000300';
const newer = '1700000004.000100';
const event: SlackReactionContextEvent = {
  id: 'event',
  connectionId: 'connection',
  payload: {
    version: 1,
    provider: 'SLACK',
    workspaceId: 'T1',
    appId: 'A1',
    channelId: 'C1',
    action: 'reaction_added',
    actorId: 'U-reactor',
    emoji: 'mag',
    reactionTs: reaction,
    messageTs: target,
    occurredAt: '2023-11-14T22:13:23.000Z',
    observedAt: '2023-11-14T22:13:24.000Z',
    sourceUrl: 'https://slack.com/archives/C1/p1700000001000200',
  },
};
const config: SlackReactionContextConfig = {
  version: 1,
  channelIds: ['C1'],
  emoji: 'mag',
  promptTemplate: 'Explain the cause',
  includeThread: true,
  replyPolicy: 'READ_ONLY',
};
const binding = { channelId: 'C1', threadRootTs: root, reactionTs: reaction };
const credentials = async () => ({ token: 'xoxb-test', workspaceId: 'T1', appId: 'A1' });
const signal = new AbortController().signal;
const message = (ts: string, text: string, threadTs?: string) => ({
  type: 'message',
  user: 'U-author',
  ts,
  text,
  ...(threadTs === undefined ? {} : { thread_ts: threadTs }),
});
const lookup = (text = 'Target as fetched') => ({
  ok: true,
  type: 'message',
  channel: 'C1',
  message: message(target, text, root),
});
const page = (messages: unknown[], cursor?: string) => ({
  ok: true,
  messages,
  response_metadata: { next_cursor: cursor },
});

function responses(...bodies: unknown[]) {
  return vi.fn<typeof fetch>().mockImplementation(async () => Response.json(bodies.shift()));
}

it('fetches the exact target and captures the inclusive thread cutoff', async () => {
  const request = responses(
    lookup(),
    page([
      message(root, 'Thread root'),
      message(target, 'Target as fetched', root),
      message(reaction, 'Before reaction through exact cutoff', root),
      message(newer, 'Not until after reaction', root),
    ])
  );
  const result = await resolveSlackReactionContext(
    { event, config },
    { request, credentials },
    signal
  );
  expect(result).toMatchObject({
    status: 'RESOLVED',
    slackReaction: { threadRootTs: root, lastContextTs: reaction },
    context: [
      { text: expect.stringContaining('Message text reflects what Slack returned') },
      { text: expect.stringContaining('> Before reaction through exact cutoff') },
    ],
  });
  expect(JSON.stringify(result)).not.toContain('Not until after reaction');
  expect(JSON.stringify(result).match(/Target as fetched/g)).toHaveLength(1);
  expect(request.mock.calls.map(([url]) => String(url))).toEqual([
    `https://slack.com/api/reactions.get?channel=C1&timestamp=${target}`,
    `https://slack.com/api/conversations.replies?channel=C1&ts=${root}&latest=${reaction}&inclusive=true&limit=200`,
  ]);
});

it('honors the thread toggle', async () => {
  const request = responses(lookup());
  const result = await resolveSlackReactionContext(
    { event, config: { ...config, includeThread: false } },
    { request, credentials },
    signal
  );
  expect(result).toMatchObject({
    status: 'RESOLVED',
    slackReaction: { threadRootTs: root, lastContextTs: target },
    context: [{ text: expect.stringContaining('> Target as fetched') }],
  });
  expect(request).toHaveBeenCalledTimes(1);
});

it.each([
  ['without replies', undefined],
  ['with replies', target],
])('blocks reactions to a verification root %s', async (_label, threadTs) => {
  const verification = await resolveSlackReactionContext(
    { event, config: { ...config, includeThread: false } },
    {
      request: responses({
        ...lookup(),
        message: message(target, 'Factory Factory check abcd-efgh-jkmn', threadTs),
      }),
      credentials,
    },
    signal
  );
  expect(verification).toEqual({ status: 'VERIFICATION_MESSAGE' });
});

it.each([
  message(target, '', root),
  { ...message(target, ''), bot_id: 'B1', subtype: 'bot_message' },
])('keeps verification-shaped text on non-challenge messages', async (item) => {
  const text = 'Factory Factory check abcd-efgh-jkmn';
  const request = responses({ ...lookup(), message: { ...item, text } });
  const result = await resolveSlackReactionContext(
    { event, config: { ...config, includeThread: false } },
    { request, credentials },
    signal
  );
  expect(result).toMatchObject({
    status: 'RESOLVED',
    context: [{ text: expect.stringContaining(text) }],
  });
});

it('rejects a different returned target or one no longer accessible', async () => {
  const wrong = await resolveSlackReactionContext(
    { event, config },
    { request: responses({ ...lookup(), message: message(root, 'Wrong message') }), credentials },
    signal
  );
  const deleted = await resolveSlackReactionContext(
    { event, config },
    { request: responses({ ok: false, error: 'message_not_found' }), credentials },
    signal
  );
  expect(wrong).toMatchObject({ status: 'FAILED', reasonCode: 'SLACK_CONTEXT_FAILED' });
  expect(deleted).toMatchObject({ status: 'FAILED', retryable: false });
});

it('accepts an explicit historical cursor within the same linked thread', async () => {
  const request = responses(page([message(root, 'Root'), message(target, 'Past reply', root)]));
  const result = await readSlackThreadMessages(
    { binding, after: root, limit: 25 },
    request,
    'token',
    signal
  );
  expect(result).toMatchObject({
    status: 'OK',
    messages: [{ ts: target, text: 'Past reply' }],
  });
  expect(String(request.mock.calls[0]?.[0])).toContain(`ts=${root}&oldest=${root}`);
});

it('keeps the focus when Slack thread pagination reaches the startup cap', async () => {
  const request = responses(
    lookup(),
    page([message(root, 'Thread root')], 'cursor'),
    ...Array.from({ length: 3 }, () => page([], 'cursor')),
    page([message(reaction, 'Fifth-page reply', root)], 'cursor')
  );
  const result = await resolveSlackReactionContext(
    { event, config },
    { request, credentials },
    signal
  );
  expect(result).toMatchObject({
    status: 'RESOLVED',
    slackReaction: { threadRootTs: root, lastContextTs: reaction },
    context: [
      { text: expect.stringContaining('> Target as fetched') },
      { text: expect.stringContaining('The thread exceeded the startup read limit.') },
    ],
  });
  expect(request).toHaveBeenCalledTimes(6);
  expect(JSON.stringify(result)).toContain('Fifth-page reply');
});

it('starts live reads after reaction and returns a cursor without skipping replies', async () => {
  const later = '1700000005.000100';
  const first = responses(
    page([
      message(root, 'Root'),
      message(newer, 'New reply', root),
      message(later, 'Next reply', root),
    ])
  );
  expect(await readSlackThreadMessages({ binding, limit: 1 }, first, 'token', signal)).toEqual({
    status: 'OK',
    messages: [
      {
        ts: newer,
        authorId: 'U-author',
        text: 'New reply',
        permalink: expect.stringContaining('thread_ts=1700000000.000100'),
      },
    ],
    nextAfter: newer,
    hasMore: true,
  });
  expect(String(first.mock.calls[0]?.[0])).toContain(`oldest=${reaction}`);
  const next = responses(page([message(later, 'Next reply', root)]));
  expect(
    await readSlackThreadMessages({ binding, after: newer, limit: 1 }, next, 'token', signal)
  ).toMatchObject({
    status: 'OK',
    messages: [{ ts: later, text: 'Next reply' }],
    hasMore: false,
  });
  expect(String(next.mock.calls[0]?.[0])).toContain(`oldest=${newer}`);
});

it('reports missing scope and rate limits without leaking Slack payloads', async () => {
  const missingScope = responses({ ok: false, error: 'missing_scope', token: 'secret' });
  await expect(
    readSlackThreadMessages({ binding, limit: 25 }, missingScope, 'token', signal)
  ).resolves.toEqual({ status: 'MISSING_SCOPE' });
  const rateLimited = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(null, { status: 429, headers: { 'Retry-After': '5' } }));
  await expect(
    readSlackThreadMessages({ binding, limit: 25 }, rateLimited, 'token', signal)
  ).resolves.toEqual({ status: 'RATE_LIMITED', retryAfterMs: 5000 });
});
