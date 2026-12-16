import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  createLedgerFixture,
  executionConfig,
  validatedIntent,
} from '@/backend/services/agent-definition/resources/testing/agent-ledger.test-support';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';
import { agentRunInputSchema } from '@/shared/schemas/agent-definition.schema';
import type { AgentEvaluationPorts } from './agent-event-evaluation.service';
import { resolveSlackEventContext } from './slack/slack-event-context';

let db: IntegrationDatabase;
let runtime: typeof import('../index');
let runs: typeof import('../resources/agent-run.accessor');
let fixture: Awaited<ReturnType<typeof createLedgerFixture>>;

const signal = new AbortController().signal;
const base = Date.now();
const at = (seconds: number) => new Date(base + seconds * 1000);
const immediate = {
  version: 1,
  channelIds: ['C1'],
  messageContains: 'bug',
  context: { includeThread: true, nearbyMessageCount: 5 },
};
const settings = {
  type: 'SLACK_MESSAGE' as const,
  activationBoundary: {
    provider: 'SLACK',
    workspaceId: 'T1',
    appId: 'A1',
    channels: [{ channelId: 'C1', eventTs: '1.0' }],
  },
};
const ports: AgentEvaluationPorts = {
  resolveExecution: async () => executionConfig,
  resolveSlackContext: async () => ({ status: 'RESOLVED', context: [] }),
};

beforeAll(async () => {
  db = await createIntegrationDatabase();
  runtime = await vi.importActual('../index');
  runs = await vi.importActual('../resources/agent-run.accessor');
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
    data: { provider: 'SLACK', externalId: 'T1', appId: 'A1', credentialsEncrypted: 'bot' },
  });
  await db.prisma.agentTrigger.update({
    where: { id: fixture.triggerId },
    data: {
      ...settings,
      config: {
        ...immediate,
        collection: { groupBy: 'THREAD', quietSeconds: 15, maxSeconds: 120 },
      },
    },
  });
  vi.useFakeTimers({ toFake: ['Date'], now: base });
});

async function post(
  eventTs = '12.0',
  text = 'Bug',
  actorId = 'U1',
  threadTs: string | null = '10.0'
) {
  const result = await runtime.ingestEvent({
    connectionId: fixture.connectionId,
    providerEventId: crypto.randomUUID(),
    payload: {
      version: 1,
      provider: 'SLACK',
      action: 'message',
      workspaceId: 'T1',
      appId: 'A1',
      channelId: 'C1',
      eventTs,
      threadTs,
      actorType: 'HUMAN',
      actorId,
      subtype: null,
      text,
      occurredAt: at(-30).toISOString(),
      observedAt: at(-20).toISOString(),
      sourceUrl: `https://slack.com/archives/C1/p${eventTs.replace('.', '')}`,
    },
  });
  return result.eventId;
}
function evaluate(overrides: Partial<AgentEvaluationPorts> = {}) {
  expect(runtime.AgentBatchEvaluationService).toBeTypeOf('function');
  return new runtime.AgentBatchEvaluationService({ ...ports, ...overrides }).evaluateDue(signal);
}
async function batch() {
  return db.prisma.agentBatch.findFirstOrThrow({ include: { evaluation: true } });
}

