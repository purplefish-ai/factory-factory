import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { slackThreadDeliveryAccessor } from '@/backend/services/agent-definition/resources/slack/slack-thread-delivery.accessor';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';

let db: IntegrationDatabase;
let accessor: typeof slackThreadDeliveryAccessor;
let createSlackDeliveryService: typeof import('./slack-delivery.service').createSlackDeliveryService;
let bindingId: string;
let runId: string;
let projectId: string;
let agentId: string;
const now = new Date('2026-12-01T17:00:00.000Z');

beforeAll(async () => {
  db = await createIntegrationDatabase();
  ({ slackThreadDeliveryAccessor: accessor } = await vi.importActual<
    typeof import('@/backend/services/agent-definition/resources/slack/slack-thread-delivery.accessor')
  >('@/backend/services/agent-definition/resources/slack/slack-thread-delivery.accessor'));
  ({ createSlackDeliveryService } = await vi.importActual<
    typeof import('./slack-delivery.service')
  >('./slack-delivery.service'));
}, 30_000);

afterAll(async () => {
  await destroyIntegrationDatabase(db);
});

beforeEach(async () => {
  await db.prisma.agentDefinition.deleteMany();
  await db.prisma.agentConnection.deleteMany();
  await db.prisma.agentConnection.create({
    data: {
      id: 'slack',
      provider: 'SLACK',
      externalId: 'T1',
      name: 'Team',
      appId: 'A1',
      credentialsEncrypted: 'ciphertext',
      isEnabled: true,
    },
  });
  const project = await db.prisma.project.create({
    data: { name: 'Factory', slug: crypto.randomUUID(), repoPath: '/r', worktreeBasePath: '/w' },
  });
  projectId = project.id;
  const agent = await db.prisma.agentDefinition.create({
    data: { name: 'Investigate', instructions: 'Find the cause', projectId },
  });
  agentId = agent.id;
  const run = await db.prisma.agentRun.create({
    data: {
      agentDefinitionId: agent.id,
      idempotencyKey: 'test',
      definitionSnapshot: {},
      input: {},
      slackThreadBinding: {
        create: {
          threadKey: crypto.randomUUID(),
          attempt: 1,
          connectionId: 'slack',
          workspaceId: 'T1',
          appId: 'A1',
          channelId: 'C1',
          threadRootTs: '100.001',
          messageTs: '100.001',
          reactionTs: '101.001',
          emoji: 'mag',
          reactorId: 'U1',
          canReply: true,
          notifyOutcome: true,
          notifyQuestion: true,
        },
      },
    },
    include: { slackThreadBinding: true },
  });
  runId = run.id;
  bindingId = run.slackThreadBinding?.id ?? '';
});

function claim(deliveryKey = 'answer', contentDigest = 'digest', at = now) {
  return accessor.claimThread({ bindingId, deliveryKey, contentDigest, kind: 'QUESTION', now: at });
}

it('posts a forwarding notice once even when the agent itself is read only', async () => {
  const request = vi.fn<typeof fetch>(async () =>
    Response.json({ ok: true, channel: 'C1', ts: '102.123456' })
  );
  const service = createSlackDeliveryService(() => 'xoxb-pilot', request);
  const binding = {
    id: bindingId,
    connectionId: 'slack',
    workspaceId: 'T1',
    appId: 'A1',
    channelId: 'C1',
    threadRootTs: '100.001',
    reactorId: 'U1',
    canReply: false,
    notifyOutcome: false,
    notifyQuestion: false,
    ffWorkspaceId: 'workspace',
    triggerLabel: 'Investigate',
  };
  const input = {
    binding,
    deliveryKey: '1:1:0',
    authorize: async () => binding,
    signal: new AbortController().signal,
  };

  await service.postFollowupNotice({ ...input, authorize: () => Promise.resolve(null) });
  expect(request).not.toHaveBeenCalled();
  await service.postFollowupNotice(input);
  await service.postFollowupNotice(input);

  expect(request).toHaveBeenCalledOnce();
  expect(request.mock.calls[0]?.[1]?.body).toEqual(
    expect.stringContaining('"thread_ts":"100.001"')
  );
  expect(await db.prisma.agentSlackDelivery.findFirst({ where: { bindingId } })).toMatchObject({
    lane: 'FOLLOWUP_NOTICE',
    status: 'SENT',
    slackChannelId: 'C1',
    slackMessageTs: '102.123456',
  });
});

