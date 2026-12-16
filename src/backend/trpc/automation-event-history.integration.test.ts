import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { validatedIntent } from '@/backend/testing/agent-validated-intent.test-support';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';

let db: IntegrationDatabase;
let runtime: typeof import('@/backend/services/agent-definition');
let caller: ReturnType<typeof import('./agent.trpc').agentRouter.createCaller>;
beforeAll(async () => {
  db = await createIntegrationDatabase();
  vi.stubEnv('BASE_DIR', db.tempDir);
  runtime = await vi.importActual('@/backend/services/agent-definition');
  const { agentRouter } = await vi.importActual<typeof import('./agent.trpc')>('./agent.trpc');
  caller = agentRouter.createCaller({
    appContext: { services: { agentManagementService: new runtime.AgentManagementService() } },
  } as never);
}, 30_000);
afterAll(async () => {
  await destroyIntegrationDatabase(db);
  vi.unstubAllEnvs();
});

async function fixture() {
  const now = new Date();
  const other = 'other-project';
  const privateText = 'confidential message';
  await db.prisma.agentDefinition.deleteMany();
  await db.prisma.agentEvent.deleteMany();
  await db.prisma.agentConnection.deleteMany();
  await db.prisma.project.deleteMany();
  const projectId = 'main';
  await db.prisma.project.create({
    data: {
      id: projectId,
      name: 'Main',
      slug: 'main',
      repoPath: '/main',
      worktreeBasePath: '/main-wt',
    },
  });
  await db.prisma.project.create({
    data: {
      id: other,
      name: 'Other',
      slug: 'other',
      repoPath: '/other',
      worktreeBasePath: '/other-wt',
    },
  });
  const connection = await db.prisma.agentConnection.create({
    data: { provider: 'SLACK', externalId: 'T1', name: 'Company', appId: 'A1' },
  });
  const connectionId = connection.id;

  async function automation(name: string, channelId = 'C1', owner = projectId, reaction = false) {
    return db.prisma.agentDefinition.create({
      data: {
        projectId: owner,
        name,
        instructions: privateText,
        triggers: {
          create: {
            connectionId,
            type: reaction ? 'SLACK_REACTION' : 'SLACK_MESSAGE',
            description: 'Support',
            config: {
              version: 1,
              channelIds: [channelId],
              ...(reaction && { emoji: 'eyes', promptTemplate: privateText }),
            },
            activationGeneration: 1,
          },
        },
      },
      include: { triggers: true },
    });
  }

  async function slack(channelId = 'C1', reaction = false, eventTs = '10.100') {
    const { eventId } = await runtime.ingestEvent({
      connectionId,
      providerEventId: crypto.randomUUID(),
      payload: {
        version: 1,
        provider: 'SLACK',
        workspaceId: 'T1',
        appId: 'A1',
        actorId: 'U1',
        channelId,
        observedAt: now.toISOString(),
        occurredAt: new Date(now.getTime() - 1000).toISOString(),
        sourceUrl: 'https://slack.com@evil.example/other',
        ...(reaction
          ? { action: 'reaction_added', messageTs: '10.100', reactionTs: '11.100', emoji: 'eyes' }
          : {
              action: 'message',
              eventTs,
              threadTs: '9.100',
              actorType: 'HUMAN',
              subtype: null,
              text: privateText,
            }),
      },
    });
    return eventId;
  }

  async function decide(eventId: string, agent: Awaited<ReturnType<typeof automation>>) {
    const result = await runtime.recordEvaluation({
      eventId,
      input: { version: 1, eventId, context: [{ id: 'message', text: privateText }] },
      executionConfig: { version: 1 },
      definitionRevision: 1,
      triggerRevision: 1,
      activationGeneration: 1,
      agentDefinitionId: agent.id,
      triggerId: agent.triggers[0]!.id,
      status: 'SKIPPED',
      reasonCode: 'TEXT_MISMATCH',
      explanation: privateText,
    });
    if (!('evaluationId' in result)) {
      throw new Error(JSON.stringify(result));
    }
    return result.evaluationId;
  }

  return { now, other, privateText, projectId, connectionId, automation, slack, decide };
}

