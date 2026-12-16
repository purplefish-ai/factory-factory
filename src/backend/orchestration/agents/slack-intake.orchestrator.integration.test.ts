import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { SlackSocketHandlers } from '@/backend/services/agent-definition';
import { validatedIntent } from '@/backend/testing/agent-validated-intent.test-support';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';

let db: IntegrationDatabase;
let orchestrator: typeof import('./slack-intake.orchestrator');
let jobRunner: typeof import('@/backend/services/job-runner.service').jobRunner;
let connectionId: string;
let enabled: boolean;
let sockets: Array<{ token: string; handlers: SlackSocketHandlers; disconnects: number }>;

function intake(registered = false) {
  return orchestrator.createSlackIntake(
    () => ({
      slackFollowupRouting: { persistThreadReply: () => Promise.resolve(registered) },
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
  const runtime = intake(true);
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
    expect(await db.prisma.agentEvent.count()).toBe(1);
  } finally {
    await runtime.stop();
  }
});