it('claims a single attempt across concurrent calls and rejects a changed reply', async () => {
  const [a, b] = await Promise.all([claim(), claim()]);
  expect([a.claimed, b.claimed].filter(Boolean)).toHaveLength(1);
  expect(a.row.id).toBe(b.row.id);
  await expect(claim('answer', 'modified')).rejects.toMatchObject({ code: 'CONFLICT' });
});

it('exposes uncertain thread delivery until review while leaving outcome DMs independent', async () => {
  const { row } = await claim();
  const later = new Date(now.getTime() + 60_000);
  await accessor.expireSending(later);
  await expect(claim()).resolves.toMatchObject({ claimed: false, row: { status: 'UNCERTAIN' } });
  await expect(claim('second')).rejects.toMatchObject({ code: 'CONFLICT' });

  await db.prisma.agentRun.update({
    where: { id: runId },
    data: { status: 'FAILED', completedAt: now },
  });
  await accessor.discoverNotifications(later);
  const [dm] = await accessor.dueNotifications(later);
  expect(dm).toMatchObject({ lane: 'OUTCOME_DM', binding: { runId } });
  if (!dm) {
    throw new Error('Expected outcome DM');
  }
  await expect(accessor.claimNotification(dm.id, later)).resolves.toMatchObject({
    status: 'SENDING',
  });

  await expect(
    accessor.markReviewed({ projectId: 'other', agentId, runId, deliveryId: row.id })
  ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await accessor.markReviewed({ projectId, agentId, runId, deliveryId: row.id });
  await expect(claim('second', 'second-digest', later)).resolves.toMatchObject({ claimed: true });
  await expect(claim()).resolves.toMatchObject({ claimed: false, row: { status: 'REVIEWED' } });
});

it('discovers each durable outcome and confirmed question once across cycles', async () => {
  const { row } = await claim();
  await accessor.settle(
    row,
    {
      status: 'SENT',
      slackChannelId: 'C1',
      slackMessageTs: '102.001',
      permalink: 'https://slack.com/archives/C1/p102001',
    },
    now
  );
  await db.prisma.agentRun.update({
    where: { id: runId },
    data: { status: 'COMPLETED', completedAt: now },
  });
  await accessor.discoverNotifications(now);
  await accessor.discoverNotifications(now);
  expect((await accessor.dueNotifications(now)).map((delivery) => delivery.lane).sort()).toEqual([
    'OUTCOME_DM',
    'QUESTION_DM',
  ]);
});

it('fences stale settlement after the send deadline and honors retry timing', async () => {
  const { row } = await claim();
  const delay = 5000;
  await accessor.settle(
    row,
    { status: 'RETRYABLE', reasonCode: 'SLACK_POST_RATE_LIMITED', retryAfterMs: delay },
    now
  );
  await expect(claim()).resolves.toMatchObject({ claimed: false, row: { status: 'RETRYABLE' } });
  const later = new Date(now.getTime() + delay);
  const retry = await claim('answer', 'digest', later);
  expect(retry).toMatchObject({ claimed: true, row: { attemptGeneration: 2 } });
  await accessor.settle(row, { status: 'FAILED', reasonCode: 'SLACK_POST_MISSING_SCOPE' }, later);
  await expect(claim('answer', 'digest', later)).resolves.toMatchObject({
    claimed: false,
    row: { status: 'SENDING', attemptGeneration: 2 },
  });
});

function currentAddress() {
  return {
    id: bindingId,
    connectionId: 'slack',
    workspaceId: 'T1',
    appId: 'A1',
    channelId: 'C1',
    threadRootTs: '100.001',
    reactorId: 'U1',
    canReply: true,
    notifyOutcome: true,
    notifyQuestion: true,
    ffWorkspaceId: null,
    triggerLabel: 'Investigate',
  };
}

it('rechecks the live binding and connection before calling Slack', async () => {
  const request = vi.fn<typeof fetch>();
  const service = createSlackDeliveryService(() => 'token', request);
  const input = { message: 'We found the cause', kind: 'FINAL' as const, replyKey: 'result' };

  await expect(
    service.replyToThread({ binding: currentAddress(), input, authorize: async () => null })
  ).resolves.toMatchObject({ status: 'SUPPRESSED', reasonCode: 'SLACK_THREAD_REPLY_REVOKED' });
  await db.prisma.agentConnection.update({ where: { id: 'slack' }, data: { appId: 'A2' } });
  await expect(
    service.replyToThread({
      binding: currentAddress(),
      input: { ...input, replyKey: 'after-reconnect' },
      authorize: async () => currentAddress(),
    })
  ).resolves.toMatchObject({ status: 'SUPPRESSED', reasonCode: 'SLACK_THREAD_NOT_CONNECTED' });
  expect(request).not.toHaveBeenCalled();
});

it('notifies a launch failure once without a reachable URL or initial session', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ ok: true, channel: 'D1', ts: '102.001' }));
  const service = createSlackDeliveryService(() => 'token', request);
  await db.prisma.agentRun.update({
    where: { id: runId },
    data: { status: 'FAILED', completedAt: new Date() },
  });
  const options = {
    readCurrent: async () => currentAddress(),
    origin: undefined,
    signal: new AbortController().signal,
  };
  await service.reconcileNotifications(options);
  await service.reconcileNotifications(options);
  expect(request).toHaveBeenCalledTimes(1);
  const [, config] = request.mock.calls[0] ?? [];
  expect(JSON.parse(String(config?.body))).toEqual({
    channel: 'U1',
    text: `Factory Factory · Investigate could not finish.
Factory Factory run ${runId}`,
    unfurl_links: false,
    unfurl_media: false,
  });
  expect((await db.prisma.agentRun.findUniqueOrThrow({ where: { id: runId } })).status).toBe(
    'FAILED'
  );
});

