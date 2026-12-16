import { afterAll, beforeAll, expect, it, vi } from 'vitest';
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

  async function slack(channelId = 'C1', reaction = false) {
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
              eventTs: '10.100',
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
    data: { config: { version: 1, channelIds: ['C2'] } },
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