it('requires frozen scope per decision, including skipped evaluations on a shared installation', async () => {
  const { now, other, privateText, projectId, connectionId, automation, slack, decide } =
    await fixture();
  const a = await automation('A');
  const b = await automation('B');
  const mismatch = await automation(privateText, 'C2');
  const foreign = await automation(privateText, 'C2', other);
  const eventId = await slack();
  const hidden = await slack('C2');
  await decide(eventId, a);
  await decide(eventId, b);
  await decide(eventId, mismatch);
  await decide(eventId, foreign);
  await decide(hidden, a);
  await decide(hidden, foreign);
  await db.prisma.agentTrigger.updateMany({
    where: { agentDefinitionId: a.id },
    data: { description: privateText, config: { version: 1, channelIds: ['C2'] } },
  });

  const page = await caller.listEvents({ projectId, direction: 'forward' });
  expect(page.items.map((row) => row.id)).toEqual([eventId]);
  expect(page.nextCursor).toBeNull();
  expect(page.items[0]).toMatchObject({
    scopeId: 'C1',
    provider: 'SLACK',
    action: 'message',
    sourceUrl: 'https://slack.com/archives/C1/p10100?thread_ts=9.100&cid=C1',
    observedAt: now.toISOString(),
    occurredAt: new Date(now.getTime() - 1000).toISOString(),
  });
  const detail = await caller.eventDetail({ projectId, eventId, direction: 'forward' });
  expect(detail.decisions.map((d) => d.agentId).sort()).toEqual([a.id, b.id].sort());
  expect(detail.decisions.map((d) => d.triggerLabel)).toEqual(['Support', 'Support']);
  expect(JSON.stringify([page, detail])).not.toContain(privateText);
  expect(await caller.listEvents({ projectId, connectionId, channelId: 'C2' })).toEqual({
    items: [],
    nextCursor: null,
  });
  await expect(caller.eventDetail({ projectId, eventId: hidden })).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
  await expect(caller.eventDetail({ projectId: other, eventId })).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
});

it.each(['A2', null])('hides Slack history when the connection app ID is %s', async (appId) => {
  const { projectId, connectionId, automation, slack, decide } = await fixture();
  const eventId = await slack();
  await decide(eventId, await automation('A'));
  await db.prisma.agentConnection.update({ where: { id: connectionId }, data: { appId } });
  expect(await caller.listEvents({ projectId })).toEqual({ items: [], nextCursor: null });
  await expect(caller.eventDetail({ projectId, eventId })).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
});

it('indexes an evaluation under its replacement event and observation time', async () => {
  const { projectId, automation, slack, decide } = await fixture();
  const id = await decide(await slack(), await automation('A'));
  const eventId = await slack();
  const observedAt = new Date(0);
  await db.prisma.agentEvent.update({ where: { id: eventId }, data: { observedAt } });
  await db.prisma.$executeRaw`
    UPDATE AgentEvaluation SET eventId = ${eventId},
      configurationSnapshot = json_set(configurationSnapshot, '$.input.eventId', ${eventId})
    WHERE id = ${id}`;
  expect((await caller.listEvents({ projectId })).items).toMatchObject([
    { id: eventId, observedAt: observedAt.toISOString() },
  ]);
});

it('moves the evaluation to the new project when its definition changes', async () => {
  const { projectId, other, automation, slack, decide } = await fixture();
  const eventId = await slack();
  const id = await decide(eventId, await automation('A'));
  const next = await automation('B', 'C1', other);
  await db.prisma.agentEvaluation.update({
    where: { id },
    data: { agentDefinitionId: next.id, triggerId: next.triggers[0]!.id },
  });
  expect((await caller.listEvents({ projectId })).items).toEqual([]);
  expect((await caller.listEvents({ projectId: other })).items).toMatchObject([{ id: eventId }]);
});

