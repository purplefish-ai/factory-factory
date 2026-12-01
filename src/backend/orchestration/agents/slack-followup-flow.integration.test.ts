import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { SlackSocketHandlers } from '@/backend/services/agent-definition';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';

const workspace = 'local-workspace';
const session = 'original-session';
const connection = 'slack-connection';
const runId = 'original-run';
const slack = { workspaceId: 'T1', appId: 'A1', channelId: 'C1', threadRootTs: '1700000000.0001' };
const text = 'The retry limit changed yesterday.';
let db: IntegrationDatabase;

beforeAll(async () => {
  db = await createIntegrationDatabase();
}, 30_000);

afterAll(async () => {
  await destroyIntegrationDatabase(db);
});

async function seedThread() {
  const project = await db.prisma.project.create({
    data: { name: 'Factory', slug: 'project', repoPath: '/repo', worktreeBasePath: '/worktrees' },
  });
  await db.prisma.workspace.create({
    data: {
      id: workspace,
      projectId: project.id,
      name: 'Run',
      status: 'READY',
      creationSource: 'EVENT_AGENT',
      creationMetadata: {
        version: 1,
        runId,
        reservedSessionId: session,
        initialMessageId: 'initial',
      },
    },
  });
  await db.prisma.agentSession.create({
    data: { id: session, workspaceId: workspace, workflow: 'event', provider: 'CLAUDE' },
  });
  await db.prisma.agentConnection.create({
    data: {
      id: connection,
      provider: 'SLACK',
      externalId: slack.workspaceId,
      name: 'Slack',
      appId: slack.appId,
      credentialsEncrypted: 'bot',
      appCredentialsEncrypted: 'app',
    },
  });
  const definition = await db.prisma.agentDefinition.create({
    data: {
      projectId: project.id,
      name: 'Investigate',
      instructions: 'Find the cause',
      isEnabled: true,
      validatedIntent: {
        version: 1,
        definitionRevision: 1,
        validatedAt: new Date().toISOString(),
        execution: {
          version: 1,
          provider: 'CLAUDE',
          model: 'claude-sonnet',
          requestedModel: 'sonnet',
          reasoningEffort: null,
          providerIntent: 'EXPLICIT',
          modelIntent: 'EXPLICIT',
          effortIntent: 'INHERITED',
          effortNormalization: 'NONE',
        },
      },
      slackReactionSettings: { version: 1, forwardThreadReplies: true },
    },
  });
  const sharedTrigger = {
    agentDefinitionId: definition.id,
    connectionId: connection,
    isEnabled: true,
    isConfigured: true,
    activationState: 'ACTIVE',
    activationGeneration: 2,
    activationBoundary: {
      provider: 'SLACK',
      workspaceId: slack.workspaceId,
      appId: slack.appId,
      channels: [{ channelId: slack.channelId, eventTs: '1699999995.0001' }],
    },
  } as const;
  await db.prisma.agentTrigger.create({
    data: {
      ...sharedTrigger,
      type: 'SLACK_MESSAGE',
      description: 'Legacy channel automation',
      config: { version: 1, channelIds: [slack.channelId] },
    },
  });
  const trigger = await db.prisma.agentTrigger.create({
    data: {
      ...sharedTrigger,
      type: 'SLACK_REACTION',
      description: 'Investigate using mag',
      config: {
        version: 1,
        channelIds: [slack.channelId],
        emoji: 'mag',
        promptTemplate: 'Investigate the report',
        reactorIds: ['U1'],
      },
    },
  });
  const run = await db.prisma.agentRun.create({
    data: {
      id: runId,
      agentDefinitionId: definition.id,
      triggerId: trigger.id,
      idempotencyKey: 'reaction',
      definitionSnapshot: {},
      input: {},
      workspaceId: workspace,
      reservedWorkspaceId: workspace,
      reservedSessionId: session,
      slackThreadBinding: {
        create: {
          ...slack,
          connectionId: connection,
          threadKey: 'stable-thread',
          attempt: 1,
          messageTs: slack.threadRootTs,
          reactionTs: '1700000001.0001',
          emoji: 'mag',
          reactorId: 'U1',
          canReply: false,
          notifyOutcome: true,
          notifyQuestion: false,
          deliveries: {
            create: {
              lane: 'FOLLOWUP_NOTICE',
              kind: 'FOLLOWUP_NOTICE',
              deliveryKey: '2:1:0',
              status: 'SENT',
              slackChannelId: slack.channelId,
              slackMessageTs: '1700000002.0001',
            },
          },
        },
      },
    },
  });
  await db.prisma.workspaceLaunchOrigin.create({
    data: { runId: run.id, workspaceId: workspace, projectId: project.id },
  });
  await db.prisma.agentSessionLaunchOrigin.create({
    data: {
      runId: run.id,
      sessionId: session,
      workspaceId: workspace,
      execution: {
        version: 1,
        provider: 'CLAUDE',
        model: 'claude-sonnet',
        reasoningEffort: null,
        codexAccountId: null,
        startupModePreset: 'non_interactive',
        accessMode: 'bypassPermissions',
        planModeEnabled: false,
      },
    },
  });
}

