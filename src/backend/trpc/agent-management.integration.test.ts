import { createExpressMiddleware } from '@trpc/server/adapters/express';
import express from 'express';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { sendTestRequest } from '@/backend/testing/http-test-utils';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';
const gate = vi.hoisted(() => ({ proven: ['CLAUDE', 'CODEX'] }));
vi.mock('@/backend/services/agent-definition/service/semantic-filter-gate', () => ({
  isClassifierProven: (provider: string) => gate.proven.includes(provider),
  isBatchClassifierProven: (provider: string) => gate.proven.includes(provider),
  semanticFilterSupported: (provider: string | undefined) =>
    provider ? gate.proven.includes(provider) : gate.proven.length === 2,
}));
let createAgentManagement: typeof import('@/backend/orchestration/agents/agent-management.orchestrator').createAgentManagement;
let createAgentAuthoring: typeof import('@/backend/orchestration/agents/agent-authoring.orchestrator').createAgentAuthoring;
let createContext: typeof import('./trpc').createContext;
let agentRouter: typeof import('./agent.trpc').agentRouter;
let slackRouter: typeof import('./slack.trpc').slackRouter;

let db: IntegrationDatabase;
let runtime: typeof import('@/backend/services/agent-definition');
let workspace: typeof import('@/backend/services/workspace');
let projectId: string;
let connectionId: string;
let repository: ReturnType<
  typeof vi.fn<(name: string) => Promise<{ id: string; name: string; labels: string[] }>>
>;
let native: ReturnType<
  typeof vi.fn<() => Promise<import('@/shared/session-launch').SessionLaunchOptions>>
>;
let services: ReturnType<typeof makeServices>;
let caller: ReturnType<typeof agentRouter.createCaller>;
function makeServices() {
  return {
    agentManagementService: new runtime.AgentManagementService(),
    agentProposalService: new runtime.AgentProposalService(),
    projectManagementService: workspace.projectManagementService,
    workspaceDataService: workspace.workspaceDataService,
    slackConnectionService: new runtime.SlackConnectionService(
      { encrypt: (value) => value, decrypt: (value) => value },
      () => Promise.reject(new Error('Unexpected Slack call'))
    ),
    githubCLIService: { getAgentRepository: async (name: string) => repository(name) },
    sessionProviderResolverService: {
      resolveDefaultsForWorkspaceCreation: async (
        provider?: 'CLAUDE' | 'CODEX',
        model?: string
      ) => ({
        provider: provider ?? 'CLAUDE',
        model: model ?? 'sonnet',
      }),
    },
    userSettingsQueryService: {
      get: async () => ({
        defaultClaudeReasoningEffort: 'high',
        defaultCodexReasoningEffort: null,
      }),
    },
    sessionConfigService: { getLaunchOptions: async () => native() },
    configService: {
      getCorsConfig: () => ({
        allowedOrigins: ['http://localhost:3000'],
        trustedLocalCidrs: [],
        trustProxyHeaders: false,
        disableCorsChecks: false,
      }),
    },
  };
}
beforeAll(async () => {
  db = await createIntegrationDatabase();
  ({ agentRouter } = await vi.importActual<typeof import('./agent.trpc')>('./agent.trpc'));
  ({ slackRouter } = await vi.importActual<typeof import('./slack.trpc')>('./slack.trpc'));
  ({ createContext } = await vi.importActual<typeof import('./trpc')>('./trpc'));
  ({ createAgentManagement } = await vi.importActual<
    typeof import('@/backend/orchestration/agents/agent-management.orchestrator')
  >('@/backend/orchestration/agents/agent-management.orchestrator'));
  ({ createAgentAuthoring } = await vi.importActual<
    typeof import('@/backend/orchestration/agents/agent-authoring.orchestrator')
  >('@/backend/orchestration/agents/agent-authoring.orchestrator'));
  runtime = await vi.importActual<typeof import('@/backend/services/agent-definition')>(
    '@/backend/services/agent-definition'
  );
  workspace = await vi.importActual<typeof import('@/backend/services/workspace')>(
    '@/backend/services/workspace'
  );
}, 30_000);
afterAll(async () => {
  await destroyIntegrationDatabase(db);
});
beforeEach(async () => {
  await db.prisma.agentDefinition.deleteMany();
  await db.prisma.workspace.deleteMany();
  await db.prisma.project.deleteMany();
  await db.prisma.agentConnection.deleteMany();
  const project = await db.prisma.project.create({
    data: {
      name: 'Factory',
      slug: crypto.randomUUID(),
      repoPath: '/repo',
      worktreeBasePath: '/worktrees',
      githubOwner: 'org',
      githubRepo: 'repo',
    },
  });
  projectId = project.id;
  const connection = await db.prisma.agentConnection.create({
    data: { provider: 'GITHUB', externalId: 'gh:repo-1', name: 'org/repo' },
  });
  connectionId = connection.id;
  repository = vi.fn(async () => ({ id: 'repo-1', name: 'org/repo', labels: ['agent'] }));
  native = vi.fn(async () => ({
    provider: 'CLAUDE',
    model: 'claude-sonnet-4-6',
    reasoning: { options: [{ value: 'high', label: 'High' }], defaultValue: 'high' },
    planMode: { supported: true, selected: false },
  }));
  services = makeServices();
  caller = agentRouter.createCaller({
    appContext: {
      services: {
        ...services,
        agentManagement: createAgentManagement(() => services),
        agentAuthoring: createAgentAuthoring(() => services),
      },
    },
  } as never);
});
function specification() {
  return {
    name: 'Investigator',
    instructions: 'Investigate',
    executionConfig: { version: 1 as const },
    triggers: [
      {
        type: 'GITHUB_ISSUE' as const,
        connectionId,
        description: 'Label',
        filterInstructions: null,
        isEnabled: false as const,
        config: {
          version: 1 as const,
          repositoryIds: ['repo-1'],
          actions: ['labeled' as const],
          labels: ['agent'],
        },
      },
    ],
  };
}
async function save() {
  const row = await db.prisma.workspace.create({ data: { projectId, name: 'Author' } });
  const draft = await services.agentProposalService.propose({
    workspaceId: row.id,
    specification: specification(),
  });
  const accepted = await services.agentProposalService.create({
    workspaceId: row.id,
    proposalId: draft.id,
    revision: 1,
    specification: draft.specification,
  });
  return { projectId, agentId: accepted.agentDefinitionId! };
}