it('filters Slack reactions and rebuilds links from the target message timestamp', async () => {
  const { projectId, automation, slack, decide } = await fixture();
  const reaction = await slack('C1', true);
  await decide(reaction, await automation('Reaction', 'C1', projectId, true));
  expect((await caller.listEvents({ projectId, provider: 'SLACK' })).items).toMatchObject([
    { id: reaction, action: 'reaction_added', sourceUrl: 'https://slack.com/archives/C1/p10100' },
  ]);
  expect((await caller.listEvents({ projectId, provider: 'GITHUB' })).items).toEqual([]);
  expect((await caller.listEvents({ projectId, connectionId: 'other' })).items).toEqual([]);
});

it('hides invalid snapshots, mismatched connections, corrupt JSON and pruned payloads', async () => {
  const { projectId, automation, slack, decide } = await fixture();
  const agent = await automation('A');
  const invalid = await slack();
  const wrong = await slack();
  const corrupt = await slack();
  const pruned = await slack();
  const id = await decide(invalid, agent);
  const wrongId = await decide(wrong, agent);
  const corruptId = await decide(corrupt, agent);
  await decide(pruned, agent);
  await db.prisma.agentEvaluation.update({ where: { id }, data: { configurationSnapshot: {} } });
  await db.prisma
    .$executeRaw`UPDATE AgentEvaluation SET configurationSnapshot = json_set(configurationSnapshot, '$.trigger.connectionId', 'other') WHERE id = ${wrongId}`;
  await db.prisma
    .$executeRaw`UPDATE AgentEvaluation SET configurationSnapshot = '{broken' WHERE id = ${corruptId}`;
  await db.prisma.$executeRaw`UPDATE AgentEvent SET payload = NULL WHERE id = ${pruned}`;
  expect(await caller.listEvents({ projectId })).toEqual({ items: [], nextCursor: null });
  for (const eventId of [invalid, wrong, corrupt, pruned]) {
    await expect(caller.eventDetail({ projectId, eventId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  }
});

it('pages distinct events with tied observation times and binds cursors to project and filters', async () => {
  const { projectId, other, automation, slack, decide } = await fixture();
  const a = await automation('A');
  const b = await automation('B');
  const events = [await slack(), await slack(), await slack()];
  for (const eventId of events) {
    await decide(eventId, a);
    await decide(eventId, b);
  }
  const input = { projectId, channelId: 'C1', limit: 1 };
  const first = await caller.listEvents(input);
  const cursor = first.nextCursor ?? '';
  for (const change of [
    { projectId: other },
    { channelId: 'C2' },
    { provider: 'SLACK' as const },
    { cursor: 'invalid' },
  ]) {
    await expect(caller.listEvents({ ...input, cursor, ...change })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  }
  const second = await caller.listEvents({ ...input, cursor });
  const third = await caller.listEvents({ ...input, cursor: second.nextCursor ?? '' });
  expect(third.nextCursor).toBeNull();
  const allPageIds = [first, second, third].flatMap((page) => page.items.map((row) => row.id));
  expect(new Set(allPageIds).size).toBe(allPageIds.length);
  expect(allPageIds).toEqual(events.sort().reverse());
  await expect(caller.listEvents({ projectId, limit: 101 })).rejects.toMatchObject({
    code: 'BAD_REQUEST',
  });
  await expect(
    caller.listEvents({ projectId, direction: 'backward' } as never)
  ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
});

it('pages decisions by creation time and id only after scope validation', async () => {
  const { projectId, now, privateText, automation, slack, decide } = await fixture();
  const eventId = await slack();
  const ids = [];
  for (let index = 0; index < 27; index++) {
    ids.push(await decide(eventId, await automation(String(index))));
  }
  await db.prisma.agentEvaluation.updateMany({ data: { createdAt: now } });
  await decide(eventId, await automation(privateText, 'C2'));
  const first = await caller.eventDetail({ projectId, eventId });
  expect(first.decisions).toHaveLength(25);
  const cursor = first.nextCursor ?? '';
  const last = await caller.eventDetail({ projectId, eventId, cursor });
  expect(last.nextCursor).toBeNull();
  expect([...first.decisions, ...last.decisions].map((row) => row.evaluation.id)).toEqual(
    ids.sort().reverse()
  );
  await expect(caller.eventDetail({ projectId, eventId: 'other', cursor })).rejects.toMatchObject({
    code: 'BAD_REQUEST',
  });
});

// Fill more than a scan's worth of persisted decisions in one database write.
async function fillScan(id: string) {
  const sample = await db.prisma.agentEvaluation.findUniqueOrThrow({ where: { id } });
  await db.prisma.agentEvaluation.createMany({
    data: Array.from({ length: 204 }, (_, index) => ({
      ...sample,
      id: `decision-${index}`,
      triggerRevision: index + 2,
      classifier: undefined,
      configurationSnapshot: sample.configurationSnapshot ?? {},
    })),
  });
}

it('continues after an empty filtered scan and never repeats a high fan-out event', async () => {
  const { projectId, automation, slack, decide } = await fixture();
  const old = await slack('C2');
  await db.prisma.agentEvent.update({ where: { id: old }, data: { observedAt: new Date(0) } });
  await decide(old, await automation('older', 'C2'));
  const newer = await slack();
  await fillScan(await decide(newer, await automation('Newer')));
  const filtered = await caller.listEvents({ projectId, channelId: 'C2' });
  expect(filtered.items).toEqual([]);
  expect(filtered.nextCursor).toBeTruthy();
  const next = await caller.listEvents({
    projectId,
    channelId: 'C2',
    cursor: filtered.nextCursor ?? '',
  });
  expect(next.items.map((row) => row.id)).toEqual([old]);
  const all = await caller.listEvents({ projectId });
  expect(all.items.map((row) => row.id)).toEqual([newer]);
  const tail = await caller.listEvents({ projectId, cursor: all.nextCursor ?? '' });
  expect(tail.items.map((row) => row.id)).toEqual([old]);
});

it('finds a legitimate decision behind many more recent cross-channel skips', async () => {
  const { projectId, automation, slack, decide } = await fixture();
  const eventId = await slack();
  const id = await decide(eventId, await automation('Visible'));
  await fillScan(await decide(eventId, await automation('Mismatch', 'C2')));
  const detail = await caller.eventDetail({ projectId, eventId });
  expect(detail.decisions.map((row) => row.evaluation.id)).toEqual([id]);
  expect(detail.nextCursor).toBeNull();
});

it.each([0, 25])(
  'finds older validated decisions beyond a corrupt chunk after %i good decisions',
  async (newest) => {
    const { projectId, automation, slack, decide } = await fixture();
    const eventId = await slack();
    const oldest = await decide(eventId, await automation('Oldest'));
    // All 205 skips pass a simple channel check but have invalid frozen inputs.
    const invalid = await decide(eventId, await automation('Invalid'));
    await db.prisma.agentEvaluation.update({
      where: { id: invalid },
      data: {
        configurationSnapshot: { trigger: { config: { channelIds: ['C1'] } } },
        createdAt: new Date(1000),
      },
    });
    await fillScan(invalid);
    await db.prisma.agentEvaluation.update({
      where: { id: oldest },
      data: { createdAt: new Date(0) },
    });
    for (let i = 0; i < newest; i++) {
      await decide(eventId, await automation(`Newest ${i}`));
    }
    const input = { projectId, eventId };
    const first = await caller.eventDetail(input);
    if (newest) {
      expect(first.decisions).toHaveLength(newest);
      expect(first.nextCursor).toBeTruthy();
    }
    const last = first.nextCursor
      ? await caller.eventDetail({ ...input, cursor: first.nextCursor })
      : first;
    expect(last.decisions.map((row) => row.evaluation.id)).toEqual([oldest]);
    expect(last.nextCursor).toBeNull();
    await db.prisma.agentEvaluation.delete({ where: { id: oldest } });
    if (newest) {
      expect((await caller.eventDetail(input)).nextCursor).toBeNull();
    } else {
      await expect(caller.eventDetail(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
  }
);

async function groupedFixture() {
  const source = await fixture();
  const { projectId, connectionId, automation } = source;
  await db.prisma.agentConnection.update({
    where: { id: connectionId },
    data: { credentialsEncrypted: 'bot', sourceState: { create: { isReady: true } } },
  });
  async function enable(name: string, owner = projectId) {
    const agent = await automation(name, 'C1', owner);
    await db.prisma.agentDefinition.update({
      where: { id: agent.id },
      data: { isEnabled: true, validatedIntent: validatedIntent() },
    });
    await db.prisma.agentTrigger.update({
      where: { id: agent.triggers[0]!.id },
      data: {
        activationBoundary: {
          provider: 'SLACK',
          workspaceId: 'T1',
          appId: 'A1',
          channels: [{ channelId: 'C1', eventTs: '1.0' }],
        },
        isConfigured: true,
        isEnabled: true,
        activationState: 'ACTIVE',
        config: {
          version: 1,
          channelIds: ['C1'],
          collection: { groupBy: 'THREAD', quietSeconds: 15, maxSeconds: 120 },
        },
      },
    });
    return agent;
  }
  const agent = await enable('Support');
  return { ...source, agent, enable };
}

afterEach(() => vi.useRealTimers());

it('lists collecting messages once and refreshes safe, project-owned links in Slack order', async () => {
  const {
    now,
    other,
    privateText,
    projectId,
    connectionId,
    enable,
    agent,
    slack,
    automation,
    decide,
  } = await groupedFixture();
  await enable(privateText, other);
  vi.useFakeTimers({ toFake: ['Date'], now });
  const opening = await slack();
  const input = { projectId, eventId: opening };
  const at = (seconds: number) => new Date(now.getTime() + seconds * 1000).toISOString();
  expect((await caller.eventDetail(input)).batches).toMatchObject([
    { readyAt: at(15), role: 'TRIGGER' },
  ]);
  vi.advanceTimersByTime(4000);
  const continuation = await slack('C1', false, '10.099');
  await decide(continuation, await automation('Immediate'));
  const page = await caller.listEvents({ projectId, connectionId, channelId: 'C1', limit: 1 });
  const next = await caller.listEvents({
    projectId,
    connectionId,
    channelId: 'C1',
    limit: 1,
    cursor: page.nextCursor ?? '',
  });
  expect([...page.items, ...next.items].map((event) => event.id)).toEqual(
    [opening, continuation].sort().reverse()
  );
  expect(next.nextCursor).toBeNull();
  expect((await caller.listEvents({ projectId, channelId: 'C2' })).items).toEqual([]);
  expect((await caller.listEvents({ projectId, connectionId: 'other' })).items).toEqual([]);
  const detail = await caller.eventDetail({ projectId, eventId: continuation });
  expect(detail.decisions).toMatchObject([{ agentName: 'Immediate' }]);
  expect(detail.batches).toMatchObject([
    {
      agentName: 'Support',
      agentId: agent.id,
      status: 'COLLECTING',
      role: 'CONTINUATION',
      readyAt: at(19),
      maximumWaitUntil: at(120),
      lastReceivedAt: at(4),
      closeReason: null,
      closedAt: null,
      decision: null,
      members: [
        {
          id: continuation,
          position: 2,
          receivedAt: at(4),
          role: 'CONTINUATION',
          sourceUrl: 'https://slack.com/archives/C1/p10099?thread_ts=9.100&cid=C1',
        },
        { id: opening, position: 1, receivedAt: at(0), role: 'TRIGGER' },
      ],
    },
  ]);
  expect(JSON.stringify([page, next, detail])).not.toContain(privateText);
});

it('shows one sealed decision from either member, then falls back to the retained opening decision', async () => {
  const { projectId, slack, now } = await groupedFixture();
  vi.useFakeTimers({ toFake: ['Date'], now });
  const opening = await slack();
  const continuation = await slack();
  vi.advanceTimersByTime(15_000);
  const closedAt = new Date().toISOString();
  let pending;
  await new runtime.AgentBatchEvaluationService({
    resolveExecution: async () => ({ version: 1, provider: 'CLAUDE', model: 'sonnet' }),
    resolveSlackContext: async () => {
      pending = (await caller.eventDetail({ projectId, eventId: continuation })).batches;
      return { status: 'RESOLVED', context: [] };
    },
  }).evaluateDue(new AbortController().signal);
  expect(pending).toMatchObject([
    { status: 'SEALED', closedAt, closeReason: 'QUIET', decision: null },
  ]);
  const run = await db.prisma.agentRun.findFirstOrThrow();
  for (const eventId of [opening, continuation]) {
    const detail = await caller.eventDetail({ projectId, eventId });
    expect(detail.decisions).toEqual([]);
    expect(detail.batches).toMatchObject([
      {
        status: 'SEALED',
        closedAt,
        closeReason: 'QUIET',
        decision: {
          triggerLabel: 'Support',
          evaluation: { eventId: opening, runId: run.id, runRelation: 'ASSOCIATED' },
        },
      },
    ]);
  }
  await db.prisma.agentEvent.update({
    where: { id: continuation },
    data: { payloadExpiresAt: now },
  });
  const detail = await caller.eventDetail({ projectId, eventId: opening });
  expect(detail.batches).toEqual([]);
  expect(detail.decisions).toMatchObject([{ evaluation: { runId: run.id } }]);
  expect((await caller.listEvents({ projectId })).items).toMatchObject([{ id: opening }]);
  await db.prisma.$executeRaw`UPDATE AgentEvent SET payload = NULL WHERE id = ${continuation}`;
  expect(await caller.eventDetail({ projectId, eventId: opening })).toEqual(detail);
  await expect(caller.eventDetail({ projectId, eventId: continuation })).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
});

it('skips unknown evaluation statuses for both standalone and grouped decisions', async () => {
  const { projectId, slack, now, automation, decide } = await groupedFixture();
  vi.useFakeTimers({ toFake: ['Date'], now });
  const opening = await slack();
  const continuation = await slack();
  vi.advanceTimersByTime(15_000);
  await new runtime.AgentBatchEvaluationService({
    resolveExecution: async () => ({ version: 1, provider: 'CLAUDE', model: 'sonnet' }),
    resolveSlackContext: async () => ({ status: 'RESOLVED', context: [] }),
  }).evaluateDue(new AbortController().signal);
  await decide(opening, await automation('Invalid'));
  const valid = await decide(opening, await automation('Valid'));
  expect(
    (await caller.eventDetail({ projectId, eventId: continuation })).batches[0]?.decision
  ).toBeTruthy();
  await db.prisma.$executeRaw`UPDATE AgentEvaluation SET status='unknown' WHERE id != ${valid}`;
  expect((await caller.listEvents({ projectId })).items).toMatchObject([{ id: opening }]);
  expect(await caller.eventDetail({ projectId, eventId: opening })).toMatchObject({
    decisions: [{ agentName: 'Valid' }],
    batches: [],
  });
  await expect(caller.eventDetail({ projectId, eventId: continuation })).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
});

it('pages batch links and decisions together without counting another project or invalid scopes', async () => {
  const { projectId, other, slack, enable, decide, automation } = await groupedFixture();
  for (let i = 0; i < 25; i++) {
    await enable(`Agent ${i}`);
  }
  await enable('Foreign', other);
  const bad = await enable('Invalid');
  const eventId = await slack();
  await db.prisma.agentBatch.updateMany({
    where: { agentDefinitionId: bad.id },
    data: { channelId: 'C2' },
  });
  await decide(eventId, await automation('Immediate'));
  const first = await caller.eventDetail({ projectId, eventId });
  expect(first.batches.length + first.decisions.length).toBe(25);
  const next = await caller.eventDetail({ projectId, eventId, cursor: first.nextCursor ?? '' });
  expect(next.nextCursor).toBeNull();
  const batches = [...first.batches, ...next.batches];
  expect(new Set(batches.map((batch) => batch.batchId)).size).toBe(26);
  expect(batches.map((batch) => batch.agentName)).not.toContain('Invalid');
  expect(batches.map((batch) => batch.agentName)).not.toContain('Foreign');
  expect([...first.decisions, ...next.decisions]).toMatchObject([{ agentName: 'Immediate' }]);
});

it('keeps cancelled evidence tied to its frozen scope after edits on a shared connection', async () => {
  const { projectId, other, agent, slack, decide, automation } = await groupedFixture();
  const eventId = await slack();
  await decide(eventId, await automation('Out of scope', 'C2', other));
  await db.prisma.agentTrigger.updateMany({
    where: { agentDefinitionId: agent.id },
    data: {
      config: { version: 1, channelIds: ['C2'] },
    },
  });
  await db.prisma.agentBatch.updateMany({
    data: {
      status: 'CANCELLED',
      closedAt: new Date(),
      closeReason: 'CANCELLED',
    },
  });
  expect((await caller.eventDetail({ projectId, eventId })).batches).toMatchObject([
    { status: 'CANCELLED', closeReason: 'CANCELLED', decision: null },
  ]);
  expect((await caller.listEvents({ projectId: other })).items).toEqual([]);
  await expect(caller.eventDetail({ projectId: other, eventId })).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
});

it.each([
  "UPDATE AgentBatch SET status='SETTLED'",
  "UPDATE AgentBatchEvent SET role='unknown' WHERE position=2",
  "UPDATE AgentBatch SET appId='another'",
  "UPDATE AgentBatch SET partition='wrong'",
  'UPDATE AgentBatch SET memberCount=1',
  'UPDATE AgentBatch SET characterCount=characterCount+1',
  "UPDATE AgentBatch SET policy='{broken'",
  "UPDATE AgentConnection SET externalId='another'",
  'UPDATE AgentEvent SET payload=NULL WHERE slackReceiptOrder=2',
  "UPDATE AgentEvent SET payload='{broken' WHERE slackReceiptOrder=2",
  "UPDATE AgentEvent SET payload=json_set(payload,'$.channelId','C2') WHERE slackReceiptOrder=2",
])('hides the entire group for incomplete evidence after %s', async (sql) => {
  const { projectId, slack } = await groupedFixture();
  const eventId = await slack();
  await slack();
  expect((await caller.listEvents({ projectId })).items).toHaveLength(2);
  await db.prisma.$executeRawUnsafe(sql);
  expect((await caller.listEvents({ projectId })).items).toEqual([]);
  await expect(caller.eventDetail({ projectId, eventId })).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
});

it('does not use membership index keys as proof of project ownership', async () => {
  const { projectId, other, slack, agent } = await groupedFixture();
  const eventId = await slack();
  const observedAt = new Date(0);
  await db.prisma.agentEvent.update({ where: { id: eventId }, data: { observedAt } });
  await db.prisma.agentDefinition.update({ where: { id: agent.id }, data: { projectId: other } });
  expect((await caller.listEvents({ projectId: other })).items).toMatchObject([
    { id: eventId, observedAt: observedAt.toISOString() },
  ]);
  await db.prisma.$executeRaw`UPDATE AgentBatchEvent SET historyProjectId = ${projectId}`;
  expect((await caller.listEvents({ projectId })).items).toEqual([]);
  await expect(caller.eventDetail({ projectId, eventId })).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
});

it('keeps independently retained immediate evidence when a member expires', async () => {
  const { projectId, automation, decide, slack } = await groupedFixture();
  const eventId = await slack();
  const id = await decide(eventId, await automation('Immediate'));
  await db.prisma.agentEvent.update({
    where: { id: eventId },
    data: { payloadExpiresAt: new Date(0) },
  });
  await db.prisma.agentEvaluation.update({ where: { id }, data: { expiresAt: new Date(0) } });
  expect(await caller.eventDetail({ projectId, eventId })).toMatchObject({
    decisions: [{ agentName: 'Immediate' }],
    batches: [],
  });
});
