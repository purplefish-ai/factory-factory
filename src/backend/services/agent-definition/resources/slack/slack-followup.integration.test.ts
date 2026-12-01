import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { SlackFollowupInbox } from '@/backend/services/agent-definition';
import { validatedIntent } from '@/backend/services/agent-definition/resources/testing/agent-ledger.test-support';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';

let db: IntegrationDatabase;
let runtime: typeof import('../../index');
let inbox: SlackFollowupInbox;
let definitionId: string;
let triggerId: string;
let bindingId: string;
let projectId: string;
const runId = 'slack-run';

const address = {
  connectionId: 'slack',
  workspaceId: 'T1',
  appId: 'A1',
  channelId: 'C1',
  threadRootTs: '100.0001',
};

beforeAll(async () => {
  db = await createIntegrationDatabase();
  runtime = await vi.importActual<typeof import('../../index')>('../../index');
  const [{ sessionDataService }, { workspaceDataService }] = await Promise.all([
    vi.importActual<typeof import('@/backend/services/session')>('@/backend/services/session'),
    vi.importActual<typeof import('@/backend/services/workspace')>('@/backend/services/workspace'),
  ]);
  inbox = runtime.createSlackFollowupInbox(async (route, tx) => {
    const [workspace, sessionWorkspaceId, sessionOrigin] = await Promise.all([
      workspaceDataService.readEventOriginWithWorkspaceStatus(
        { ...route.workspaceLink, originalSessionId: route.sessionId },
        tx
      ),
      sessionDataService.findWorkspaceIdForSession(route.sessionId, tx),
      sessionDataService.findEventSessionOriginIdentity(route.sessionId, tx),
    ]);
    return (
      workspace?.workspaceStatus === 'READY' &&
      workspace.origin.workspaceState === 'LIVE' &&
      workspace.origin.runId === route.runId &&
      sessionWorkspaceId === route.workspaceLink.workspaceId &&
      sessionOrigin?.runId === route.runId &&
      sessionOrigin.sessionId === route.sessionId &&
      sessionOrigin.workspaceId === route.workspaceLink.workspaceId
    );
  });
}, 30_000);

afterAll(async () => destroyIntegrationDatabase(db));

beforeEach(async () => {
  await db.prisma.agentDefinition.deleteMany();
  await db.prisma.agentConnection.deleteMany();
  await db.prisma.agentSessionLaunchOrigin.deleteMany();
  await db.prisma.workspaceLaunchOrigin.deleteMany();
  await db.prisma.workspace.deleteMany();
  await db.prisma.project.deleteMany();
  const project = await db.prisma.project.create({
    data: { name: 'Factory', slug: 'project', repoPath: '/repo', worktreeBasePath: '/worktrees' },
  });
  projectId = project.id;
  const workspace = await db.prisma.workspace.create({
    data: {
      id: 'local-workspace',
      projectId,
      name: 'Run',
      status: 'READY',
      creationSource: 'EVENT_AGENT',
      creationMetadata: {
        version: 1,
        runId,
        reservedSessionId: 'session',
        initialMessageId: 'initial',
      },
    },
  });
  await db.prisma.workspaceLaunchOrigin.create({
    data: { runId, workspaceId: workspace.id, projectId },
  });
  await db.prisma.agentSession.create({
    data: { id: 'session', workspaceId: workspace.id, workflow: 'event', provider: 'CLAUDE' },
  });
  await db.prisma.agentSessionLaunchOrigin.create({
    data: { runId, workspaceId: workspace.id, sessionId: 'session', execution: {} },
  });
  await db.prisma.agentConnection.create({
    data: {
      id: address.connectionId,
      provider: 'SLACK',
      externalId: address.workspaceId,
      name: 'Slack',
      appId: address.appId,
      credentialsEncrypted: 'bot',
      appCredentialsEncrypted: 'app',
      sourceState: { create: { isReady: true } },
    },
  });
  const definition = await db.prisma.agentDefinition.create({
    data: {
      projectId: project.id,
      name: 'Investigate',
      instructions: 'Find the cause',
      isEnabled: true,
      validatedIntent: validatedIntent(),
      slackReactionSettings: { version: 1, forwardThreadReplies: true },
    },
  });
  definitionId = definition.id;
  const trigger = await db.prisma.agentTrigger.create({
    data: {
      agentDefinitionId: definition.id,
      connectionId: address.connectionId,
      type: 'SLACK_REACTION',
      description: 'Investigate using mag',
      config: {
        version: 1,
        channelIds: [address.channelId],
        emoji: 'mag',
        promptTemplate: 'Investigate the report',
        reactorIds: ['U1'],
      },
      isEnabled: true,
      isConfigured: true,
      activationState: 'ACTIVE',
      activationGeneration: 2,
      activationBoundary: {
        provider: 'SLACK',
        workspaceId: address.workspaceId,
        appId: address.appId,
        channels: [{ channelId: address.channelId, eventTs: '95.0001' }],
      },
    },
  });
  triggerId = trigger.id;
  const run = await db.prisma.agentRun.create({
    data: {
      id: runId,
      agentDefinitionId: definition.id,
      triggerId: trigger.id,
      idempotencyKey: 'reaction',
      definitionSnapshot: {},
      input: {},
      workspaceId: workspace.id,
      reservedWorkspaceId: workspace.id,
      reservedSessionId: 'session',
      slackThreadBinding: {
        create: {
          ...address,
          threadKey: 'stable-thread',
          attempt: 1,
          messageTs: address.threadRootTs,
          reactionTs: '101.0001',
          emoji: 'mag',
          reactorId: 'U1',
          canReply: false,
          notifyOutcome: true,
          notifyQuestion: false,
        },
      },
    },
    include: { slackThreadBinding: true },
  });
  bindingId = run.slackThreadBinding?.id ?? '';
});

