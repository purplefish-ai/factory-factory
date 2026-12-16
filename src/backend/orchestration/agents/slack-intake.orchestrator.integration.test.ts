import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type {
  AgentEvaluationPorts,
  SlackSocketHandlers,
} from '@/backend/services/agent-definition';
import { validatedIntent } from '@/backend/testing/agent-validated-intent.test-support';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';

let db: IntegrationDatabase;
let orchestrator: typeof import('./slack-intake.orchestrator');
let jobRunner: typeof import('@/backend/services/job-runner.service').jobRunner;
let agents: typeof import('@/backend/services/agent-definition');
let connectionId: string;
let enabled: boolean;
let sockets: Array<{ token: string; handlers: SlackSocketHandlers; disconnects: number }>;

function intake(persistThreadReply = async () => false) {
  return orchestrator.createSlackIntake(
    () => ({
      slackFollowupRouting: { persistThreadReply },
      slackConnectionService: {
        getAppCredentials: (id) =>
          Promise.resolve({
            connectionId: id,
            workspaceId: 'T1',
            appId: `A-${id}`,
            appToken: `xapp-${id}`,
          }),
      },
      configService: { getAgentRuntimeLimits: () => ({ slackIntakeEnabled: enabled }) },
    }),
    (token, handlers) => {
      const socket = { token, handlers, disconnects: 0 };
      sockets.push(socket);
      return {
        start: () => {
          handlers.onHello({
            type: 'hello',
            connection_info: { app_id: `A-${token.slice('xapp-'.length)}` },
          });
          return Promise.resolve();
        },
        disconnect: () => {
          socket.disconnects++;
          return Promise.resolve();
        },
      };
    }
  );
}