it('seals at the deadline, freezes Slack order with receipt ties and admits one opening-event run', async () => {
  const seed = await post('12.000000000000000002');
  const correction = await post('12.000000000000000001', 'fixed', 'U2');
  const tie = await post('12.000000000000000001', 'reopened', 'U3');
  vi.setSystemTime(at(14));
  await evaluate();
  expect((await batch()).status).toBe('COLLECTING');
  vi.setSystemTime(at(15));
  const context: AgentEvaluationPorts['resolveSlackContext'] = (event, config, abort) =>
    resolveSlackEventContext(
      { event, config },
      {
        credentials: async () => ({ workspaceId: 'T1', token: 'token' }),
        request: async (url) => {
          const thread = String(url).includes('conversations.replies');
          const message = (ts: string, text: string) => ({ type: 'message', user: 'U5', ts, text });
          return Response.json({
            ok: true,
            messages: [
              message('12.000000000000000001', 'duplicate member'),
              message('10.0', 'earlier thread'),
              ...(thread ? [] : [message('9.0', 'history'), message('9.0', 'history')]),
            ],
          });
        },
      },
      abort
    );
  await Promise.all([
    evaluate({ resolveSlackContext: context }),
    evaluate({ resolveSlackContext: context }),
  ]);
  const [run] = await db.prisma.agentRun.findMany();
  expect(await db.prisma.agentRun.count()).toBe(1);
  expect(run).toMatchObject({ eventId: seed, status: 'QUEUED' });
  expect(await db.prisma.agentEvaluation.count()).toBe(1);
  expect(await batch()).toMatchObject({
    status: 'SETTLED',
    closeReason: 'QUIET',
    closedAt: at(15),
    evaluation: { eventId: seed, status: 'MATCHED', runId: run?.id },
  });
  expect(await db.prisma.agentInitialDelivery.count()).toBe(1);
  const input = agentRunInputSchema.parse(run?.input);
  expect(input.sourceUrl).toBe('https://slack.com/archives/C1/p12000000000000000002');
  const items = input.context;
  expect(items.filter(({ id }) => id.endsWith(':message')).map(({ id }) => id)).toEqual(
    [correction, tie, seed].map((id) => `${id}:message`)
  );
  expect(items[0]).toMatchObject({
    text: expect.stringMatching(/continuation[\s\S]+U2/i),
    url: 'https://slack.com/archives/C1/p12000000000000000001',
  });
  expect(items[4]?.text).toMatch(/trigger/i);
  const history = items
    .slice(6)
    .map(({ text }) => text)
    .join('');
  expect(history).not.toContain('duplicate member');
  expect(history.match(/earlier thread/g)).toHaveLength(1);
  expect(history.match(/history/g)).toHaveLength(1);
});

it('keeps the opening thread and requires its history before a delayed standalone channel member', async () => {
  await db.prisma.agentTrigger.update({
    where: { id: fixture.triggerId },
    data: {
      config: {
        ...immediate,
        context: { includeThread: true, nearbyMessageCount: 0 },
        collection: { groupBy: 'CHANNEL', quietSeconds: 15, maxSeconds: 120 },
      },
    },
  });
  const opener = await post();
  await post('11.0', 'earlier standalone', 'U2', null);
  vi.setSystemTime(at(15));
  let unavailable = true;
  const context: AgentEvaluationPorts['resolveSlackContext'] = (event, config, abort) =>
    resolveSlackEventContext(
      { event, config },
      {
        credentials: async () => ({ workspaceId: 'T1', token: 'token' }),
        request: async (url) => {
          const query = new URL(String(url)).searchParams;
          if (
            query.get('ts') !== '10.0' ||
            query.get('latest') !== '11.0' ||
            query.get('inclusive') !== 'false'
          ) {
            return Response.json({ ok: false, error: 'thread_not_found' });
          }
          return unavailable
            ? Response.json({ ok: false, error: 'internal_error' })
            : Response.json({
                ok: true,
                messages: [
                  { type: 'message', user: 'U5', ts: '10.0', text: 'original thread' },
                  { type: 'message', user: 'U6', ts: '11.0', text: 'at cutoff' },
                ],
              });
        },
      },
      abort
    );
  await evaluate({ resolveSlackContext: context });
  expect(await db.prisma.agentRun.count()).toBe(0);
  expect((await batch()).evaluation).toMatchObject({
    eventId: opener,
    status: 'ERROR',
    reasonCode: 'SLACK_CONTEXT_RETRY',
    nextAttemptAt: at(45),
  });
  unavailable = false;
  vi.setSystemTime(at(45));
  await evaluate({ resolveSlackContext: context });
  const run = await db.prisma.agentRun.findFirstOrThrow();
  const history = agentRunInputSchema.parse(run.input).context.at(-1);
  expect(history).toMatchObject({
    id: `${opener}:thread`,
    text: expect.stringContaining('original thread'),
  });
  expect(history?.text).not.toContain('at cutoff');
});

it('runs a second immediate automation independently and admits a size closure before its deadline', async () => {
  const definition = await db.prisma.agentDefinition.findFirstOrThrow();
  const second = await db.prisma.agentDefinition.create({
    data: {
      projectId: definition.projectId,
      name: 'Immediate',
      instructions: 'Check',
      isEnabled: true,
      validatedIntent: validatedIntent(),
      triggers: {
        create: {
          ...settings,
          connectionId: fixture.connectionId,
          description: 'Check',
          config: immediate,
          isConfigured: true,
          isEnabled: true,
          activationState: 'ACTIVE',
        },
      },
    },
  });
  const seed = await post('11.0', 'Bug'.padEnd(100_000, 'x'));
  await new runtime.AgentEventEvaluationService(ports).evaluatePendingEvents(signal);
  await evaluate();
  expect(
    await db.prisma.agentRun.findMany({
      where: { eventId: seed },
      select: { agentDefinitionId: true },
    })
  ).toEqual(
    expect.arrayContaining([
      { agentDefinitionId: second.id },
      { agentDefinitionId: fixture.definitionId },
    ])
  );
  expect(await batch()).toMatchObject({ status: 'SETTLED', closeReason: 'SIZE' });
});