async function connectSlack(requestSlack: typeof fetch) {
  const slack = await db.prisma.agentConnection.create({
    data: {
      provider: 'SLACK',
      externalId: 'team-1',
      name: 'Team',
      credentialsEncrypted: 'fake-test-token',
    },
  });
  services.slackConnectionService = new runtime.SlackConnectionService(
    { encrypt: (value) => value, decrypt: (value) => value },
    requestSlack
  );
  return slack.id;
}

const reactionChannel = { id: 'C1', name: 'agents', is_member: true, is_archived: false };

function reactionInput(connectionId: string) {
  return {
    projectId,
    connectionId,
    channelId: 'C1',
    emoji: ':eyes:',
    prompt: '  Investigate it.  ',
  };
}

it('creates a configured, paused Slack reaction in the project without an authoring workspace', async () => {
  const slack = await connectSlack((input) => {
    const url = new URL(String(input));
    if (url.pathname !== '/api/conversations.info' || url.searchParams.get('channel') !== 'C1') {
      return Promise.resolve(Response.json({ ok: false, error: 'channel_not_found' }));
    }
    return Promise.resolve(Response.json({ ok: true, channel: reactionChannel }));
  });

  const { id } = await caller.createSlackReaction(reactionInput(slack));

  expect(await caller.get({ projectId, agentId: id })).toMatchObject({
    specification: {
      name: ':eyes: in #agents',
      executionConfig: { version: 1 },
      slackReactionSettings: {
        defaultReplyPolicy: 'READ_ONLY',
        forwardThreadReplies: false,
        notifyOutcome: true,
        notifyQuestion: false,
      },
      triggers: [
        {
          type: 'SLACK_REACTION',
          connectionId: slack,
          isEnabled: false,
          filterInstructions: null,
          config: {
            channelIds: ['C1'],
            emoji: 'eyes',
            promptTemplate: 'Investigate it.',
            includeThread: true,
            replyPolicy: 'INHERIT',
          },
        },
      ],
    },
    configuredTriggers: [{ isConfigured: true, activationState: 'PAUSED', isEnabled: false }],
  });
  expect(
    await db.prisma.agentDefinition.findMany({ select: { id: true, isEnabled: true } })
  ).toEqual([{ id, isEnabled: false }]);
  expect(await db.prisma.workspace.count()).toBe(0);
  expect(await db.prisma.agentProposal.count()).toBe(0);
  expect(repository).not.toHaveBeenCalled();
  expect(native).not.toHaveBeenCalled();
});