async function notice() {
  await db.prisma.agentSlackDelivery.create({
    data: {
      bindingId,
      lane: 'FOLLOWUP_NOTICE',
      kind: 'FOLLOWUP_NOTICE',
      deliveryKey: '2:1:0',
      status: 'SENT',
      slackChannelId: address.channelId,
      slackMessageTs: '102.000100',
    },
  });
}

function message(replyTs = '103.0001', actorId = 'U1', providerEventId = `event-${replyTs}`) {
  return {
    connectionId: address.connectionId,
    providerEventId,
    payload: {
      version: 1 as const,
      provider: 'SLACK' as const,
      action: 'message' as const,
      workspaceId: address.workspaceId,
      appId: address.appId,
      channelId: address.channelId,
      actorId,
      actorType: 'HUMAN' as const,
      eventTs: replyTs,
      threadTs: address.threadRootTs,
      text: 'The timeout was enabled yesterday.',
      subtype: null,
      occurredAt: new Date().toISOString(),
      observedAt: new Date().toISOString(),
      sourceUrl: 'https://slack.com/archives/C1/p1030001',
    },
  };
}

it('only routes exact registered threads and exposes the verified disclosure receipt', async () => {
  expect(inbox).toBeDefined();
  expect(await inbox.routes({ ...address, appId: 'OTHER' })).toEqual({
    registered: false,
    candidates: [],
  });
  await expect(inbox.dueNotices(new Date())).resolves.toMatchObject({
    candidates: [{ id: bindingId, sessionId: 'session', deliveryKey: '2:1:0', noticeTs: null }],
    nextCursor: null,
  });
  await notice();
  await expect(inbox.dueNotices(new Date())).resolves.toEqual({ candidates: [], nextCursor: null });
  await expect(inbox.routes(address)).resolves.toMatchObject({
    registered: true,
    candidates: [
      { id: bindingId, sessionId: 'session', noticeTs: '102.000100', reactorIds: ['U1'] },
    ],
  });
});