beforeAll(async () => {
  db = await createIntegrationDatabase();
  agents = await vi.importActual('@/backend/services/agent-definition');
  orchestrator = await vi.importActual<typeof import('./slack-intake.orchestrator')>(
    './slack-intake.orchestrator'
  );
  ({ jobRunner } = await vi.importActual<typeof import('@/backend/services/job-runner.service')>(
    '@/backend/services/job-runner.service'
  ));
}, 30_000);
afterAll(async () => {
  await destroyIntegrationDatabase(db);
});
beforeEach(async () => {
  await db.prisma.agentDefinition.deleteMany();
  await db.prisma.agentEvent.deleteMany();
  await db.prisma.agentConnection.deleteMany();
  await db.prisma.project.deleteMany();
  const project = await db.prisma.project.create({
    data: { name: 'P', slug: crypto.randomUUID(), repoPath: '/r', worktreeBasePath: '/w' },
  });
  const definition = await db.prisma.agentDefinition.create({
    data: { projectId: project.id, name: 'A', instructions: 'Help', isEnabled: true },
  });
  const connection = await db.prisma.agentConnection.create({
    data: { provider: 'SLACK', externalId: 'T1', name: 'Company', credentialsEncrypted: 'x' },
  });
  connectionId = connection.id;
  await db.prisma.agentTrigger.create({
    data: {
      agentDefinitionId: definition.id,
      connectionId,
      type: 'SLACK_MESSAGE',
      description: 'Support',
      config: { version: 1, channelIds: ['C1'] },
      isEnabled: true,
      isConfigured: true,
      activationState: 'ACTIVE',
    },
  });
  sockets = [];
});
afterEach(async () => {
  await jobRunner.stopAll();
  jobRunner.reset();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('listens from start and records the stop before returning from shutdown', async () => {
  enabled = true;
  const second = await db.prisma.agentConnection.create({
    data: { provider: 'SLACK', externalId: 'T2', name: 'Other', credentialsEncrypted: 'x' },
  });
  const definition = await db.prisma.agentDefinition.findFirstOrThrow();
  await db.prisma.agentTrigger.create({
    data: {
      agentDefinitionId: definition.id,
      connectionId: second.id,
      type: 'SLACK_MESSAGE',
      description: 'Sales',
      config: { version: 1, channelIds: ['C2'] },
      isEnabled: true,
      isConfigured: true,
      activationState: 'ACTIVE',
    },
  });
  const runtime = intake();
  runtime.start();
  await jobRunner.waitForCurrentRun('agent-slack-intake');
  expect(sockets.map((socket) => socket.token).sort()).toEqual(
    [`xapp-${connectionId}`, `xapp-${second.id}`].sort()
  );
  for (const id of [connectionId, second.id]) {
    expect(
      await db.prisma.agentSourceState.findUniqueOrThrow({ where: { connectionId: id } })
    ).toMatchObject({
      isReady: true,
      health: { state: 'READY' },
    });
  }
  await runtime.stop();
  expect(sockets.map((socket) => socket.disconnects)).toEqual([1, 1]);
  for (const id of [connectionId, second.id]) {
    expect(
      await db.prisma.agentSourceState.findUniqueOrThrow({ where: { connectionId: id } })
    ).toMatchObject({
      isReady: false,
      health: { state: 'DISCONNECTED', reasonCode: 'SLACK_LISTENER_STOPPED' },
    });
  }
});

it('opens no Slack connection while the intake gate is off', async () => {
  enabled = false;
  const runtime = intake();
  runtime.start();
  await jobRunner.waitForCurrentRun('agent-slack-intake');
  expect(jobRunner.isRunning('agent-slack-intake')).toBe(true);
  expect(sockets).toEqual([]);
  await runtime.stop();
});

it('acknowledges durable membership and leaves registered replies with follow-up routing', async () => {
  enabled = true;
  const appId = `A-${connectionId}`;
  await db.prisma.agentDefinition.updateMany({ data: { validatedIntent: validatedIntent() } });
  await db.prisma.agentConnection.update({ where: { id: connectionId }, data: { appId } });
  await db.prisma.agentTrigger.updateMany({
    data: {
      activationGeneration: 1,
      activationBoundary: {
        provider: 'SLACK',
        workspaceId: 'T1',
        appId,
        channels: [{ channelId: 'C1', eventTs: '1.0' }],
      },
      config: {
        version: 1,
        channelIds: ['C1'],
        collection: { groupBy: 'THREAD', quietSeconds: 15, maxSeconds: 120 },
      },
    },
  });
  const persistThreadReply = vi.fn(async () => true);
  const runtime = intake(persistThreadReply);
  runtime.start();
  await jobRunner.waitForCurrentRun('agent-slack-intake');
  const root = Math.floor(Date.now() / 1000);
  const acknowledgements: number[] = [];
  try {
    for (const reply of [false, true, false]) {
      await sockets[0]?.handlers.onEnvelope({
        type: 'events_api',
        body: {
          team_id: 'T1',
          api_app_id: appId,
          type: 'event_callback',
          event_id: reply ? 'reply' : 'seed',
          event: {
            type: 'message',
            channel: 'C1',
            user: 'U1',
            text: 'Help',
            ts: reply ? `${root}.2` : `${root}.1`,
            ...(reply ? { thread_ts: `${root}.1` } : {}),
          },
        },
        ack: async () => {
          acknowledgements.push(await db.prisma.agentBatchEvent.count());
        },
      });
    }
    expect(acknowledgements).toEqual([1, 1, 1]);
    expect(persistThreadReply).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        connectionId,
        payload: expect.objectContaining({
          channelId: 'C1',
          eventTs: `${root}.2`,
          threadTs: `${root}.1`,
        }),
      })
    );
    expect(await db.prisma.agentEvent.count()).toBe(1);
  } finally {
    await runtime.stop();
  }
});

const epoch = Math.floor(Date.now() / 1000);
const at = (seconds: number) => new Date((epoch + seconds) * 1000);
const signal = new AbortController().signal;

