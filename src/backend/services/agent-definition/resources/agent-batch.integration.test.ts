import Database from 'better-sqlite3';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';
import type { BatchMessage } from '@/shared/agent-collection';
import { agentSlackPendingActivationSchema } from '@/shared/agent-runtime';
import { createLedgerFixture, validatedIntent } from './testing/agent-ledger.test-support';

let db: IntegrationDatabase;
let runtime: typeof import('../index');
let candidates: typeof import('./agent-evaluation-candidates.accessor');
let activation: typeof import('./slack/slack-activation.accessor');
let gate: typeof import('./slack/slack-collection-gate');
let fixture: Awaited<ReturnType<typeof createLedgerFixture>>;

const base = Date.now();
const at = (seconds: number) => new Date(base + seconds * 1000);
const immediate = { version: 1 as const, channelIds: ['C1'], messageContains: 'bug' };
const grouped = {
  ...immediate,
  collection: { groupBy: 'THREAD' as const, quietSeconds: 15, maxSeconds: 120 },
};
const boundary = {
  provider: 'SLACK',
  workspaceId: 'T1',
  appId: 'A1',
  channels: [{ channelId: 'C1', eventTs: '1.0' }],
};
const settings = { type: 'SLACK_MESSAGE' as const, activationBoundary: boundary };