it('keeps unready workspaces from filling a notice page and still requires launch provenance', async () => {
  const unready = Array.from({ length: 20 }, (_, index) => `0-unready-${index}`);
  await db.prisma.workspace.createMany({
    data: unready.map((id) => ({ id, projectId, name: id, status: 'NEW' })),
  });
  await db.prisma.agentRun.createMany({
    data: unready.map((id) => ({
      id,
      agentDefinitionId: definitionId,
      triggerId,
      idempotencyKey: id,
      definitionSnapshot: {},
      input: {},
      workspaceId: id,
      reservedWorkspaceId: id,
      reservedSessionId: id,
    })),
  });
  await db.prisma.agentSlackThreadBinding.createMany({
    data: unready.map((id) => ({
      ...address,
      id,
      runId: id,
      threadKey: id,
      attempt: 1,
      messageTs: address.threadRootTs,
      reactionTs: '101.0001',
      emoji: 'mag',
      reactorId: 'U1',
      canReply: false,
      notifyOutcome: true,
      notifyQuestion: false,
    })),
  });
  const now = new Date();
  expect(await inbox.dueNotices(now)).toMatchObject({
    candidates: [{ id: bindingId }],
    nextCursor: null,
  });

  const denyOrigin = vi.fn(async () => false);
  const denyingInbox = runtime.createSlackFollowupInbox(denyOrigin);
  expect(await denyingInbox.dueNotices(now)).toEqual({ candidates: [], nextCursor: null });
  expect(denyOrigin).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: bindingId }),
    expect.anything()
  );
});

it('retries a reviewed current notice and fences old notice attempts and revisions', async () => {
  const { slackThreadDeliveryAccessor: delivery } = await vi.importActual<
    typeof import('./slack-thread-delivery.accessor')
  >('./slack-thread-delivery.accessor');
  const key = '2:1:0';
  const first = await delivery.claimFollowupNotice(bindingId, key, new Date());
  if (!first) {
    throw new Error('Expected first notice attempt');
  }
  const review = { projectId, agentId: definitionId, runId, deliveryId: first.id };
  const uncertain = { status: 'UNCERTAIN', reasonCode: 'SLACK_POST_UNCONFIRMED' } as const;
  await delivery.settle(first, uncertain, new Date());
  await expect(delivery.claimFollowupNotice(bindingId, key, new Date())).resolves.toBeNull();

  await runtime.slackDeliveryService.markReviewed(review);
  const retry = await delivery.claimFollowupNotice(bindingId, key, new Date());
  expect(retry).toMatchObject({ id: first.id, attemptGeneration: 2, status: 'SENDING' });
  if (!retry) {
    throw new Error('Expected reviewed notice to retry');
  }
  await expect(delivery.settle(first, uncertain, new Date())).resolves.toMatchObject({
    status: 'SENDING',
  });
  await delivery.settle(retry, uncertain, new Date());
  await db.prisma.agentConnection.update({
    where: { id: address.connectionId },
    data: { slackFollowupRevision: { increment: 1 } },
  });
  await expect(runtime.slackDeliveryService.markReviewed(review)).rejects.toMatchObject({
    code: 'CONFLICT',
  });
});

it('consumes a blank reply to a registered thread without saving Slack input', async () => {
  const { candidates } = await inbox.routes(address);
  const event = message();
  event.payload.text = '   ';
  await expect(
    inbox.admit({
      event,
      candidates,
      selection: candidates[0] ?? null,
      reason: null,
      now: new Date(),
    })
  ).resolves.toEqual({ handled: true });
  await expect(db.prisma.agentSlackFollowup.findFirst()).resolves.toMatchObject({
    status: 'SKIPPED',
    reason: 'SLACK_FOLLOWUP_EMPTY_MESSAGE',
    text: null,
  });
});

it('still recognizes a thread when its project archives before the first notice', async () => {
  await db.prisma.project.update({ where: { id: projectId }, data: { isArchived: true } });
  await expect(inbox.routes(address)).resolves.toEqual({
    registered: true,
    candidates: [],
  });
});

it('retains prior registration when the bot is replaced before the first notice', async () => {
  const request = vi.fn<typeof fetch>().mockImplementation((url) =>
    Promise.resolve(
      Response.json(
        String(url).endsWith('/auth.test')
          ? {
              ok: true,
              team_id: address.workspaceId,
              team: 'Slack',
              user_id: 'Ubot',
              bot_id: 'Bbot',
            }
          : { ok: true, bot: { id: 'Bbot', app_id: 'A2' } }
      )
    )
  );
  const service = new runtime.SlackConnectionService(
    { encrypt: (value) => value, decrypt: (value) => value },
    request
  );
  await service.connect({ botToken: 'xoxb-new-bot' });

  await expect(inbox.routes(address)).resolves.toEqual({
    registered: true,
    candidates: [],
  });
});