it('acknowledges a persisted Slack reply and sends it once to the original conversation', async () => {
  await seedThread();
  const { agentSlackThreadBinding, createSlackFollowupInbox } = await vi.importActual<
    typeof import('@/backend/services/agent-definition')
  >('@/backend/services/agent-definition');
  const { sessionDataService } = await vi.importActual<typeof import('@/backend/services/session')>(
    '@/backend/services/session'
  );
  const { workspaceDataService } = await vi.importActual<
    typeof import('@/backend/services/workspace')
  >('@/backend/services/workspace');
  const { jobRunner } = await vi.importActual<
    typeof import('@/backend/services/job-runner.service')
  >('@/backend/services/job-runner.service');
  const { createSlackThreadBindingReader } = await vi.importActual<
    typeof import('./slack-thread.orchestrator')
  >('./slack-thread.orchestrator');
  const { createSlackFollowupRouting } = await vi.importActual<
    typeof import('./slack-followup-routing.orchestrator')
  >('./slack-followup-routing.orchestrator');
  const { createSlackFollowupDispatch } = await vi.importActual<
    typeof import('./slack-followup-dispatch.orchestrator')
  >('./slack-followup-dispatch.orchestrator');
  const { createSlackIntake } = await vi.importActual<typeof import('./slack-intake.orchestrator')>(
    './slack-intake.orchestrator'
  );
  const reader = createSlackThreadBindingReader({
    readRouteForSession: (id) => agentSlackThreadBinding.routeForSession(id),
    readRouteForRun: (id) => agentSlackThreadBinding.routeForRun(id),
    readWorkspaceOrigin: (input, tx) =>
      workspaceDataService.readEventOriginWithWorkspaceStatus(input, tx),
    findSessionWorkspaceId: (id, tx) => sessionDataService.findWorkspaceIdForSession(id, tx),
    findSessionOrigin: (id, tx) => sessionDataService.findEventSessionOriginIdentity(id, tx),
  });
  const slackFollowupInbox = createSlackFollowupInbox((route, tx) =>
    reader.matchesLiveOrigin(route, route.sessionId, tx)
  );
  const routing = createSlackFollowupRouting({
    inbox: slackFollowupInbox,
    postFollowupNotice: () => Promise.reject(new Error('The fixture already has a notice receipt')),
  });
  const handle = {};
  const send = vi.fn(
    async (
      _id: string,
      _prompt: string,
      guard: {
        check(): Promise<void>;
        assertCurrent(): void;
        onBeforePromptSend(): void;
      }
    ) => {
      await guard.check();
      guard.assertCurrent();
      guard.onBeforePromptSend();
    }
  );
  const dispatcher = createSlackFollowupDispatch({
    inbox: slackFollowupInbox,
    readyRuntime: (id) => (id === session ? handle : null),
    send,
  });
  const sockets: SlackSocketHandlers[] = [];
  const intake = createSlackIntake(
    () => ({
      slackConnectionService: {
        getAppCredentials: async (id) => ({
          connectionId: id,
          workspaceId: slack.workspaceId,
          appId: slack.appId,
          appToken: 'xapp-test',
        }),
      },
      configService: { getAgentRuntimeLimits: () => ({ slackIntakeEnabled: true }) },
      slackFollowupRouting: routing,
    }),
    (_token, handlers) => {
      sockets.push(handlers);
      return {
        start: async () =>
          handlers.onHello({ type: 'hello', connection_info: { app_id: slack.appId } }),
        disconnect: async () => undefined,
      };
    }
  );
  const signal = new AbortController().signal;
  intake.start();
  try {
    await jobRunner.waitForCurrentRun('agent-slack-intake');
    expect(sockets).toHaveLength(1);
    const socket = sockets[0];
    if (!socket) {
      throw new Error('Expected Slack to open a socket');
    }
    const deliver = (eventId: string, timestamp: string, ack: () => Promise<void>) =>
      socket.onEnvelope({
        type: 'events_api',
        body: {
          type: 'event_callback',
          team_id: slack.workspaceId,
          api_app_id: slack.appId,
          event_id: eventId,
          event: {
            type: 'message',
            channel: slack.channelId,
            user: 'U1',
            text,
            ts: timestamp,
            thread_ts: slack.threadRootTs,
          },
        },
        ack,
      });
    const persistedBeforeAck: unknown[] = [];
    const ack = vi.fn(async () => {
      persistedBeforeAck.push(await db.prisma.agentSlackFollowup.findMany());
    });
    await deliver('Ev-original', '1700000003.0001', ack);
    await deliver('Ev-duplicate', '1700000003.000100', ack);
    expect(ack).toHaveBeenCalledTimes(2);
    const pending = { sessionId: session, status: 'PENDING', text };
    expect(persistedBeforeAck).toMatchObject([[pending], [pending]]);
    expect(await db.prisma.agentSlackFollowup.count()).toBe(1);

    await dispatcher.run(signal);
    await vi.waitFor(async () => {
      expect(await db.prisma.agentSlackFollowup.findMany()).toMatchObject([
        { sessionId: session, status: 'DELIVERED', text: null },
      ]);
    });
    const delayedAck = vi.fn(async () => undefined);
    await deliver('Ev-delayed', '1700000003.0001', delayedAck);
    await dispatcher.run(signal);
    expect(delayedAck).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledExactlyOnceWith(
      session,
      expect.stringContaining(text),
      expect.anything()
    );
    expect(await db.prisma.agentEvent.count()).toBe(0);
    expect(await db.prisma.agentRun.count()).toBe(1);
    expect(await db.prisma.workspace.count()).toBe(1);
    expect(await db.prisma.agentSession.count()).toBe(1);
  } finally {
    await intake.stop();
    jobRunner.reset();
  }
}, 20_000);
