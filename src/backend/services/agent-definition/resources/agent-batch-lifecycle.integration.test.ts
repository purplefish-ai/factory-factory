import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';
import {
  at,
  base,
  createBatchFixture,
  immediate,
  settings,
} from './testing/agent-batch.test-support';
import { executionConfig } from './testing/agent-ledger.test-support';

let db: IntegrationDatabase;
let runtime: typeof import('../index');
let runs: typeof import('./agent-run.accessor');
let fixture: Awaited<ReturnType<typeof createBatchFixture>>;

const signal = new AbortController().signal;
const ports = {
  resolveExecution: async () => executionConfig,
  resolveSlackContext: async () => ({ status: 'RESOLVED' as const, context: [] }),
};
beforeAll(async () => {
  db = await createIntegrationDatabase();
  runtime = await vi.importActual('../index');
  runs = await vi.importActual('./agent-run.accessor');
}, 30_000);
afterAll(async () => {
  await destroyIntegrationDatabase(db);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
beforeEach(async () => {
  fixture = await createBatchFixture(db, runtime);
  vi.useFakeTimers({ toFake: ['Date'], now: base });
});

function evaluate(resolveSlackContext = ports.resolveSlackContext) {
  return new runtime.AgentBatchEvaluationService({ ...ports, resolveSlackContext }).evaluateDue(
    signal
  );
}
function batch() {
  return db.prisma.agentBatch.findFirstOrThrow({ include: { evaluation: true } });
}
function event(id: string) {
  return db.prisma.agentEvent.findUniqueOrThrow({ where: { id } });
}
function prune() {
  return new runtime.AgentLedgerRetentionService().pruneExpired(signal);
}
async function pause() {
  const { agentActivationAccessor } = await vi.importActual<
    typeof import('./agent-activation.accessor')
  >('./agent-activation.accessor');
  const definition = await db.prisma.agentDefinition.findFirstOrThrow();
  return agentActivationAccessor.pause({
    agentId: definition.id,
    projectId: definition.projectId,
    expectedManagementRevision: definition.managementRevision,
  });
}
async function edit(remove = false) {
  const { agentRevisionAccessor } = await vi.importActual<
    typeof import('./agent-revision.accessor')
  >('./agent-revision.accessor');
  const { definitionId, triggerId, connectionId } = fixture;
  return db.prisma.$transaction((tx) =>
    agentRevisionAccessor.reviseDefinition(
      tx,
      definitionId,
      { name: 'Investigator', instructions: 'Investigate bugs', executionConfig: { version: 1 } },
      remove
        ? []
        : [
            {
              id: triggerId,
              connectionId,
              type: 'SLACK_MESSAGE',
              description: 'Check',
              isEnabled: false,
              filterInstructions: null,
              config: immediate,
            },
          ]
    )
  );
}

it('revokes the lease while Slack is reading context and ignores its late result', async () => {
  await fixture.post();
  vi.setSystemTime(at(15));
  await evaluate(async () => {
    vi.setSystemTime(at(18));
    await pause();
    return ports.resolveSlackContext();
  });
  expect(await batch()).toMatchObject({
    status: 'CANCELLED',
    closeReason: 'QUIET',
    closedAt: at(15),
    leaseExpiresAt: null,
    leaseGeneration: 2,
    evaluationId: null,
  });
  expect(await db.prisma.agentRun.count()).toBe(0);
});

it('preserves size seals and closes overdue and open windows separately on a bulk edit', async () => {
  await fixture.post('11.0', 'Bug'.padEnd(100_000, 'x'));
  vi.setSystemTime(at(1));
  await fixture.post('12.0');
  vi.setSystemTime(at(13));
  await fixture.post('14.0', 'Bug', 'U1', '13.0');
  vi.setSystemTime(at(20));
  await edit();
  expect(
    await db.prisma.agentBatch.findMany({ orderBy: { firstReceivedAt: 'asc' } })
  ).toMatchObject([
    { status: 'CANCELLED', closedAt: at(0), closeReason: 'SIZE' },
    { status: 'CANCELLED', closedAt: at(16), closeReason: 'QUIET' },
    { status: 'CANCELLED', closedAt: at(20), closeReason: 'CANCELLED' },
  ]);
});

it('records maximum when cancelled exactly at a shared quiet and maximum deadline', async () => {
  await db.prisma.agentTrigger.update({
    where: { id: fixture.triggerId },
    data: {
      config: { ...immediate, collection: { groupBy: 'THREAD', quietSeconds: 15, maxSeconds: 15 } },
    },
  });
  await fixture.post();
  vi.setSystemTime(at(15));
  await pause();
  expect(await batch()).toMatchObject({
    status: 'CANCELLED',
    closedAt: at(15),
    closeReason: 'MAXIMUM',
  });
});

it('settles a committed match when a policy edit wins the race with admission', async () => {
  await fixture.post();
  vi.setSystemTime(at(15));
  const admit = runs.agentRunAccessor.admitRun;
  vi.spyOn(runs.agentRunAccessor, 'admitRun').mockImplementationOnce(async (input) => {
    await edit();
    return admit(input);
  });
  await evaluate();
  expect(await batch()).toMatchObject({
    status: 'CANCELLED',
    leaseExpiresAt: null,
    evaluation: { status: 'SKIPPED', reasonCode: 'STALE_REVISION', runId: null },
  });
  expect(await db.prisma.agentRun.count()).toBe(0);
});

it('stops retrying an invalid saved match after reclaiming a dead worker', async () => {
  await fixture.post();
  vi.setSystemTime(at(15));
  vi.spyOn(runs.agentRunAccessor, 'admitRun').mockRejectedValueOnce(new Error('interrupted'));
  await expect(evaluate()).rejects.toThrow('interrupted');
  await db.prisma.agentEvaluation.updateMany({ data: { configurationSnapshot: {} } });
  vi.setSystemTime(at(195));
  await evaluate();
  expect(await batch()).toMatchObject({
    status: 'CANCELLED',
    leaseExpiresAt: null,
    evaluation: { status: 'SKIPPED', reasonCode: 'INVALID_STORED_DATA', runId: null },
  });
  expect(await db.prisma.agentRun.count()).toBe(0);
});

it('cancels collecting and retrying batches when the trigger is removed', async () => {
  await fixture.post();
  vi.setSystemTime(at(15));
  await evaluate(async () => {
    throw new Error('network');
  });
  expect((await batch()).evaluation?.nextAttemptAt).toEqual(at(45));
  await fixture.post('13.0');
  await edit(true);
  expect(await db.prisma.agentBatch.findMany({ where: { status: 'CANCELLED' } })).toHaveLength(2);
  expect(await db.prisma.agentEvaluation.findFirstOrThrow()).toMatchObject({
    status: 'SKIPPED',
    nextAttemptAt: null,
  });
});

it('cancels provisional membership when verification fails', async () => {
  await fixture.post();
  const { triggerId, connectionId } = fixture;
  await db.prisma.agentTrigger.update({
    where: { id: triggerId },
    data: { activationState: 'STARTING', isEnabled: false },
  });
  const { slackActivationAccessor } = await vi.importActual<
    typeof import('./slack/slack-activation.accessor')
  >('./slack/slack-activation.accessor');
  expect(
    await slackActivationAccessor.complete({ triggerId, connectionId, generation: 1 }, at(30))
  ).toBe('PAUSED');
  expect((await batch()).status).toBe('CANCELLED');
});

it.each(['connection', 'project', 'continuation'])(
  'settles a retry after the %s becomes ineligible',
  async (kind) => {
    await fixture.post();
    const member = await fixture.post('13.0');
    vi.setSystemTime(at(15));
    await evaluate(async () => {
      throw new Error('network');
    });
    if (kind === 'connection') {
      await db.prisma.agentConnection.updateMany({ data: { isEnabled: false } });
    } else if (kind === 'project') {
      await db.prisma.project.updateMany({ data: { isArchived: true } });
    } else {
      await db.prisma.agentEvent.update({
        where: { id: member },
        data: { payloadExpiresAt: at(30) },
      });
    }
    vi.setSystemTime(at(45));
    await evaluate();
    expect(await batch()).toMatchObject({
      status: 'CANCELLED',
      leaseExpiresAt: null,
      evaluation: { status: 'SKIPPED', nextAttemptAt: null, attemptCount: 1 },
    });
    expect(await db.prisma.agentRun.count()).toBe(0);
  }
);

it('protects expired continuations until cancellation and then prunes each payload independently', async () => {
  const opener = await fixture.post();
  const member = await fixture.post('13.0');
  await db.prisma.agentEvent.update({ where: { id: member }, data: { payloadExpiresAt: at(10) } });
  vi.setSystemTime(at(10));
  await prune();
  expect((await event(member)).payload).not.toBeNull();
  vi.setSystemTime(at(15));
  await evaluate();
  await prune();
  expect((await event(member)).payload).toBeNull();
  expect((await event(opener)).payload).not.toBeNull();
  vi.setSystemTime((await event(opener)).payloadExpiresAt);
  await prune();
  expect(await db.prisma.agentBatch.count()).toBe(0);
  expect(await db.prisma.agentBatchEvent.count()).toBe(0);
});

it('keeps continuation evidence while the run is active without changing queue cancellation', async () => {
  await fixture.post();
  const member = await fixture.post('13.0');
  vi.setSystemTime(at(15));
  await evaluate();
  await db.prisma.agentEvent.update({ where: { id: member }, data: { payloadExpiresAt: at(20) } });
  vi.setSystemTime(at(20));
  await prune();
  expect((await event(member)).payload).not.toBeNull();
  expect(await pause()).toMatchObject({ cancelledRunCount: 1 });
  await prune();
  expect((await event(member)).payload).toBeNull();
  expect(await batch()).toMatchObject({ status: 'SETTLED', evaluation: { status: 'MATCHED' } });
});

it('lets claimed runs finish and keeps the members through recovery after a pause', async () => {
  await fixture.post();
  const member = await fixture.post('13.0');
  vi.setSystemTime(at(15));
  await evaluate();
  expect(await runtime.claimNextRun()).toMatchObject({ status: 'CLAIMED' });
  expect(await pause()).toMatchObject({ cancelledRunCount: 0 });
  expect(await db.prisma.agentRun.findFirstOrThrow()).toMatchObject({ status: 'RUNNING' });
  await db.prisma.agentEvent.update({ where: { id: member }, data: { payloadExpiresAt: at(20) } });
  vi.setSystemTime(at(20));
  await prune();
  expect((await event(member)).payload).not.toBeNull();
  await db.prisma.agentRun.updateMany({
    data: { status: 'COMPLETED', launchPhase: 'FINISHED', completedAt: at(20) },
  });
  await prune();
  expect((await event(member)).payload).not.toBeNull();
  await db.prisma.agentRun.updateMany({ data: { leaseExpiresAt: null } });
  await prune();
  expect((await event(member)).payload).toBeNull();
});

it('expires the opening decision without replaying a later member through an immediate policy', async () => {
  const opener = await fixture.post();
  const member = await fixture.post('13.0');
  await db.prisma.agentEvent.update({ where: { id: opener }, data: { payloadExpiresAt: at(20) } });
  vi.setSystemTime(at(15));
  await evaluate();
  await edit();
  vi.setSystemTime(at(20));
  await prune();
  expect(await db.prisma.agentEvaluation.count()).toBe(0);
  expect((await event(opener)).payload).toBeNull();
  expect((await event(member)).payload).not.toBeNull();
  await db.prisma.agentTrigger.update({
    where: { id: fixture.triggerId },
    data: { ...settings, isEnabled: true, activationState: 'ACTIVE', activationGeneration: 3 },
  });
  const fresh = await fixture.post('14.0');
  await new runtime.AgentEventEvaluationService(ports).evaluatePendingEvents(signal);
  expect(await db.prisma.agentRun.findMany({ where: { status: 'QUEUED' } })).toMatchObject([
    { eventId: fresh },
  ]);
  expect(await db.prisma.agentEvaluation.findMany({ where: { eventId: member } })).toHaveLength(0);
  vi.setSystemTime((await event(member)).payloadExpiresAt);
  await prune();
  expect(await db.prisma.agentBatch.count()).toBe(0);
  vi.setSystemTime((await event(member)).identityExpiresAt);
  await prune();
  expect(await db.prisma.agentEvent.findUnique({ where: { id: member } })).toBeNull();
  expect(await db.prisma.$queryRawUnsafe('PRAGMA foreign_key_check')).toEqual([]);
});

async function rollbackActivation() {
  const { configService } = await vi.importActual<
    typeof import('@/backend/services/config.service')
  >('@/backend/services/config.service');
  vi.spyOn(configService, 'getAgentRuntimeLimits').mockReturnValue({
    ...configService.getAgentRuntimeLimits(),
    slackGroupingEnabled: false,
  });
  return new runtime.AgentActivationService({
    prepareBaseline: () => Promise.reject(new Error('No GitHub source')),
  });
}

it('pauses grouping on rollback without touching claimed work, immediate triggers or evidence', async () => {
  const first = await fixture.post();
  vi.setSystemTime(at(15));
  await evaluate();
  expect(await runtime.claimNextRun()).toMatchObject({ status: 'CLAIMED' });
  await fixture.post('16.0');
  vi.setSystemTime(at(30));
  await evaluate();
  await fixture.post('31.0');
  const { projectId } = await db.prisma.agentDefinition.findFirstOrThrow();
  const other = await db.prisma.agentDefinition.create({
    data: {
      projectId,
      name: 'Immediate',
      instructions: 'Help',
      isEnabled: true,
      triggers: {
        create: {
          type: 'SLACK_MESSAGE',
          connectionId: fixture.connectionId,
          description: 'Immediate',
          isConfigured: true,
          isEnabled: true,
          activationState: 'ACTIVE',
          config: immediate,
        },
      },
    },
  });
  const activation = await rollbackActivation();
  await activation.completeSlackPending(signal);
  await activation.completeSlackPending(signal);
  expect(
    await db.prisma.agentDefinition.findUniqueOrThrow({ where: { id: fixture.definitionId } })
  ).toMatchObject({ isEnabled: false, managementRevision: 2 });
  expect(
    await db.prisma.agentTrigger.findUniqueOrThrow({ where: { id: fixture.triggerId } })
  ).toMatchObject({ activationState: 'PAUSED', activationGeneration: 2 });
  expect(
    await db.prisma.agentTrigger.findFirstOrThrow({ where: { agentDefinitionId: other.id } })
  ).toMatchObject({ activationState: 'ACTIVE', isEnabled: true });
  expect(await db.prisma.agentBatchEvent.count()).toBe(3);
  expect(await db.prisma.agentBatch.count({ where: { status: 'CANCELLED' } })).toBe(1);
  expect(await db.prisma.agentRun.findMany({ orderBy: { status: 'asc' } })).toMatchObject([
    { status: 'CANCELLED' },
    { status: 'RUNNING', eventId: first },
  ]);
});

it('retries the failed rollback page without rescanning 100 immediate triggers', async () => {
  const { projectId } = await db.prisma.agentDefinition.findFirstOrThrow();
  const ids = Array.from({ length: 100 }, (_, i) => `immediate-${i}`);
  await db.prisma.agentDefinition.createMany({
    data: ids.map((id) => ({ id, projectId, name: id, instructions: 'Help', isEnabled: true })),
  });
  await db.prisma.agentTrigger.createMany({
    data: ids.map((id) => ({
      id,
      agentDefinitionId: id,
      connectionId: fixture.connectionId,
      type: 'SLACK_MESSAGE' as const,
      description: 'Immediate',
      isConfigured: true,
      isEnabled: true,
      activationState: 'ACTIVE' as const,
      config: immediate,
    })),
  });
  const activation = await rollbackActivation();
  const { agentActivationAccessor } = await vi.importActual<
    typeof import('./agent-activation.accessor')
  >('./agent-activation.accessor');
  const pages = vi.spyOn(agentActivationAccessor, 'pauseUnsupportedGroups');
  const trigger = () =>
    db.prisma.agentTrigger.findUniqueOrThrow({ where: { id: fixture.triggerId } });
  // The grouped trigger sorts onto page two. Abort after its pause, before commit.
  await db.prisma.$executeRaw`CREATE TRIGGER fail_pause BEFORE UPDATE ON AgentDefinition
    BEGIN SELECT RAISE(ABORT, 'pause failed'); END`;
  try {
    await expect(activation.completeSlackPending(signal)).rejects.toThrow();
    expect(await trigger()).toMatchObject({ activationState: 'ACTIVE', activationGeneration: 1 });
  } finally {
    await db.prisma.$executeRaw`DROP TRIGGER fail_pause`;
  }

  pages.mockClear();
  await activation.completeSlackPending(signal);
  expect(await trigger()).toMatchObject({ activationState: 'PAUSED', activationGeneration: 2 });
  expect(pages).toHaveBeenCalledOnce();
});