async function enableGroup() {
  const { configService } = await vi.importActual<
    typeof import('@/backend/services/config.service')
  >('@/backend/services/config.service');
  vi.spyOn(configService, 'getAgentRuntimeLimits').mockReturnValue({
    ...configService.getAgentRuntimeLimits(),
    slackIntakeEnabled: true,
  });
  const appId = `A-${connectionId}`;
  await db.prisma.agentConnection.update({
    where: { id: connectionId },
    data: { appId, appCredentialsEncrypted: 'app' },
  });
  const immediate = await db.prisma.agentDefinition.findFirstOrThrow();
  await db.prisma.agentDefinition.updateMany({ data: { validatedIntent: validatedIntent() } });
  await db.prisma.agentTrigger.updateMany({
    data: {
      activationGeneration: 1,
      activationBoundary: {
        provider: 'SLACK',
        workspaceId: 'T1',
        appId,
        channels: [{ channelId: 'C1', eventTs: '1.0' }],
      },
      config: { version: 1, channelIds: ['C1'], messageContains: 'clarification' },
    },
  });
  const { projectId } = immediate;
  const management = new agents.AgentManagementService();
  const { id: agentId } = await management.createSaved(
    projectId,
    {
      name: 'Triage',
      instructions: 'Investigate',
      triggers: [
        {
          type: 'SLACK_MESSAGE',
          connectionId,
          description: 'Bugs',
          filterInstructions: 'Only unresolved bugs',
          config: {
            version: 1,
            channelIds: ['C1'],
            messageContains: 'bug',
            collection: { groupBy: 'THREAD', quietSeconds: 15, maxSeconds: 120 },
          },
        },
      ],
    },
    {
      project: { id: projectId, githubOwner: null, githubRepo: null },
      connections: [{ id: connectionId, provider: 'SLACK', externalId: 'T1' }],
      sourceNames: {},
    }
  );
  const owner = { projectId, agentId };
  const saved = await management.get(owner);
  const activation = new agents.AgentActivationService({
    prepareBaseline: () => Promise.reject(new Error('No GitHub source')),
  });
  await activation.begin(
    {
      ...owner,
      definitionRevision: saved.definitionRevision,
      expectedManagementRevision: saved.managementRevision,
      projectSource: { githubOwner: null, githubRepo: null },
      execution: validatedIntent().execution,
      triggerIds: saved.configuredTriggers.map(({ id }) => id),
      slackSources: [{ connectionId, workspaceId: 'T1', appId }],
    },
    signal
  );
  const [trigger] = (await management.get(owner)).configuredTriggers;
  return {
    activation,
    verification: trigger!.pendingVerification!.message,
    immediateId: immediate.id,
    agentId,
  };
}

async function post(second: number, text: string, receipt = second) {
  vi.setSystemTime(at(receipt));
  const ack = vi.fn(async () => undefined);
  await sockets.at(-1)!.handlers.onEnvelope({
    type: 'events_api',
    body: {
      team_id: 'T1',
      api_app_id: `A-${connectionId}`,
      type: 'event_callback',
      event_id: `Ev${second}`,
      event: {
        type: 'message',
        channel: 'C1',
        user: 'U1',
        text,
        ts: `${epoch + second}.1`,
        ...(second > 0 ? { thread_ts: `${epoch}.1` } : {}),
      },
    },
    ack,
  });
  expect(ack).toHaveBeenCalledOnce();
}