it('cannot dispatch a reply after its send claim has been reconciled', async () => {
  const request = vi.fn<typeof fetch>();
  const service = createSlackDeliveryService(() => 'token', request);
  await expect(
    service.replyToThread({
      binding: currentAddress(),
      input: { message: 'Finding', kind: 'FINDING', replyKey: 'stalled' },
      authorize: async () => {
        await accessor.expireSending(new Date(Date.now() + 60_000));
        return currentAddress();
      },
    })
  ).resolves.toMatchObject({ status: 'UNCERTAIN' });
  expect(request).not.toHaveBeenCalled();
});

it('suppresses outcome DMs for canceled runs', async () => {
  const request = vi.fn<typeof fetch>();
  const service = createSlackDeliveryService(() => 'token', request);
  await db.prisma.agentRun.update({
    where: { id: runId },
    data: { status: 'CANCELLED', completedAt: new Date() },
  });
  await service.reconcileNotifications({
    readCurrent: async () => currentAddress(),
    origin: undefined,
    signal: new AbortController().signal,
  });
  expect(request).not.toHaveBeenCalled();
  expect(await db.prisma.agentSlackDelivery.count({ where: { bindingId } })).toBe(0);
});

it('holds new thread replies during Slack cooldown without leaving an abandoned retry in the way', async () => {
  const { row } = await claim();
  const retryAfterMs = 5000;
  await accessor.settle(
    row,
    {
      status: 'RETRYABLE',
      reasonCode: 'SLACK_POST_RATE_LIMITED',
      retryAfterMs,
    },
    now
  );
  await expect(claim('another', 'digest-2')).rejects.toMatchObject({
    code: 'CONFLICT',
    message: expect.stringContaining('rate-limited'),
  });
  const allowedAt = new Date(now.getTime() + retryAfterMs);
  await expect(claim('another', 'digest-2', allowedAt)).resolves.toMatchObject({ claimed: true });
});