it.each([
  'no membership',
  'archived channel',
  'already archived project',
  'project archived during lookup',
  'disconnected source',
] as const)('refuses direct Slack reaction creation with %s', async (failure) => {
  if (failure === 'already archived project') {
    await db.prisma.project.update({ where: { id: projectId }, data: { isArchived: true } });
  }
  const slack = await connectSlack(async () => {
    if (failure === 'project archived during lookup') {
      await db.prisma.project.update({ where: { id: projectId }, data: { isArchived: true } });
    } else if (failure === 'disconnected source') {
      await services.slackConnectionService.disconnect(slack);
    }
    return Response.json({
      ok: true,
      channel: {
        ...reactionChannel,
        is_member: failure !== 'no membership',
        is_archived: failure === 'archived channel',
      },
    });
  });

  await expect(caller.createSlackReaction(reactionInput(slack))).rejects.toMatchObject({
    code: 'PRECONDITION_FAILED',
  });
  expect(await db.prisma.agentDefinition.count()).toBe(0);
});

it.each([{ emoji: '👀' }, { emoji: ':eyes' }, { prompt: ' ' }, { prompt: 'a'.repeat(50_001) }])(
  'validates emoji and prompt at the direct creation boundary (case %#)',
  async (invalidInput) => {
    await expect(
      caller.createSlackReaction({ ...reactionInput('invalid'), ...invalidInput })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(await db.prisma.agentDefinition.count()).toBe(0);
  }
);

it('rejects remote direct Slack reaction creation before writing an automation', async () => {
  const remoteCaller = agentRouter.createCaller({
    appContext: {
      services: { ...services, agentManagement: createAgentManagement(() => services) },
    },
    requestTrust: { isLocal: false, remoteAddress: '203.0.113.1' },
  } as never);
  await expect(remoteCaller.createSlackReaction(reactionInput(connectionId))).rejects.toMatchObject(
    {
      code: 'FORBIDDEN',
    }
  );
  expect(await db.prisma.agentDefinition.count()).toBe(0);
});

it('pages the Slack channels the bot can read without GitHub discovery', async () => {
  const slack = await connectSlack((input) => {
    const url = new URL(String(input));
    if (url.pathname !== '/api/conversations.list') {
      return Promise.resolve(Response.json({ ok: false, error: 'unknown_method' }));
    }
    if (url.searchParams.get('cursor') === 'next') {
      return Promise.resolve(
        Response.json({ ok: true, channels: [{ ...reactionChannel, id: 'C2', name: 'alerts' }] })
      );
    }
    return Promise.resolve(
      Response.json({
        ok: true,
        channels: [reactionChannel, { ...reactionChannel, id: 'C3', is_member: false }],
        response_metadata: { next_cursor: 'next' },
      })
    );
  });
  const slackCaller = slackRouter.createCaller({ appContext: { services } } as never);

  await expect(
    slackCaller.channels({ connectionId: slack, direction: 'forward' })
  ).resolves.toEqual({
    channels: [{ id: 'C1', name: 'agents' }],
    nextCursor: 'next',
  });
  await expect(
    slackCaller.channels({ connectionId: slack, cursor: 'next', direction: 'forward' })
  ).resolves.toEqual({ channels: [{ id: 'C2', name: 'alerts' }], nextCursor: null });
  expect(repository).not.toHaveBeenCalled();
});

it('offers project-owned discovery and truthful explicit preview without native calls on ordinary reads', async () => {
  const owner = await save();
  const sources = await caller.projectSources({ projectId });
  expect(sources.github).toMatchObject({ connectionId, repository: { id: 'repo-1' } });
  expect(sources).not.toHaveProperty('executionAvailable');
  await caller.get(owner);
  await caller.list({ projectId });
  await caller.runs(owner);
  await caller.evaluations(owner);
  await caller.navigationSummary({ projectId });
  expect(native).not.toHaveBeenCalled();
  expect(await caller.validateDraft({ projectId, specification: specification() })).toMatchObject({
    triggers: [{ capability: { status: 'SUPPORTED' } }],
    execution: {
      status: 'VALIDATED',
      intent: { reasoningEffort: 'high', requestedModel: 'sonnet', model: 'claude-sonnet-4-6' },
    },
  });
  expect(native).toHaveBeenCalledTimes(1);
});
it('rejects project source changes during external validation before any saved write', async () => {
  const owner = await save();
  const original = await caller.get(owner);
  repository.mockImplementationOnce(async () => {
    await db.prisma.project.update({ where: { id: projectId }, data: { githubRepo: 'different' } });
    return { id: 'repo-1', name: 'org/repo', labels: ['agent'] };
  });
  await expect(
    caller.updateSaved({
      ...owner,
      expectedManagementRevision: 1,
      specification: { ...original.specification!, name: 'Must not commit' },
    })
  ).rejects.toMatchObject({ code: 'CONFLICT' });
  expect((await caller.get(owner)).name).toBe('Investigator');
  expect((await caller.get(owner)).managementRevision).toBe(1);
});
it('gates natural-language filters on the provider resolved at validation, including inherited ones', async () => {
  gate.proven = ['CLAUDE'];
  try {
    const owner = await save();
    const original = await caller.get(owner);
    const filtered = {
      ...original.specification!,
      triggers: original.specification!.triggers.map((trigger) => ({
        ...trigger,
        filterInstructions: 'Only billing bugs',
      })),
    };
    const capability = async (specification: typeof filtered) =>
      (await caller.validateDraft({ projectId, specification })).triggers[0]?.capability.reasonCode;
    // The inherited provider resolves to Claude, which is proven.
    expect(await capability(filtered)).toBe('SUPPORTED');
    native.mockResolvedValue({
      provider: 'CODEX',
      model: 'gpt-6-luna',
      reasoning: { options: [{ value: 'high', label: 'High' }], defaultValue: 'high' },
      planMode: { supported: true, selected: false },
    });
    expect(
      await capability({
        ...filtered,
        executionConfig: { version: 1, provider: 'CODEX', model: 'gpt-6-luna' },
      })
    ).toBe('UNSUPPORTED_SEMANTIC_FILTER');
  } finally {
    gate.proven = ['CLAUDE', 'CODEX'];
  }
});
it('keeps unsupported settings saveable while rejecting foreign and archived ownership', async () => {
  const owner = await save();
  const original = await caller.get(owner);
  const filtered = {
    ...original.specification!,
    triggers: original.specification!.triggers.map((trigger) => ({
      ...trigger,
      filterInstructions: 'Semantic intent',
    })),
  };
  // Both providers passed the live classifier gate, so an inherited provider supports filters.
  expect(
    (await caller.validateDraft({ projectId, specification: filtered })).triggers[0]?.capability
      .reasonCode
  ).toBe('SUPPORTED');
  const unsupported = {
    ...filtered,
    triggers: filtered.triggers.map((trigger) =>
      trigger.type === 'GITHUB_ISSUE'
        ? {
            ...trigger,
            config: { ...trigger.config, actions: ['labeled' as const, 'opened' as const] },
          }
        : trigger
    ),
  };
  expect(
    await caller.updateSaved({
      ...owner,
      expectedManagementRevision: 1,
      specification: unsupported,
    })
  ).toMatchObject({ managementRevision: 2 });
  expect(
    (await caller.validateDraft({ projectId, specification: unsupported })).triggers[0]?.capability
      .reasonCode
  ).toBe('UNSUPPORTED_GITHUB_ACTION');
  const foreign = { ...owner, projectId: 'foreign' };
  await expect(caller.get(foreign)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(caller.runs(foreign)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(caller.evaluations(foreign)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(
    caller.updateSaved({ ...foreign, expectedManagementRevision: 2, specification: unsupported })
  ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await db.prisma.project.update({ where: { id: projectId }, data: { isArchived: true } });
  expect(await caller.get(owner)).toMatchObject({ managementRevision: 2 });
  await expect(
    caller.updateSaved({ ...owner, expectedManagementRevision: 2, specification: unsupported })
  ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  expect(await caller.get(owner)).toMatchObject({ managementRevision: 2 });
  await expect(caller.projectSources({ projectId })).rejects.toMatchObject({
    code: 'PRECONDITION_FAILED',
  });
  await expect(
    caller.validateDraft({ projectId, specification: specification() })
  ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
});
it.each([{ origin: 'https://evil.invalid' }, { 'x-forwarded-for': '203.0.113.1' }])(
  'reaches the real HTTP guard before management effects: %j',
  async (headers) => {
    const app = express();
    app.use(
      '/api/trpc',
      createExpressMiddleware({
        router: agentRouter,
        createContext: createContext({
          services: {
            ...services,
            agentManagement: createAgentManagement(() => services),
            agentAuthoring: createAgentAuthoring(() => services),
          },
        } as never),
      })
    );
    const response = await sendTestRequest(app, {
      path: '/api/trpc/projectSources',
      query: { input: JSON.stringify({ json: { projectId } }) },
      headers,
    });
    expect(response.status).toBe(403);
    expect(repository).not.toHaveBeenCalled();
    expect(native).not.toHaveBeenCalled();
  }
);

it.each(['list', 'get', 'runs', 'evaluations', 'navigationSummary'] as const)(
  'refuses a forwarded remote %s read at the real HTTP guard',
  async (procedure) => {
    const owner = await save();
    const app = express();
    app.use(
      '/api/trpc',
      createExpressMiddleware({
        router: agentRouter,
        createContext: createContext({
          services: { ...services, agentManagement: createAgentManagement(() => services) },
        } as never),
      })
    );
    const input = procedure === 'list' || procedure === 'navigationSummary' ? { projectId } : owner;
    const read = (headers: Record<string, string>) =>
      sendTestRequest(app, {
        path: `/api/trpc/${procedure}`,
        query: { input: JSON.stringify({ json: input }) },
        headers,
      });
    expect((await read({})).status).toBe(200);
    expect((await read({ 'x-forwarded-for': '203.0.113.1' })).status).toBe(403);
  }
);

it('does not certify a source disabled while native validation is pending', async () => {
  native.mockImplementationOnce(async () => {
    await db.prisma.agentConnection.update({
      where: { id: connectionId },
      data: { isEnabled: false },
    });
    return {
      provider: 'CLAUDE',
      model: 'claude-sonnet-4-6',
      reasoning: { options: [] },
      planMode: { supported: false, selected: false },
    };
  });
  const preview = await caller.validateDraft({ projectId, specification: specification() });
  expect(preview.triggers[0]?.capability).toMatchObject({
    status: 'UNAVAILABLE',
    reasonCode: 'SOURCE_UNAVAILABLE',
  });
});

it('reads retained workspace origins through the public owner before linkage and after deletion', async () => {
  const owner = await save();
  const creation = new workspace.WorkspaceCreationService({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
  });
  const runId = crypto.randomUUID();
  const workspaceId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const run = await db.prisma.agentRun.create({
    data: {
      id: runId,
      agentDefinitionId: owner.agentId,
      idempotencyKey: runId,
      status: 'COMPLETED',
      launchPhase: 'FINISHED',
      reservedWorkspaceId: workspaceId,
      reservedSessionId: sessionId,
      definitionSnapshot: {},
      input: {},
      result: { version: 1, summary: 'Retained', pullRequests: [] },
    },
  });
  await creation.createEventWorkspaceOnce({
    type: 'EVENT_AGENT',
    projectId,
    runId,
    reservedWorkspaceId: workspaceId,
    reservedSessionId: sessionId,
    initialMessageId: crypto.randomUUID(),
    name: 'Event',
    execution: {
      version: 1,
      provider: 'CLAUDE',
      model: 'sonnet',
      reasoningEffort: null,
      codexAccountId: null,
      startupModePreset: 'non_interactive',
      accessMode: 'bypassPermissions',
      planModeEnabled: false,
    },
    input: { version: 1, context: [] },
  });
  expect(run.workspaceId).toBeNull();
  expect((await caller.runs(owner)).items[0]?.workspaceState).toBe('LIVE');
  await db.prisma.agentRun.update({ where: { id: runId }, data: { workspaceId } });
  expect((await caller.runs(owner)).items[0]?.workspaceState).toBe('LIVE');
  expect(await caller.workspaceOrigin({ projectId, workspaceId })).toMatchObject({
    origin: { runId, workspaceState: 'LIVE' },
    run: { id: runId },
  });
  for (const status of ['ARCHIVING', 'ARCHIVED'] as const) {
    await db.prisma.workspace.update({ where: { id: workspaceId }, data: { status } });
    const listed = (await caller.runs(owner)).items[0];
    expect(listed).toMatchObject({
      workspaceState: 'LIVE',
      workspaceStatus: status,
    });
    expect(await caller.runDetail({ ...owner, runId })).toEqual(listed);
  }
  const { captureWorkspaceRunResults } = await vi.importActual<
    typeof import('@/backend/orchestration/workspace-lifecycle/workspace-deletion.orchestrator')
  >('@/backend/orchestration/workspace-lifecycle/workspace-deletion.orchestrator');
  workspace.workspaceDataService.configureDeletionCapture(captureWorkspaceRunResults);
  await workspace.workspaceDataService.delete(workspaceId);
  expect(await caller.workspaceOrigin({ projectId, workspaceId })).toMatchObject({
    origin: { runId, workspaceState: 'DELETED' },
    run: { result: { summary: 'Retained' } },
  });
  expect((await caller.runs(owner)).items[0]?.workspaceState).toBe('DELETED');
  expect((await caller.runDetail({ ...owner, runId })).workspaceState).toBe('DELETED');
  await expect(caller.workspaceOrigin({ projectId: 'foreign', workspaceId })).rejects.toMatchObject(
    { code: 'NOT_FOUND' }
  );
  await db.prisma.agentRun.update({
    where: { id: runId },
    data: { reservedWorkspaceId: 'mismatched' },
  });
  await expect(caller.workspaceOrigin({ projectId, workspaceId })).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
});

it.each(['remote', 'origin', 'forwarded'] as const)(
  'rejects %s saved mutation at real HTTP middleware before source/write',
  async (mode) => {
    const owner = await save();
    const before = await caller.get(owner);
    const app = express();
    if (mode === 'remote') {
      app.use((req, _res, next) => {
        Object.defineProperty(req.socket, 'remoteAddress', { value: '203.0.113.1' });
        next();
      });
    }
    app.use(
      '/api/trpc',
      createExpressMiddleware({
        router: agentRouter,
        createContext: createContext({
          services: {
            ...services,
            agentManagement: createAgentManagement(() => services),
            agentAuthoring: createAgentAuthoring(() => services),
          },
        } as never),
      })
    );
    const response = await sendTestRequest(app, {
      method: 'POST',
      path: '/api/trpc/updateSaved',
      json: {
        json: {
          ...owner,
          expectedManagementRevision: 1,
          specification: { ...before.specification, name: 'Forbidden mutation' },
        },
      },
      headers:
        mode === 'origin'
          ? { Origin: 'https://evil.invalid' }
          : mode === 'forwarded'
            ? { 'x-forwarded-for': '203.0.113.1' }
            : {},
    });
    expect(response.status).toBe(403);
    expect(repository).not.toHaveBeenCalled();
    expect((await caller.get(owner)).managementRevision).toBe(1);
  }
);

it('rejects a live workspace whose retained origin disagrees with its creation identity', async () => {
  const row = await db.prisma.workspace.create({ data: { projectId, name: 'Ordinary' } });
  expect(await caller.workspaceOrigin({ projectId, workspaceId: row.id })).toBeNull();
  await db.prisma.workspaceLaunchOrigin.create({
    data: { projectId, workspaceId: row.id, runId: 'unrelated-retained-run' },
  });
  await expect(caller.workspaceOrigin({ projectId, workspaceId: row.id })).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
});

it('rejects a history run whose live workspace link disagrees with its reservation', async () => {
  const owner = await save();
  const unrelated = await db.prisma.workspace.create({ data: { projectId, name: 'Unrelated' } });
  const { id: runId } = await db.prisma.agentRun.create({
    data: {
      agentDefinitionId: owner.agentId,
      idempotencyKey: crypto.randomUUID(),
      reservedWorkspaceId: 'different-reservation',
      workspaceId: unrelated.id,
      definitionSnapshot: {},
      input: {},
    },
  });
  await expect(caller.runDetail({ ...owner, runId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(caller.runs(owner)).rejects.toMatchObject({ code: 'NOT_FOUND' });
});

it.each(['matching', 'absent'] as const)(
  'rejects history with a live FK, %s reservation and no retained origin',
  async (reservation) => {
    const owner = await save();
    const ordinary = await db.prisma.workspace.create({ data: { projectId, name: 'Ordinary' } });
    const { id: runId } = await db.prisma.agentRun.create({
      data: {
        agentDefinitionId: owner.agentId,
        idempotencyKey: crypto.randomUUID(),
        reservedWorkspaceId: reservation === 'matching' ? ordinary.id : null,
        workspaceId: ordinary.id,
        definitionSnapshot: {},
        input: {},
      },
    });
    expect(await caller.workspaceOrigin({ projectId, workspaceId: ordinary.id })).toBeNull();
    await expect(caller.runDetail({ ...owner, runId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(caller.runs(owner)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  }
);

it('preserves never-created reservations and genuinely unreserved history', async () => {
  const owner = await save();
  for (const reservedWorkspaceId of [null, 'never-created-reservation']) {
    await db.prisma.agentRun.create({
      data: {
        agentDefinitionId: owner.agentId,
        idempotencyKey: crypto.randomUUID(),
        reservedWorkspaceId,
        definitionSnapshot: {},
        input: {},
      },
    });
  }
  const page = await caller.runs(owner);
  expect(page.items).toHaveLength(2);
  expect(page.items.find((run) => run.reservedWorkspaceId)).toMatchObject({
    workspaceId: null,
    workspaceState: 'RESERVED',
  });
  expect(page.items.find((run) => !run.reservedWorkspaceId)).toMatchObject({
    workspaceId: null,
    workspaceState: 'UNRESERVED',
  });
});

function discoveryGate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it.each([
  ['channels', 'disconnect', 'management'],
  ['github', 'disconnect', 'management'],
  ['github', 'credentials', 'management'],
  ['github', 'identity', 'management'],
  ['github', 'unchanged', 'management'],
  ['github', 'disconnect', 'authoring'],
  ['github', 'disconnect', 'list'],
] as const)(
  'rechecks Slack after %s lookup for %s through %s discovery',
  async (phase, change, entrypoint) => {
    const slack = await db.prisma.agentConnection.create({
      data: {
        provider: 'SLACK',
        externalId: 'team-1',
        name: 'Team',
        credentialsEncrypted: 'fake-test-token',
      },
    });
    const reached = discoveryGate();
    const release = discoveryGate();
    const hold = async () => {
      reached.resolve();
      await release.promise;
    };
    const slackRequest = vi.fn(async () => {
      if (phase === 'channels') {
        await hold();
      }
      return Response.json({
        ok: true,
        channels: [{ id: 'C1', name: 'agents', is_member: true, is_archived: false }],
      });
    });
    services.slackConnectionService = new runtime.SlackConnectionService(
      { encrypt: (value) => value, decrypt: (value) => value },
      slackRequest
    );
    repository.mockImplementationOnce(async () => {
      if (phase === 'github') {
        await hold();
      }
      return { id: 'repo-1', name: 'org/repo', labels: ['agent'] };
    });
    const author = await db.prisma.workspace.create({ data: { projectId, name: 'Author' } });
    const pending =
      entrypoint === 'authoring'
        ? caller.sources({ workspaceId: author.id, connectionId: slack.id })
        : caller.projectSources({
            projectId,
            ...(entrypoint === 'list' ? {} : { connectionId: slack.id }),
          });
    const outcome = pending.then(
      (value) => ({ value }),
      (error: unknown) => ({ error })
    );
    await reached.promise;
    if (change === 'disconnect') {
      await services.slackConnectionService.disconnect(slack.id);
    } else if (change !== 'unchanged') {
      await db.prisma.agentConnection.update({
        where: { id: slack.id },
        data: change === 'credentials' ? { credentialsEncrypted: null } : { externalId: 'team-2' },
      });
    }
    release.resolve();
    const result = await outcome;
    expect(slackRequest).toHaveBeenCalledTimes(entrypoint === 'list' ? 0 : 1);
    if (change === 'unchanged') {
      expect(result).toMatchObject({
        value: {
          slack: {
            connections: [
              { id: slack.id, workspaceId: 'team-1', isEnabled: true, hasCredentials: true },
            ],
            channels: [{ id: 'C1', name: 'agents' }],
          },
        },
      });
    } else if (entrypoint === 'list') {
      expect(result).toMatchObject({ value: { slack: { connections: [] } } });
    } else {
      expect(result).toMatchObject({ error: { code: 'NOT_FOUND' } });
    }
  }
);

it.each(['missing', 'disabled', 'unknown', 'application'] as const)(
  'preserves only safe authored GitHub hints for %s discovery failures',
  async (failure) => {
    if (failure === 'missing') {
      await db.prisma.project.update({ where: { id: projectId }, data: { githubRepo: null } });
    } else if (failure === 'disabled') {
      await db.prisma.agentConnection.update({
        where: { id: connectionId },
        data: { isEnabled: false },
      });
    } else {
      const { ApplicationError } = await vi.importActual<
        typeof import('@/backend/lib/application-error')
      >('@/backend/lib/application-error');
      repository.mockRejectedValueOnce(
        failure === 'unknown'
          ? new Error('SECRET_TOKEN gh details')
          : new ApplicationError('PRECONDITION_FAILED', 'SECRET_TOKEN application details')
      );
    }
    const result = await caller.projectSources({ projectId });
    expect(result.github).toEqual({
      error:
        failure === 'missing'
          ? 'Configure the project GitHub repository first.'
          : failure === 'disabled'
            ? 'This GitHub connection is disabled.'
            : 'GitHub source discovery failed. Check repository access and retry.',
    });
    expect(JSON.stringify(result)).not.toContain('SECRET_TOKEN');
  }
);

it.each(['name', 'githubRepo'] as const)(
  'keeps authoring discovery source checks precise when project %s changes',
  async (field) => {
    const author = await db.prisma.workspace.create({ data: { projectId, name: 'Author' } });
    repository.mockImplementationOnce(async () => {
      await db.prisma.project.update({ where: { id: projectId }, data: { [field]: 'Changed' } });
      return { id: 'repo-1', name: 'org/repo', labels: ['agent'] };
    });
    const result = caller.sources({ workspaceId: author.id });
    if (field === 'name') {
      expect(await result).toMatchObject({ github: { repository: { id: 'repo-1' } } });
    } else {
      await expect(result).rejects.toMatchObject({ code: 'CONFLICT' });
    }
  }
);

it.each(['local', 'remote', 'origin', 'forwarded'] as const)(
  'handles long explicit draft validation through %s POST middleware',
  async (mode) => {
    const owner = await save();
    const app = express();
    if (mode === 'remote') {
      app.use((req, _res, next) => {
        Object.defineProperty(req.socket, 'remoteAddress', { value: '203.0.113.1' });
        next();
      });
    }
    app.use(
      '/api/trpc',
      createExpressMiddleware({
        router: agentRouter,
        createContext: createContext({
          services: { ...services, agentManagement: createAgentManagement(() => services) },
        } as never),
      })
    );
    native.mockResolvedValueOnce({
      provider: 'CODEX',
      model: 'gpt-6-sol',
      reasoning: { options: [{ value: 'low', label: 'Low' }] },
      planMode: { supported: true, selected: false },
    });
    const draft = {
      ...specification(),
      instructions: 'Valid long instructions. '.repeat(1900),
      executionConfig: {
        version: 1,
        provider: 'CODEX',
        model: 'gpt-6-sol',
        reasoningEffort: 'low',
      },
    };
    const response = await sendTestRequest(app, {
      method: 'POST',
      path: '/api/trpc/validateDraft',
      json: { json: { projectId, specification: draft } },
      headers:
        mode === 'origin'
          ? { Origin: 'https://evil.invalid' }
          : mode === 'forwarded'
            ? { 'x-forwarded-for': '203.0.113.1' }
            : {},
    });
    expect(response.status).toBe(mode === 'local' ? 200 : 403);
    expect((await caller.get(owner)).managementRevision).toBe(1);
    if (mode === 'local') {
      expect(response.body).toMatchObject({
        result: {
          data: {
            json: {
              execution: {
                status: 'VALIDATED',
                intent: {
                  provider: 'CODEX',
                  requestedModel: 'gpt-6-sol',
                  model: 'gpt-6-sol',
                  reasoningEffort: 'low',
                  providerIntent: 'EXPLICIT',
                  modelIntent: 'EXPLICIT',
                  effortIntent: 'EXPLICIT',
                },
              },
            },
          },
        },
      });
      expect(native).toHaveBeenCalledTimes(1);
    } else {
      expect(native).not.toHaveBeenCalled();
      expect(repository).not.toHaveBeenCalled();
    }
  }
);