beforeAll(async () => {
  db = await createIntegrationDatabase();
  runtime = await vi.importActual('../index');
  candidates = await vi.importActual('./agent-evaluation-candidates.accessor');
  activation = await vi.importActual('./slack/slack-activation.accessor');
  gate = await vi.importActual('./slack/slack-collection-gate');
}, 30_000);
afterAll(async () => {
  await destroyIntegrationDatabase(db);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
beforeEach(async () => {
  fixture = await createLedgerFixture(db, runtime);
  await db.prisma.agentConnection.update({
    where: { id: fixture.connectionId },
    data: {
      provider: 'SLACK',
      externalId: 'T1',
      appId: 'A1',
      credentialsEncrypted: 'bot',
      appCredentialsEncrypted: 'app',
    },
  });
  await db.prisma.agentTrigger.update({
    where: { id: fixture.triggerId },
    data: { ...settings, config: grouped },
  });
  vi.useFakeTimers({ toFake: ['Date'] });
});

function post(receipt: number, id: string, text = 'BUG', payload: Partial<BatchMessage> = {}) {
  vi.setSystemTime(at(receipt));
  return runtime.ingestEvent({
    connectionId: fixture.connectionId,
    providerEventId: id,
    payload: {
      version: 1,
      provider: 'SLACK',
      action: 'message',
      workspaceId: 'T1',
      appId: 'A1',
      channelId: 'C1',
      eventTs: '11.0',
      threadTs: '10.0',
      actorType: 'HUMAN',
      actorId: 'U1',
      subtype: null,
      text,
      occurredAt: at(-30).toISOString(),
      observedAt: at(-20).toISOString(),
      sourceUrl: 'https://slack.com/archives/C1/p110',
      ...payload,
    },
  });
}
function batches() {
  return db.prisma.agentBatch.findMany({
    orderBy: { firstReceivedAt: 'asc' },
    include: { members: { orderBy: { position: 'asc' } } },
  });
}
async function pending() {
  const page = await candidates.agentEvaluationCandidatesAccessor.pending(null);
  return page.candidates.map(({ trigger, event }) => [trigger.id, event.id]);
}

it('preserves receipt order and the exclusive deadline across redelivery and restart', async () => {
  const seed = await post(0, 'seed', 'Bug', { threadTs: null, eventTs: '10.0' });
  const clarification = await post(4, 'clarification', 'details', { eventTs: '13.0' });
  const correction = await post(12, 'correction', 'fixed', { eventTs: '12.0' });
  expect(await post(19, 'seed')).toEqual({ eventId: seed.eventId, duplicate: true });
  expect(await batches()).toMatchObject([
    {
      memberCount: 3,
      readyAt: at(27),
      firstReceivedAt: at(0),
      lastReceivedAt: at(12),
      members: [
        { eventId: seed.eventId, role: 'TRIGGER' },
        { eventId: clarification.eventId, role: 'CONTINUATION' },
        { eventId: correction.eventId, role: 'CONTINUATION' },
      ],
    },
  ]);
  await db.prisma.$disconnect();
  const next = await post(27, 'next');
  expect(await batches()).toMatchObject([
    {
      memberCount: 3,
      status: 'SEALED',
      closeReason: 'QUIET',
      closedAt: at(27),
      members: [
        { eventId: seed.eventId },
        { eventId: clarification.eventId },
        { eventId: correction.eventId },
      ],
    },
    { openingEventId: next.eventId, status: 'COLLECTING', readyAt: at(42) },
  ]);
});

it('records only ordinary in-scope misses and keeps shared immediate work independent', async () => {
  const definition = await db.prisma.agentDefinition.findFirstOrThrow();
  const second = await db.prisma.agentDefinition.create({
    data: {
      projectId: definition.projectId,
      name: 'Immediate',
      instructions: 'Check',
      isEnabled: true,
      validatedIntent: validatedIntent(),
    },
  });
  const trigger = await db.prisma.agentTrigger.create({
    data: {
      ...settings,
      agentDefinitionId: second.id,
      connectionId: fixture.connectionId,
      description: 'Check',
      config: immediate,
      isConfigured: true,
      isEnabled: true,
      activationState: 'ACTIVE',
    },
  });
  const miss = await post(0, 'early', 'chatter');
  const opener = await post(1, 'yes');
  expect(await pending()).toEqual(
    expect.arrayContaining([
      [trigger.id, miss.eventId],
      [trigger.id, opener.eventId],
    ])
  );
  expect(await pending()).toHaveLength(2);
  await post(2, 'verification', 'Factory Factory check abcd-efgh-jkmn');
  await post(3, 'channel', 'text', { channelId: 'C2' });
  await post(4, 'app', 'BUG', { appId: 'A2' });
  await post(5, 'bot', 'BUG', { actorType: 'BOT' });
  await post(6, 'edited', 'BUG', { subtype: 'message_changed' });
  expect(await batches()).toMatchObject([
    { memberCount: 1, readyAt: at(16), openingEventId: opener.eventId },
  ]);
  expect(await db.prisma.agentEvaluation.findMany()).toMatchObject([
    {
      eventId: miss.eventId,
      triggerId: fixture.triggerId,
      status: 'SKIPPED',
      reasonCode: 'TEXT_MISMATCH',
      configurationSnapshot: { kind: 'NON_DISPATCHING' },
    },
  ]);
});

it('does not immediately evaluate prior members after editing and re-enabling', async () => {
  await post(0, 'first');
  await post(1, 'second', 'context');
  await db.prisma.agentTrigger.update({
    where: { id: fixture.triggerId },
    data: {
      config: immediate,
      triggerRevision: 2,
      isEnabled: false,
      activationState: 'PAUSED',
      activationGeneration: 2,
    },
  });
  await db.prisma.agentTrigger.update({
    where: { id: fixture.triggerId },
    data: { isEnabled: true, activationState: 'ACTIVE', activationGeneration: 3 },
  });
  const fresh = await post(2, 'fresh');
  expect(await pending()).toEqual([[fixture.triggerId, fresh.eventId]]);
});

it('never falls back to immediate processing for malformed collection settings', async () => {
  await db.prisma.agentTrigger.update({
    where: { id: fixture.triggerId },
    data: { config: { ...immediate, collection: { quietSeconds: 0 } } },
  });
  await post(0, 'fail closed');
  expect(await pending()).toEqual([]);
  expect(await batches()).toEqual([]);
});

it('seals before overflow, rechecks the literal and seals exactly at the text cap', async () => {
  await post(0, 'large', 'Bug'.padEnd(99_999, 'x'));
  const miss = await post(1, 'overflow', 'no');
  await post(2, 'fresh', 'Bug'.padEnd(99_999, 'x'));
  await post(3, 'last', 'x');
  expect(await batches()).toMatchObject([
    { characterCount: 99_999, memberCount: 1, status: 'SEALED', closeReason: 'SIZE' },
    { characterCount: 100_000, memberCount: 2, status: 'SEALED', closeReason: 'SIZE' },
  ]);
  expect(await db.prisma.agentEvaluation.findMany()).toMatchObject([
    { eventId: miss.eventId, status: 'SKIPPED' },
  ]);
});
it('seals at the message cap and never extends the absolute deadline', async () => {
  for (let i = 0; i < 25; i++) {
    await post(i, String(i));
  }
  for (let i = 25; i <= 145; i += 10) {
    await post(i, String(i));
  }
  expect(await batches()).toMatchObject([
    { memberCount: 25, status: 'SEALED', closeReason: 'SIZE' },
    { memberCount: 12, status: 'SEALED', closeReason: 'MAXIMUM', readyAt: at(145) },
    { memberCount: 1, status: 'COLLECTING' },
  ]);
});

it('rolls back the event and deadline if membership fails so Slack can redeliver', async () => {
  await post(0, 'first');
  await db.prisma
    .$executeRaw`CREATE TRIGGER fail_member BEFORE INSERT ON AgentBatchEvent BEGIN SELECT RAISE(ABORT, 'storage failure'); END`;
  try {
    await expect(post(3, 'second')).rejects.toThrow();
  } finally {
    await db.prisma.$executeRaw`DROP TRIGGER fail_member`;
  }
  expect(await db.prisma.agentEvent.count()).toBe(1);
  expect(await batches()).toMatchObject([{ memberCount: 1, readyAt: at(15) }]);
  expect(await post(5, 'second')).toMatchObject({ duplicate: false });
  expect(await batches()).toMatchObject([{ memberCount: 2, readyAt: at(20) }]);
});

async function begin() {
  const { triggerId, connectionId } = fixture;
  await db.prisma.$transaction(async (tx) => {
    const row = await tx.agentTrigger.findUniqueOrThrow({ where: { id: triggerId } });
    await activation.slackActivationAccessor.start(tx, row, {
      definitionRevision: 1,
      source: { connectionId, workspaceId: 'T1', appId: 'A1' },
      sourceNames: {},
      startedAt: at(0),
      expiresAt: at(300),
    });
  });
  const row = await db.prisma.agentTrigger.findUniqueOrThrow({ where: { id: triggerId } });
  const { nonce, activationGeneration: generation } = agentSlackPendingActivationSchema.parse(
    row.pendingActivation
  );
  return {
    message: `Factory Factory check ${nonce}`,
    complete: () =>
      activation.slackActivationAccessor.complete({ triggerId, connectionId, generation }, at(100)),
  };
}

it('revokes old membership when starting a replacement verification challenge', async () => {
  vi.spyOn(gate, 'assertSlackCollectionSupported').mockImplementation(() => undefined);
  await post(0, 'prior');
  await begin();
  expect(await batches()).toMatchObject([
    { status: 'CANCELLED', activationGeneration: 1, leaseGeneration: 1 },
  ]);
});

it('reconciles only the replacement generation after each verified boundary in bounded receipt order', async () => {
  vi.spyOn(gate, 'assertSlackCollectionSupported').mockImplementation(() => undefined);
  await db.prisma.agentTrigger.update({
    where: { id: fixture.triggerId },
    data: { config: { ...grouped, channelIds: ['C1', 'C2'] } },
  });
  const old = await begin();
  await post(0, 'old', 'BUG', { eventTs: '50.0' });
  const current = await begin();
  expect(await old.complete()).toBe('GONE');
  await post(1, 'before', 'BUG', { eventTs: '2.0' });
  await post(2, 'verify', current.message, { eventTs: '3.0', threadTs: null });
  const first = await post(3, 'first', 'BUG', { eventTs: '15.0' });
  await post(4, 'before-2', 'BUG', { channelId: 'C2', eventTs: '4.0' });
  expect(await current.complete()).toBe('WAITING');
  await post(5, 'verify-2', current.message, { channelId: 'C2', eventTs: '5.0', threadTs: null });
  for (let i = 0; i < 30; i++) {
    await post(6, String(i), 'more', { eventTs: `12.${i}` });
  }
  expect(await current.complete()).toBe('WAITING');
  const last = await post(7, 'last', 'BUG', { eventTs: '11.0' });
  expect(await current.complete()).toBe('ACTIVATED');
  await post(8, 'live', 'update');
  expect(await batches()).toMatchObject([
    {
      activationGeneration: 3,
      openingEventId: first.eventId,
      firstReceivedAt: at(3),
      memberCount: 25,
      status: 'SEALED',
    },
    {
      activationGeneration: 3,
      openingEventId: last.eventId,
      firstReceivedAt: at(7),
      memberCount: 2,
      readyAt: at(23),
    },
  ]);
});

it('prevents duplicate collection and preserves a batch-owned retry after reconnecting a trigger', async () => {
  const { eventId } = await post(0, 'seed');
  const batch = await db.prisma.agentBatch.findFirstOrThrow();
  await expect(
    db.prisma.agentBatch.create({ data: { ...batch, id: 'duplicate', policy: grouped.collection } })
  ).rejects.toMatchObject({ code: 'P2002' });
  await post(16, 'second');
  const decision = await db.prisma.agentEvaluation.create({
    data: {
      agentDefinitionId: fixture.definitionId,
      triggerId: fixture.triggerId,
      connectionId: fixture.connectionId,
      eventId,
      definitionRevision: 1,
      triggerRevision: 1,
      activationGeneration: 1,
      status: 'ERROR',
      nextAttemptAt: at(20),
      expiresAt: at(100),
      reasonCode: 'RETRY',
      explanation: 'Retry',
      configurationSnapshot: {},
    },
  });
  const second = await db.prisma.agentBatch.findFirstOrThrow({ where: { status: 'COLLECTING' } });
  await expect(
    db.prisma.agentBatch.update({ where: { id: second.id }, data: { evaluationId: decision.id } })
  ).rejects.toMatchObject({ code: 'P2003' });
  await db.prisma.agentBatch.update({
    where: { id: batch.id },
    data: { evaluationId: decision.id },
  });
  const replacement = await db.prisma.agentConnection.create({
    data: { provider: 'SLACK', externalId: 'T2', appId: 'A2', name: 'Replacement' },
  });
  await db.prisma.agentTrigger.update({
    where: { id: fixture.triggerId },
    data: { connectionId: replacement.id, triggerRevision: 2 },
  });
  expect(await db.prisma.agentBatch.findFirstOrThrow({ where: { id: batch.id } })).toMatchObject({
    connectionId: fixture.connectionId,
    evaluationId: decision.id,
  });
  await db.prisma.agentTrigger.update({
    where: { id: fixture.triggerId },
    data: { connectionId: fixture.connectionId, triggerRevision: 3, config: immediate },
  });
  expect(await pending()).toEqual([]);
});

it('rechecks grouping when an edit races immediate candidate hydration', async () => {
  const where = { id: fixture.triggerId };
  await db.prisma.agentTrigger.update({ where, data: { config: immediate } });
  await post(0, 'earlier');
  const read = db.prisma.agentTrigger.findMany.bind(db.prisma.agentTrigger);
  vi.spyOn(db.prisma.agentTrigger, 'findMany').mockImplementationOnce((args) => {
    const editor = new Database(db.databasePath);
    try {
      editor
        .prepare(
          'UPDATE AgentTrigger SET config=?, triggerRevision=2, activationGeneration=2 WHERE id=?'
        )
        .run(JSON.stringify(grouped), fixture.triggerId);
    } finally {
      editor.close();
    }
    return read(args);
  });
  expect(await pending()).toEqual([]);
});

it.each(['C1', 'C2'])(
  'finishes verified catch-up despite sustained arrivals in %s',
  async (channelId) => {
    vi.spyOn(gate, 'assertSlackCollectionSupported').mockImplementation(() => undefined);
    const current = await begin();
    await post(0, 'verify', current.message, { threadTs: null, eventTs: '2.0' });
    const ids: string[] = [];
    for (let tick = 0; tick < 2; tick++) {
      for (let i = 0; i < 36; i++) {
        const channel = tick === 0 ? 'C1' : channelId;
        const { eventId } = await post(tick * 5 + i / 10, `${tick}-${i}`, 'BUG', {
          channelId: channel,
        });
        if (channel === 'C1') {
          ids.push(eventId);
        }
      }
      expect(await current.complete()).toBe(tick === 0 ? 'WAITING' : 'ACTIVATED');
    }
    expect(
      (await batches()).flatMap((batch) => batch.members.map((member) => member.eventId))
    ).toEqual(ids);
  }
);

it('settles outstanding immediate retries and matches on a switch to grouping', async () => {
  const { agentRevisionAccessor } = await vi.importActual<
    typeof import('./agent-revision.accessor')
  >('./agent-revision.accessor');
  const { definitionId, triggerId, connectionId } = fixture;
  await db.prisma.agentTrigger.update({ where: { id: triggerId }, data: { config: immediate } });
  const retry = await post(0, 'retry');
  const match = await post(1, 'match');
  await fixture.evaluation(retry.eventId, { status: 'ERROR' });
  await db.prisma.agentEvaluation.updateMany({
    where: { eventId: retry.eventId },
    data: { nextAttemptAt: at(20) },
  });
  await fixture.evaluation(match.eventId);
  await db.prisma.$transaction((tx) =>
    agentRevisionAccessor.reviseDefinition(
      tx,
      definitionId,
      { name: 'Investigator', instructions: 'Investigate bugs', executionConfig: { version: 1 } },
      [
        {
          id: triggerId,
          connectionId,
          type: 'SLACK_MESSAGE',
          description: 'Check',
          isEnabled: false,
          filterInstructions: null,
          config: {
            ...grouped,
            context: { includeThread: true, nearbyMessageCount: 0 },
          },
        },
      ]
    )
  );
  const stale = { status: 'SKIPPED', reasonCode: 'STALE_REVISION', nextAttemptAt: null };
  expect(await db.prisma.agentEvaluation.findMany()).toMatchObject([stale, stale]);
});