it('does not re-admit the same Slack reply or retarget it after the route changes', async () => {
  await notice();
  const { candidates } = await inbox.routes(address);
  const selection = candidates[0] ?? null;
  const now = new Date();
  await expect(
    inbox.admit({ event: message(), candidates, selection, reason: null, now })
  ).resolves.toEqual({
    handled: true,
  });
  await expect(
    inbox.admit({
      event: message('103.000100', 'U1', 'redelivery'),
      candidates,
      selection,
      reason: null,
      now,
    })
  ).resolves.toEqual({
    handled: true,
  });
  const item = await inbox.claimNext(now);
  expect(item).toMatchObject({ sessionId: 'session', text: 'The timeout was enabled yesterday.' });
  if (!item) {
    throw new Error('Failed to claim the reply');
  }
  expect(await inbox.routes(item)).toMatchObject({
    registered: true,
    candidates: [{ id: bindingId }],
  });
  expect(await inbox.claimNext(now)).toBeNull();
  await db.prisma.agentTrigger.update({ where: { id: triggerId }, data: { isEnabled: false } });
  expect(await inbox.routes(address)).toEqual({ registered: true, candidates: [] });
  expect(await inbox.authorize(item)).toBeNull();
});

it('persists skipped dispositions without Slack content for pre-notice and unauthorized replies', async () => {
  await notice();
  const { candidates } = await inbox.routes(address);
  const selection = candidates[0] ?? null;
  const now = new Date();
  for (const event of [message('102.00010'), message('103.0001', 'U2')]) {
    await expect(inbox.admit({ event, candidates, selection, reason: null, now })).resolves.toEqual(
      { handled: true }
    );
  }
  expect(await inbox.claimNext(now)).toBeNull();
  expect(
    await db.prisma.agentSlackFollowup.findMany({ orderBy: { replyTs: 'asc' } })
  ).toMatchObject([
    { status: 'SKIPPED', text: null, reason: 'SLACK_FOLLOWUP_BEFORE_NOTICE' },
    { status: 'SKIPPED', text: null, reason: 'SLACK_FOLLOWUP_SENDER_NOT_ALLOWED' },
  ]);
  await db.prisma.agentDefinition.update({
    where: { id: definitionId },
    data: { slackReactionSettings: { version: 1 } },
  });
  expect(await inbox.routes(address)).toEqual({ registered: true, candidates: [] });
});

it('keeps a retried reply ahead of later replies and marks a lost claim uncertain', async () => {
  await notice();
  const { candidates } = await inbox.routes(address);
  const selection = candidates[0] ?? null;
  const now = new Date();
  const after = (millis: number) => new Date(now.getTime() + millis);
  await inbox.admit({ event: message(), candidates, selection, reason: null, now });
  await inbox.admit({
    event: message('104.0001'),
    candidates,
    selection,
    reason: null,
    now: after(1),
  });
  const first = await inbox.claimNext(after(2));
  expect(first?.replyTs).toBe('103.0001');
  if (!first) {
    throw new Error('Failed to claim the first reply');
  }
  await inbox.settle(
    first,
    { status: 'RETRY', reason: 'SLACK_FOLLOWUP_STOPPED', retryAt: after(1000) },
    after(5)
  );
  expect(await inbox.claimNext(after(999))).toBeNull();
  const retry = await inbox.claimNext(after(1000));
  expect(retry).toMatchObject({ id: first.id, attemptGeneration: 2 });
  if (!retry) {
    throw new Error('Failed to claim the retried reply');
  }
  expect(await inbox.renew(retry, after(31_000))).toBe(true);
  expect(await inbox.claimNext(after(62_000))).toBeNull();
  expect(await inbox.claimNext(after(92_000))).toMatchObject({ replyTs: '104.0001' });
  expect(await db.prisma.agentSlackFollowup.findUnique({ where: { id: first.id } })).toMatchObject({
    status: 'UNCERTAIN',
    text: null,
    actorId: null,
    sourceUrl: null,
  });
});