it('reclaims a crashed worker and ignores its stale context result even before the new worker settles', async () => {
  await post();
  vi.setSystemTime(at(15));
  await evaluate({
    resolveSlackContext: async () => {
      const sealed = await batch();
      expect(sealed.status).toBe('SEALED');
      vi.setSystemTime(sealed.leaseExpiresAt ?? at(15));
      const abort = new AbortController();
      await new runtime.AgentBatchEvaluationService({
        ...ports,
        resolveExecution: async () => {
          abort.abort();
          return executionConfig;
        },
      }).evaluateDue(abort.signal);
      return { status: 'RESOLVED', context: [{ id: 'stale', text: 'stale' }] };
    },
  });
  expect(await batch()).toMatchObject({ leaseGeneration: 2, evaluationId: null });
  const sealed = await batch();
  vi.setSystemTime(sealed.leaseExpiresAt ?? at(15));
  await evaluate();
  expect(await batch()).toMatchObject({ leaseGeneration: 3, status: 'SETTLED' });
  expect(await db.prisma.agentRun.count()).toBe(1);
});

it('resumes a saved match after interruption without resolving execution or context again', async () => {
  const eventId = await post();
  vi.setSystemTime(at(15));
  vi.spyOn(runs.agentRunAccessor, 'admitRun').mockRejectedValueOnce(new Error('interrupted'));
  await expect(evaluate()).rejects.toThrow('interrupted');
  const sealed = await batch();
  expect(sealed).toMatchObject({
    status: 'SEALED',
    evaluation: { status: 'MATCHED', runId: null },
  });
  vi.setSystemTime(sealed.leaseExpiresAt ?? at(16));
  await evaluate({
    resolveExecution: async () => {
      throw new Error('resolver offline');
    },
  });
  expect(await batch()).toMatchObject({
    status: 'SETTLED',
    evaluation: { attemptCount: 1, eventId },
  });
  expect(await db.prisma.agentRun.count()).toBe(1);
});

it('shares bounded context retries and records one decision', async () => {
  await post();
  vi.setSystemTime(at(15));
  await evaluate({
    resolveSlackContext: async () => {
      throw new Error('network');
    },
  });
  expect(await batch()).toMatchObject({
    status: 'SEALED',
    evaluation: { status: 'ERROR', nextAttemptAt: at(45), reasonCode: 'SLACK_CONTEXT_RETRY' },
  });
  vi.setSystemTime(at(44));
  await evaluate();
  expect(await db.prisma.agentRun.count()).toBe(0);
  vi.setSystemTime(at(45));
  await evaluate();
  expect(await db.prisma.agentEvaluation.count()).toBe(1);
  expect(await batch()).toMatchObject({
    status: 'SETTLED',
    evaluation: { attemptCount: 2, status: 'MATCHED' },
  });
  expect(await db.prisma.agentRun.count()).toBe(1);
});

it('settles queue overflow without a second run or a retry loop', async () => {
  const { configService } = await vi.importActual<
    typeof import('@/backend/services/config.service')
  >('@/backend/services/config.service');
  vi.spyOn(configService, 'getAgentRuntimeLimits').mockReturnValue({
    ...configService.getAgentRuntimeLimits(),
    waitingPerDefinition: 1,
  });
  await post();
  vi.setSystemTime(at(1));
  const second = await post('15.0', 'Bug', 'U1', '14.0');
  vi.setSystemTime(at(16));
  await evaluate();
  await evaluate();
  expect(await db.prisma.agentRun.count()).toBe(1);
  expect(
    await db.prisma.agentBatch.findFirstOrThrow({
      where: { openingEventId: second },
      include: { evaluation: true },
    })
  ).toMatchObject({
    status: 'SETTLED',
    evaluation: { status: 'SKIPPED', reasonCode: 'QUEUE_OVERFLOW', runId: null },
  });
});

it.each(['triggerRevision', 'activationGeneration', 'continuation'] as const)(
  'fences %s changes during context resolution',
  async (field) => {
    await post();
    const continuation = await post('13.0', 'continued');
    vi.setSystemTime(at(15));
    await evaluate({
      resolveSlackContext: async () => {
        if (field === 'continuation') {
          await db.prisma.agentEvent.update({
            where: { id: continuation },
            data: { payloadExpiresAt: at(14) },
          });
        } else {
          await db.prisma.agentTrigger.update({
            where: { id: fixture.triggerId },
            data: { [field]: 2 },
          });
        }
        return { status: 'RESOLVED', context: [] };
      },
    });
    expect(await db.prisma.agentRun.count()).toBe(0);
    expect(await db.prisma.agentEvaluation.count()).toBe(0);
  }
);

