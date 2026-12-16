import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  createBatchFixture,
  at,
  base,
} from '@/backend/services/agent-definition/resources/testing/agent-batch.test-support';
import { executionConfig } from '@/backend/services/agent-definition/resources/testing/agent-ledger.test-support';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';
import type { AgentEvaluationPorts } from './agent-event-evaluation.service';

let db: IntegrationDatabase;
let runtime: typeof import('../index');
let fixture: Awaited<ReturnType<typeof createBatchFixture>>;
const filterInstructions = 'Only unresolved bugs';
const classifier = {
  provider: 'CLAUDE' as const,
  model: 'haiku',
  promptVersion: 'agent-batch-classification-v1',
  inputHash: 'b'.repeat(64),
};
type Classify = NonNullable<AgentEvaluationPorts['classifyEvent']>;
const match = { status: 'DECIDED', decision: 'match', classifier } as const;

beforeAll(async () => {
  db = await createIntegrationDatabase();
  runtime = await vi.importActual('../index');
}, 30_000);
afterAll(async () => {
  await destroyIntegrationDatabase(db);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
beforeEach(async () => {
  fixture = await createBatchFixture(db, runtime);
  await db.prisma.agentTrigger.update({
    where: { id: fixture.triggerId },
    data: { filterInstructions },
  });
  vi.useFakeTimers({ toFake: ['Date'], now: base });
  await fixture.post('12.0', 'Bug');
  await fixture.post('14.0', 'Fixed now', 'U2');
  await fixture.post('13.0', 'Cannot sign in', 'U3');
  vi.setSystemTime(at(15));
});

function evaluate(classifyEvent: Classify, overrides: Partial<AgentEvaluationPorts> = {}) {
  return new runtime.AgentBatchEvaluationService({
    resolveExecution: async () => executionConfig,
    resolveSlackContext: async () => ({
      status: 'RESOLVED',
      context: [{ id: 'earlier', text: 'outside the exchange' }],
    }),
    classifyEvent,
    isClassifierProven: () => false,
    isBatchClassifierProven: () => true,
    ...overrides,
  }).evaluateDue(new AbortController().signal);
}

it.each([
  ['match', 'SEMANTIC_FILTER_MATCH', 1],
  ['skip', 'SEMANTIC_FILTER_SKIP', 0],
  ['uncertain', 'SEMANTIC_FILTER_UNCERTAIN', 0],
] as const)(
  'classifies the ordered exchange exactly once for a %s',
  async (decision, reasonCode, runs) => {
    const classify = vi.fn<Classify>().mockResolvedValue({ ...match, decision });
    await evaluate(classify);
    await evaluate(classify);
    expect(classify).toHaveBeenCalledTimes(1);
    expect(classify.mock.calls[0]?.[0]).toEqual({
      provider: 'CLAUDE',
      filterInstructions,
      event: {
        kind: 'SLACK_BATCH',
        messages: [
          { role: 'TRIGGER', text: 'Bug' },
          { role: 'CONTINUATION', text: 'Cannot sign in' },
          { role: 'CONTINUATION', text: 'Fixed now' },
        ],
      },
    });
    expect(await db.prisma.agentEvaluation.findMany()).toMatchObject([
      { reasonCode, classifier, nextAttemptAt: null },
    ]);
    expect(await db.prisma.agentRun.count()).toBe(runs);
  }
);

it('yields to a queued run between slow classifications and resumes the unclaimed group', async () => {
  await evaluate(async () => match);
  const queued = await db.prisma.agentRun.findFirstOrThrow({ where: { status: 'QUEUED' } });
  for (const ts of ['20.0', '21.0', '22.0']) {
    await fixture.post(ts, 'Bug', 'U1', null);
  }
  vi.setSystemTime(at(30));
  let elapsed = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
  const slowSkip: Classify = async () => {
    elapsed += 4400;
    return { ...match, decision: 'skip' };
  };

  await evaluate(slowSkip);
  expect(await runtime.claimNextRun()).toMatchObject({ status: 'CLAIMED', runId: queued.id });
  expect(elapsed).toBe(8800);
  expect(await db.prisma.agentBatch.count({ where: { leaseGeneration: 0 } })).toBe(1);

  await evaluate(slowSkip);
  expect(await db.prisma.agentBatch.count({ where: { status: 'SETTLED' } })).toBe(4);
  expect(await db.prisma.agentEvaluation.count({ where: { status: 'SKIPPED' } })).toBe(3);
});

it('rejects single-event proof when the configured Claude provider lacks batch proof', async () => {
  await db.prisma.agentDefinition.update({
    where: { id: fixture.definitionId },
    data: { executionConfig },
  });
  const classify = vi.fn<Classify>().mockResolvedValue(match);
  await evaluate(classify, {
    isClassifierProven: () => true,
    isBatchClassifierProven: (provider) => provider === 'CODEX',
  });
  expect(classify).not.toHaveBeenCalled();
  expect(await db.prisma.agentEvaluation.findFirstOrThrow()).toMatchObject({
    status: 'SKIPPED',
    reasonCode: 'SEMANTIC_FILTER_PROVIDER_UNPROVEN',
    classifier: null,
  });
  expect(await db.prisma.agentRun.count()).toBe(0);
});

it('requires Codex batch proof when the inherited provider resolves to proven Claude', async () => {
  const classify = vi.fn<Classify>().mockResolvedValue(match);
  await evaluate(classify, {
    isClassifierProven: () => true,
    isBatchClassifierProven: (provider) => provider === 'CLAUDE',
  });
  expect(classify).not.toHaveBeenCalled();
  expect(await db.prisma.agentEvaluation.findFirstOrThrow()).toMatchObject({
    status: 'SKIPPED',
    reasonCode: 'SEMANTIC_FILTER_UNAVAILABLE',
    classifier: null,
  });
  expect(await db.prisma.agentRun.count()).toBe(0);
});

it('uses identical classification inputs across bounded retries despite changing fetched history', async () => {
  const classify = vi
    .fn<Classify>()
    .mockResolvedValue({ status: 'FAILED', failure: 'TIMEOUT', classifier });
  for (let i = 0; i < 5; i++) {
    vi.setSystemTime(at(15 + 3600 * i));
    await evaluate(classify, {
      resolveSlackContext: async () => ({
        status: 'RESOLVED',
        context: [{ id: 'history', text: String(i) }],
      }),
    });
  }
  expect(classify).toHaveBeenCalledTimes(4);
  const inputs = classify.mock.calls.map(([input]) => input);
  expect(inputs[0]?.event).toMatchObject({ kind: 'SLACK_BATCH' });
  expect(inputs).toEqual(Array(4).fill(inputs[0]));
  expect(await db.prisma.agentEvaluation.findMany()).toMatchObject([
    {
      status: 'ERROR',
      reasonCode: 'SEMANTIC_FILTER_TIMEOUT',
      attemptCount: 4,
      nextAttemptAt: null,
      classifier,
    },
  ]);
  expect(await db.prisma.agentRun.count()).toBe(0);
});

it('discards a match if the trigger changes during inference', async () => {
  const classify = vi.fn<Classify>(async () => {
    await db.prisma.agentTrigger.update({
      where: { id: fixture.triggerId },
      data: { triggerRevision: 2 },
    });
    return match;
  });
  await evaluate(classify);
  expect(classify).toHaveBeenCalledTimes(1);
  expect(await db.prisma.agentEvaluation.count()).toBe(0);
  expect(await db.prisma.agentRun.count()).toBe(0);
});