it('dispatches the older due time across sessions even when an old held reply becomes due again', async () => {
  await notice();
  const { candidates } = await inbox.routes(address);
  const now = new Date();
  const after = (millis: number) => new Date(now.getTime() + millis);
  await inbox.admit({
    event: message(),
    candidates,
    selection: candidates[0] ?? null,
    reason: null,
    now,
  });
  const first = await inbox.claimNext(now);
  if (!first) {
    throw new Error('Expected the first addressed reply');
  }
  await inbox.settle(
    first,
    { status: 'RETRY', reason: 'SLACK_FOLLOWUP_STOPPED', retryAt: after(5000) },
    after(1)
  );
  const original = await db.prisma.agentSlackFollowup.findUniqueOrThrow({
    where: { id: first.id },
  });
  const later = await db.prisma.agentSlackFollowup.create({
    data: {
      ...original,
      id: 'later-reply',
      replyTs: '104.0001',
      sessionId: 'other-session',
      createdAt: after(100),
      nextAttemptAt: after(100),
      attemptGeneration: 0,
    },
  });
  expect(await inbox.claimNext(after(5000))).toMatchObject({
    id: later.id,
    sessionId: 'other-session',
  });
});

it('preserves the disposition if an automation is deleted, then prunes it without replaying content', async () => {
  await notice();
  const { candidates } = await inbox.routes(address);
  const selection = candidates[0] ?? null;
  const now = new Date();
  await inbox.admit({ event: message(), candidates, selection, reason: null, now });
  await db.prisma.agentDefinition.delete({ where: { id: definitionId } });
  expect(await inbox.routes(address)).toEqual({ registered: true, candidates: [] });
  expect(
    await inbox.admit({
      event: message(),
      candidates: [],
      selection: null,
      reason: 'SLACK_FOLLOWUP_NO_DESTINATION',
      now,
    })
  ).toEqual({ handled: true });
  const day = 86_400_000;
  await inbox.maintain(new Date(now.getTime() + day + 1));
  const [receipt] = await inbox.recentReasons();
  expect(receipt).toEqual({
    id: expect.any(String),
    channelId: address.channelId,
    status: 'SKIPPED',
    reason: 'SLACK_FOLLOWUP_EXPIRED',
    createdAt: now,
  });
  await inbox.maintain(new Date(now.getTime() + 8 * day));
  expect(await inbox.recentReasons()).toEqual([]);
  expect(await inbox.routes(address)).toEqual({ registered: false, candidates: [] });
});

it('retains a pause before the first notice or reply and gives the registered thread no legacy fallback', async () => {
  expect(await inbox.routes(address)).toMatchObject({
    registered: true,
    candidates: [{ noticeTs: null }],
  });
  const owner = { projectId, agentId: definitionId, expectedManagementRevision: 1 };
  const activation = new runtime.AgentActivationService({ prepareBaseline: vi.fn() });
  await activation.pause(owner);
  expect(await inbox.routes(address)).toEqual({ registered: true, candidates: [] });
  expect(await inbox.recentReasons()).toEqual([]);
  await runtime.agentManagementService.delete({ ...owner, expectedManagementRevision: 2 });
  expect(await inbox.routes(address)).toEqual({ registered: true, candidates: [] });
  await inbox.maintain(new Date(Date.now() + 8 * 86_400_000));
  expect(await inbox.routes(address)).toEqual({ registered: false, candidates: [] });
});

it('does not register an overlapping legacy thread that never enabled forwarding', async () => {
  await db.prisma.agentDefinition.update({
    where: { id: definitionId },
    data: { slackReactionSettings: { version: 1 } },
  });
  const activation = new runtime.AgentActivationService({ prepareBaseline: vi.fn() });
  await activation.pause({ projectId, agentId: definitionId, expectedManagementRevision: 1 });
  expect(await inbox.routes(address)).toEqual({
    registered: false,
    candidates: [],
  });
});