it('rejects an immediate write for a grouped trigger', async () => {
  expect(await fixture.evaluation(await post())).toMatchObject({ status: 'REJECTED' });
  expect(await db.prisma.agentEvaluation.count()).toBe(0);
});

it('rejects unlinked grouped admission even when the opening event already has a run', async () => {
  await post();
  vi.setSystemTime(at(15));
  await evaluate();
  const settled = await batch();
  if (!settled.evaluationId) {
    throw new Error('missing decision');
  }
  await db.prisma.agentBatch.delete({ where: { id: settled.id } });
  expect(
    await runtime.admitRun({
      evaluationId: settled.evaluationId,
      definitionRevision: 1,
      triggerRevision: 1,
      activationGeneration: 1,
    })
  ).toMatchObject({ status: 'REJECTED' });
});

it('never classifies only the opening event under a semantic filter', async () => {
  await db.prisma.agentTrigger.update({
    where: { id: fixture.triggerId },
    data: { filterInstructions: 'Only unresolved bugs' },
  });
  await post();
  await post('13.0', 'fixed');
  vi.setSystemTime(at(15));
  await evaluate({
    isClassifierProven: () => true,
    classifyEvent: async () => ({
      status: 'DECIDED',
      decision: 'match',
      classifier: {
        provider: 'CLAUDE',
        model: 'haiku',
        promptVersion: 'single',
        inputHash: 'a'.repeat(64),
      },
    }),
  });
  expect(await db.prisma.agentRun.count()).toBe(0);
  expect(await batch()).toMatchObject({ status: 'SETTLED', evaluation: { status: 'SKIPPED' } });
});

it('leaves STARTING membership open while catch-up is in progress', async () => {
  await post();
  await db.prisma.agentTrigger.update({
    where: { id: fixture.triggerId },
    data: { activationState: 'STARTING' },
  });
  vi.setSystemTime(at(15));
  await evaluate();
  expect(await batch()).toMatchObject({ status: 'COLLECTING', leaseGeneration: 0 });
});

it('does not evaluate a grouped definition after a second trigger becomes configured', async () => {
  await post();
  await fixture.secondTrigger();
  vi.setSystemTime(at(15));
  await evaluate();
  expect(await db.prisma.agentRun.count()).toBe(0);
  expect(await db.prisma.agentEvaluation.count()).toBe(0);
});

it('checks every continuation again inside reservation after the decision commits', async () => {
  await post();
  const continuation = await post('13.0', 'continued');
  vi.setSystemTime(at(15));
  const admit = runs.agentRunAccessor.admitRun;
  vi.spyOn(runs.agentRunAccessor, 'admitRun').mockImplementationOnce(async (input) => {
    await db.prisma.agentEvent.update({
      where: { id: continuation },
      data: { payloadExpiresAt: at(14) },
    });
    return admit(input);
  });
  await evaluate();
  expect((await batch()).evaluation).toMatchObject({ status: 'MATCHED', runId: null });
  expect(await db.prisma.agentRun.count()).toBe(0);
});

it('does not let an ineligible batch hide newer work', async () => {
  const expired = await post();
  vi.setSystemTime(at(1));
  const valid = await post('15.0', 'Bug', 'U1', '14.0');
  await db.prisma.agentEvent.update({ where: { id: expired }, data: { payloadExpiresAt: at(14) } });
  vi.setSystemTime(at(16));
  await evaluate();
  expect(await db.prisma.agentRun.findMany()).toMatchObject([{ eventId: valid }]);
});

it('cannot reserve an earlier grouped match through another trigger’s admission', async () => {
  const eventId = await post();
  vi.setSystemTime(at(15));
  vi.spyOn(runs.agentRunAccessor, 'admitRun').mockRejectedValueOnce(new Error('interrupted'));
  await expect(evaluate()).rejects.toThrow('interrupted');
  const trigger = await fixture.secondTrigger();
  await db.prisma.agentTrigger.update({
    where: { id: trigger.id },
    data: { ...settings, config: immediate },
  });
  await fixture.admit(eventId, { triggerId: trigger.id });
  expect(await db.prisma.agentRun.count()).toBe(0);
});