it.each(['match', 'fixed', 'restart'])(
  'decides one exchange at second 27 through Slack intake and competing workers (%s)',
  async (scenario) => {
    enabled = true;
    vi.useFakeTimers({ toFake: ['Date'], now: at(-5) });
    const { activation, verification, immediateId, agentId } = await enableGroup();
    let listener = intake();
    listener.start();
    await jobRunner.waitForCurrentRun('agent-slack-intake');
    try {
      await post(-1, verification);
      expect(await activation.completeSlackPending(signal)).toBe(1);
      await post(0, 'Bug in login');
      await post(4, 'Clarification: after timeout');
      const last = scenario === 'fixed' ? 'Fixed now' : 'Only on mobile';
      await post(12, last);
      if (scenario === 'restart') {
        await listener.stop();
        listener = intake();
        listener.start();
        await jobRunner.waitForCurrentRun('agent-slack-intake');
      }
      await post(12, last, 19);
      const batch = await db.prisma.agentBatch.findFirstOrThrow();
      expect(batch).toMatchObject({
        memberCount: 3,
        readyAt: at(27),
        lastReceivedAt: at(12),
        status: 'COLLECTING',
      });
      const attempts: unknown[] = [];
      const ports: AgentEvaluationPorts = {
        resolveExecution: async () => ({ version: 1, provider: 'CLAUDE', model: 'sonnet' }),
        resolveSlackContext: async () => ({ status: 'RESOLVED', context: [] }),
        classifyEvent: async ({ event }) => {
          attempts.push(event);
          if (scenario === 'restart' && attempts.length === 1) {
            return { status: 'FAILED', failure: 'TIMEOUT' };
          }
          const fixed = 'kind' in event && event.messages.at(-1)?.text === 'Fixed now';
          return {
            status: 'DECIDED',
            decision: fixed ? 'skip' : 'match',
            classifier: {
              provider: 'CLAUDE',
              model: 'haiku',
              promptVersion: 'agent-batch-classification-v1',
              inputHash: 'a'.repeat(64),
            },
          };
        },
      };
      const evaluate = () => new agents.AgentBatchEvaluationService(ports).evaluateDue(signal);
      vi.setSystemTime(at(26.999));
      await evaluate();
      expect(attempts).toEqual([]);
      await new agents.AgentEventEvaluationService(ports).evaluatePendingEvents(signal);
      expect(
        await db.prisma.agentEvaluation.count({
          where: { agentDefinitionId: immediateId, reasonCode: 'TEXT_MISMATCH' },
        })
      ).toBe(2);
      const immediateClaim = await agents.claimNextRun();
      expect(immediateClaim.status).toBe('CLAIMED');
      expect(await db.prisma.agentRun.findMany()).toMatchObject([
        { agentDefinitionId: immediateId, status: 'RUNNING' },
      ]);

      await post(27, scenario === 'match' ? 'Another bug' : 'More information');
      expect(await db.prisma.agentBatch.count()).toBe(scenario === 'match' ? 2 : 1);
      if (scenario === 'restart') {
        vi.setSystemTime(at(29));
      }
      await Promise.all([evaluate(), evaluate()]);
      const original = () =>
        db.prisma.agentBatch.findUniqueOrThrow({
          where: { id: batch.id },
          include: { evaluation: true },
        });
      if (scenario === 'restart') {
        const failed = (await original()).evaluation!;
        expect(failed).toMatchObject({ status: 'ERROR', attemptCount: 1 });
        vi.setSystemTime(failed.nextAttemptAt!);
        await Promise.all([evaluate(), evaluate()]);
        expect((await original()).evaluation?.id).toBe(failed.id);
      }
      const exchange = {
        kind: 'SLACK_BATCH',
        messages: [
          { role: 'TRIGGER', text: 'Bug in login' },
          { role: 'CONTINUATION', text: 'Clarification: after timeout' },
          { role: 'CONTINUATION', text: last },
        ],
      };
      expect(attempts).toEqual(scenario === 'restart' ? [exchange, exchange] : [exchange]);
      const settled = await original();
      expect(settled).toMatchObject({
        closedAt: at(27),
        closeReason: 'QUIET',
        memberCount: 3,
        status: 'SETTLED',
        evaluation: {
          status: scenario === 'fixed' ? 'SKIPPED' : 'MATCHED',
          eventId: batch.openingEventId,
        },
      });
      const claims = await Promise.all([agents.claimNextRun(), agents.claimNextRun()]);
      const claimed = claims.filter(({ status }) => status === 'CLAIMED');
      expect(claimed).toEqual(
        scenario === 'fixed' ? [] : [expect.objectContaining({ runId: settled.evaluation?.runId })]
      );
      expect(
        await db.prisma.agentRun.count({
          where: { agentDefinitionId: agentId, eventId: batch.openingEventId },
        })
      ).toBe(scenario === 'fixed' ? 0 : 1);
    } finally {
      await listener.stop();
    }
  }
);