it('requires a new disclosure and rejects queued followups after the installation changes', async () => {
  await notice();
  const { candidates } = await inbox.routes(address);
  const now = new Date();
  await inbox.admit({
    event: message(),
    candidates,
    selection: candidates[0] ?? null,
    reason: null,
    now,
  });
  const item = await inbox.claimNext(now);
  if (!item) {
    throw new Error('Expected a claimed inbox item');
  }
  await db.prisma.agentConnection.update({
    where: { id: address.connectionId },
    data: { slackFollowupRevision: 1 },
  });
  expect(await inbox.authorize(item)).toBeNull();
  expect(await inbox.routes(address)).toMatchObject({
    candidates: [{ deliveryKey: '2:1:1', noticeTs: null, installationRevision: 1 }],
  });
});

it('fences a previously sampled destination when its transactional provenance changes', async () => {
  await notice();
  const { candidates } = await inbox.routes(address);
  expect(candidates).toHaveLength(1);
  await db.prisma.agentSessionLaunchOrigin.delete({ where: { runId } });
  expect(await inbox.routes(address)).toEqual({ registered: true, candidates: [] });
  await inbox.admit({
    event: message(),
    candidates,
    selection: candidates[0] ?? null,
    reason: null,
    now: new Date(),
  });
  expect(await inbox.recentReasons()).toMatchObject([
    { status: 'SKIPPED', reason: 'SLACK_FOLLOWUP_ROUTE_CHANGED' },
  ]);
});

it('rechecks uniqueness of the eligible destination while authorizing an admitted reply', async () => {
  const other = { run: 'other-run', workspace: 'other-workspace', session: 'other-session' };
  await db.prisma.workspace.create({
    data: {
      id: other.workspace,
      projectId,
      name: 'Other run',
      status: 'NEW',
      creationSource: 'EVENT_AGENT',
      creationMetadata: {
        version: 1,
        runId: other.run,
        reservedSessionId: other.session,
        initialMessageId: 'other-initial',
      },
    },
  });
  await db.prisma.workspaceLaunchOrigin.create({
    data: { runId: other.run, workspaceId: other.workspace, projectId },
  });
  await db.prisma.agentSession.create({
    data: {
      id: other.session,
      workspaceId: other.workspace,
      workflow: 'event',
      provider: 'CLAUDE',
    },
  });
  await db.prisma.agentSessionLaunchOrigin.create({
    data: {
      runId: other.run,
      workspaceId: other.workspace,
      sessionId: other.session,
      execution: {},
    },
  });
  await db.prisma.agentRun.create({
    data: {
      id: other.run,
      agentDefinitionId: definitionId,
      triggerId,
      idempotencyKey: 'other-reaction',
      workspaceId: other.workspace,
      reservedWorkspaceId: other.workspace,
      reservedSessionId: other.session,
      definitionSnapshot: {},
      input: {},
      slackThreadBinding: {
        create: {
          ...address,
          threadKey: 'other-stable-thread',
          attempt: 1,
          messageTs: address.threadRootTs,
          reactionTs: '101.0002',
          emoji: 'mag',
          reactorId: 'U1',
          canReply: false,
          notifyOutcome: true,
          notifyQuestion: false,
        },
      },
    },
  });
  await notice();
  const { candidates } = await inbox.routes(address);
  expect(candidates).toHaveLength(1);
  const now = new Date();
  await inbox.admit({
    event: message(),
    candidates,
    selection: candidates[0] ?? null,
    reason: null,
    now,
  });
  const item = await inbox.claimNext(now);
  if (!item) {
    throw new Error('Expected a claimed inbox item');
  }
  expect(await inbox.authorize(item)).toMatchObject({ id: bindingId });
  expect(await inbox.noticeRoute(bindingId)).toMatchObject({ id: bindingId });
  await db.prisma.workspace.update({ where: { id: other.workspace }, data: { status: 'READY' } });
  expect(await inbox.routes(address)).toMatchObject({ candidates: [{}, {}] });
  expect(await inbox.authorize(item)).toBeNull();
  expect(await inbox.noticeRoute(bindingId)).toBeNull();
});
