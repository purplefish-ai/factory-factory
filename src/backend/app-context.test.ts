import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
const runtimeWiring = vi.hoisted(() => ({ create: vi.fn<(getServices: () => unknown) => void>() }));
vi.mock('@/backend/orchestration/agents/agent-runtime.orchestrator', () => ({
  createAgentRuntime: (getServices: () => unknown) => {
    runtimeWiring.create(getServices);
    return {
      start: vi.fn(),
      stop: vi.fn().mockResolvedValue(undefined),
      hasWork: () => false,
    };
  },
}));
import { chiefOfStaffMcpGrantEnv } from '@/backend/lib/chief-of-staff-mcp-grant';
import { workspacePrMcpGrantEnv } from '@/backend/lib/workspace-pr-mcp-grant';
import type { RenamedWorkspace } from '@/backend/orchestration/workspace-lifecycle/workspace-rename.orchestrator';
import type { AcpProcessHandle } from '@/backend/services/session';
import {
  A2UI_BASIC_CATALOG_ID,
  type WidgetPublication,
} from '@/shared/acp-protocol/protocol/widget-surface';
import { slackThreadMcpGrantEnv, slackThreadMcpReplyEnv } from '@/shared/slack-thread';
import { createFakeApplicationGraph } from '@/test-utils/application-graph';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import {
  type Application,
  createApplication,
  createDefaultApplicationDependencies,
  disposeApplication,
} from './app-context';
import { serverInstanceService } from './services/server-instance.service';

function workspaceMcpGrantFixture(
  enableWidgets = true,
  projectKind: 'CODE' | 'CHIEF_OF_STAFF' | 'LOOKUP_FAILS' = 'CODE'
) {
  const graph = createFakeApplicationGraph();
  graph.services.workspaceDataService = unsafeCoerce({
    findById: vi.fn(async () => {
      if (projectKind === 'LOOKUP_FAILS') {
        throw new Error('database is locked');
      }
      return { id: 'workspace-1', projectId: 'project-1' };
    }),
  });
  graph.services.projectManagementService = unsafeCoerce({
    findById: vi.fn(async () => ({ id: 'project-1', kind: projectKind })),
  });
  graph.services.configService.isA2uiSpikeEnabled = () => enableWidgets;
  const configure = vi.fn<typeof graph.services.acpRuntimeManager.configureWorkspaceMcpGrant>();
  graph.services.acpRuntimeManager.configureWorkspaceMcpGrant = configure;
  const logger = graph.services.createLogger('app-context');
  graph.services.createLogger = vi.fn(() => logger);
  const prepareSlack = vi.fn<typeof graph.services.slackThread.prepareMcpGrant>();
  prepareSlack.mockResolvedValue(null);
  graph.services.slackThread = { prepareMcpGrant: prepareSlack, read: vi.fn(), reply: vi.fn() };
  const revokeWidget = vi.fn();
  const prepareWidget = vi.fn<NonNullable<typeof graph.services.widgetSpike>['prepareMcpGrant']>(
    (_runtime, sharedToken) => {
      const token = sharedToken ?? `ffwg_${'a'.repeat(43)}`;
      return { token, environment: { FF_WIDGET_MCP_GRANT: token }, revoke: revokeWidget };
    }
  );
  graph.services.widgetSpike = enableWidgets
    ? { prepareMcpGrant: prepareWidget, publish: vi.fn(), hydrate: vi.fn() }
    : undefined;

  const app = createApplication(graph);
  const prepare = configure.mock.lastCall?.[0];
  if (!prepare) {
    throw new Error('Expected an ACP workspace MCP grant callback');
  }
  const runtime = {
    sessionId: 'session-1',
    workspaceId: 'workspace-1',
    incarnationId: 'incarnation-1',
    isActive: () => true,
  };
  return {
    runtime,
    prGrants: app.services.workspacePrMcpGrants,
    cosGrants: app.services.chiefOfStaffMcpGrants,
    prepare,
    prepareSlack,
    prepareWidget,
    revokeWidget,
    warn: vi.mocked(logger.warn),
  };
}

describe('ACP workspace MCP grants', () => {
  it('issues a PR grant for a workspace without Slack or widgets', async () => {
    const { runtime, prGrants, prepare } = workspaceMcpGrantFixture(false);
    const grant = await prepare(runtime);
    expect(grant?.environment).toEqual({ [workspacePrMcpGrantEnv]: grant?.token });
    expect(prGrants?.authorize(`Bearer ${grant?.token}`)?.workspaceId).toBe(runtime.workspaceId);
  });

  it('shares one token across Slack, widget and PR tools and revokes all capabilities', async () => {
    const { runtime, prepare, prepareSlack, prepareWidget, revokeWidget, prGrants } =
      workspaceMcpGrantFixture();
    const revokeSlack = vi.fn();
    const token = `ffst_${'b'.repeat(43)}`;
    prepareSlack.mockResolvedValue({
      token,
      canReply: true,
      environment: { [slackThreadMcpGrantEnv]: token, [slackThreadMcpReplyEnv]: '1' },
      revoke: revokeSlack,
    });

    const grant = await prepare(runtime);
    expect(prepareSlack).toHaveBeenCalledExactlyOnceWith(runtime);
    expect(prepareWidget).toHaveBeenCalledExactlyOnceWith(runtime, token);
    expect(grant).toMatchObject({
      token,
      environment: {
        [slackThreadMcpGrantEnv]: token,
        [slackThreadMcpReplyEnv]: '1',
        FF_WIDGET_MCP_GRANT: token,
        [workspacePrMcpGrantEnv]: token,
      },
    });
    expect(prGrants?.authorize(`Bearer ${token}`)?.workspaceId).toBe(runtime.workspaceId);
    grant?.revoke();
    expect(prGrants?.authorize(`Bearer ${token}`)).toBeNull();
    expect(revokeSlack).toHaveBeenCalledTimes(1);
    expect(revokeWidget).toHaveBeenCalledTimes(1);
  });

  it('shares a token for widgets and PRs without a Slack binding', async () => {
    const { runtime, prepare, prepareWidget, revokeWidget } = workspaceMcpGrantFixture();

    const grant = await prepare(runtime);
    expect(prepareWidget).toHaveBeenCalledExactlyOnceWith(runtime, undefined);
    expect(grant?.token).toBe(`ffwg_${'a'.repeat(43)}`);
    expect(grant?.environment).toEqual({
      FF_WIDGET_MCP_GRANT: grant?.token,
      [workspacePrMcpGrantEnv]: grant?.token,
    });
    grant?.revoke();
    expect(revokeWidget).toHaveBeenCalledTimes(1);
  });

  it('keeps widget publication available when Slack grant lookup fails', async () => {
    const { runtime, prepare, prepareSlack, warn } = workspaceMcpGrantFixture();
    const lookupDetail = 'private-slack-lookup-detail';
    prepareSlack.mockRejectedValue(new Error(lookupDetail));

    const grant = await prepare(runtime);
    expect(grant?.token).toBe(`ffwg_${'a'.repeat(43)}`);
    expect(grant?.environment).toEqual({
      FF_WIDGET_MCP_GRANT: grant?.token,
      [workspacePrMcpGrantEnv]: grant?.token,
    });
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.any(String), { sessionId: 'session-1' });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(lookupDetail);
  });

  it('revokes the Slack grant if widget grant preparation fails', async () => {
    const { runtime, prepare, prepareSlack, prepareWidget } = workspaceMcpGrantFixture();
    const revokeSlack = vi.fn();
    const token = 'incomplete-shared-token';
    prepareSlack.mockResolvedValue({
      token,
      canReply: false,
      environment: { [slackThreadMcpGrantEnv]: token, [slackThreadMcpReplyEnv]: '0' },
      revoke: revokeSlack,
    });
    prepareWidget.mockImplementation(() => {
      throw new Error('Widget grant unavailable');
    });

    await expect(prepare(runtime)).rejects.toThrow('Widget grant unavailable');
    expect(revokeSlack).toHaveBeenCalledOnce();
  });

  it('shares the Slack and PR grant when widgets are disabled', async () => {
    const { runtime, prepare, prepareSlack, prepareWidget, prGrants } =
      workspaceMcpGrantFixture(false);
    const token = `ffst_${'c'.repeat(43)}`;
    const grant = {
      token,
      canReply: false,
      environment: { [slackThreadMcpGrantEnv]: token, [slackThreadMcpReplyEnv]: '0' },
      revoke: vi.fn(),
    };
    prepareSlack.mockResolvedValue(grant);

    await expect(prepare(runtime)).resolves.toMatchObject({
      token: grant.token,
      environment: { ...grant.environment, [workspacePrMcpGrantEnv]: grant.token },
    });
    expect(prGrants?.authorize(`Bearer ${token}`)?.workspaceId).toBe(runtime.workspaceId);
    expect(prepareWidget).not.toHaveBeenCalled();
  });
});

describe('Chief of Staff MCP grant', () => {
  it('is issued only to runtimes in the Chief of Staff project, sharing the token', async () => {
    const { runtime, prepare, cosGrants, prGrants } = workspaceMcpGrantFixture(
      false,
      'CHIEF_OF_STAFF'
    );
    const grant = await prepare(runtime);
    expect(grant?.environment).toEqual({
      [workspacePrMcpGrantEnv]: grant?.token,
      [chiefOfStaffMcpGrantEnv]: grant?.token,
    });
    expect(cosGrants?.authorize(`Bearer ${grant?.token}`)?.workspaceId).toBe(runtime.workspaceId);
    grant?.revoke();
    expect(cosGrants?.authorize(`Bearer ${grant?.token}`)).toBeNull();
    expect(prGrants?.authorize(`Bearer ${grant?.token}`)).toBeNull();
  });

  it('is not issued to runtimes in repository projects', async () => {
    const { runtime, prepare, cosGrants } = workspaceMcpGrantFixture(false, 'CODE');
    const grant = await prepare(runtime);
    expect(grant?.environment).not.toHaveProperty(chiefOfStaffMcpGrantEnv);
    expect(cosGrants?.authorize(`Bearer ${grant?.token}`)).toBeNull();
  });

  it('fails closed when the project lookup fails, keeping the other tools', async () => {
    const { runtime, prepare, prGrants, warn } = workspaceMcpGrantFixture(false, 'LOOKUP_FAILS');
    const grant = await prepare(runtime);
    expect(grant?.environment).toEqual({ [workspacePrMcpGrantEnv]: grant?.token });
    expect(prGrants?.authorize(`Bearer ${grant?.token}`)?.workspaceId).toBe(runtime.workspaceId);
    expect(warn).toHaveBeenCalledWith(expect.any(String), { workspaceId: 'workspace-1' });
  });
});

describe('createApplication', () => {
  it('rejects a graph without workspace MCP grant wiring before starting the collector', () => {
    const graph = createFakeApplicationGraph();
    Reflect.deleteProperty(graph.services.acpRuntimeManager, 'configureWorkspaceMcpGrant');
    graph.services.widgetSpike = undefined;
    graph.services.configService.isA2uiSpikeEnabled = vi.fn(() => true);

    expect(() => createApplication(graph)).toThrow(/configureWorkspaceMcpGrant/);
    expect(graph.services.configService.isA2uiSpikeEnabled).not.toHaveBeenCalled();
    expect(graph.services.acpRuntimeManager.setAcpStartupTimeoutMs).not.toHaveBeenCalled();
    expect(graph.lifecycle.eventCollector.start).not.toHaveBeenCalled();
  });

  it('rejects a graph without a Slack grant handler before starting services', () => {
    const graph = createFakeApplicationGraph();
    graph.services.slackThread = { prepareMcpGrant: vi.fn(), reply: vi.fn(), read: vi.fn() };
    Reflect.deleteProperty(graph.services.slackThread, 'prepareMcpGrant');

    expect(() => createApplication(graph)).toThrow(/slackThread.prepareMcpGrant/);
    expect(graph.services.acpRuntimeManager.setAcpStartupTimeoutMs).not.toHaveBeenCalled();
    expect(graph.lifecycle.eventCollector.start).not.toHaveBeenCalled();
  });

  it('isolates workspace MCP grants between application graphs', async () => {
    const first = workspaceMcpGrantFixture(false);
    const second = workspaceMcpGrantFixture(false);
    const firstGrant = await first.prepare(first.runtime);
    const secondGrant = await second.prepare(second.runtime);

    expect(first.prepareSlack).toHaveBeenCalledExactlyOnceWith(first.runtime);
    expect(second.prepareSlack).toHaveBeenCalledExactlyOnceWith(second.runtime);
    expect(first.prGrants?.authorize(`Bearer ${firstGrant?.token}`)?.workspaceId).toBe(
      first.runtime.workspaceId
    );
    expect(first.prGrants?.authorize(`Bearer ${secondGrant?.token}`)).toBeNull();
    expect(second.prGrants?.authorize(`Bearer ${firstGrant?.token}`)).toBeNull();
  });

  it('publishes default widgets through the injected application graph', async () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'ff-app-widgets-'));
    try {
      const dependencies = createDefaultApplicationDependencies();
      const { services } = dependencies;
      const config = createFakeApplicationGraph().services.configService;
      services.configService = Object.assign({}, config, {
        isA2uiSpikeEnabled: () => true,
        getBaseDir: () => baseDir,
      });
      const createProviderHistoryFence = vi.fn(() => () => true);
      const upsertLifecycleMessage = vi.fn();
      const emitSessionSnapshot = vi.fn();
      const on = vi.fn();
      services.sessionDomainService = unsafeCoerce<typeof services.sessionDomainService>({
        createProviderHistoryFence,
        upsertLifecycleMessage,
        emitSessionSnapshot,
        on,
      });
      const findSession = vi.fn().mockResolvedValue({
        workspaceId: 'workspace-1',
        providerSessionId: 'provider-1',
      });
      services.sessionDataService = Object.assign({}, services.sessionDataService, {
        findAgentSessionById: findSession,
      });

      const app = createApplication(dependencies);
      const widgets = app.services.widgetSpike;
      if (!widgets) {
        throw new Error('Expected widget support from the injected configuration');
      }
      const grant = widgets.prepareMcpGrant({
        sessionId: 'session-1',
        workspaceId: 'workspace-1',
        isActive: () => true,
      });
      const publication = {
        publicationId: 'report',
        fallback: 'Tests passed',
        surface: {
          version: '1.0',
          createSurface: {
            surfaceId: 'report',
            catalogId: A2UI_BASIC_CATALOG_ID,
            components: [{ id: 'root', component: 'Text', text: 'Tests passed' }],
          },
        },
      } satisfies WidgetPublication;

      await widgets.publish(`Bearer ${grant.token}`, publication);
      expect(findSession).toHaveBeenCalledExactlyOnceWith('session-1');
      expect(on).toHaveBeenCalledExactlyOnceWith(
        'session_permanently_deleted',
        expect.any(Function)
      );
      expect(createProviderHistoryFence).toHaveBeenCalledExactlyOnceWith('session-1', 'provider-1');
      expect(upsertLifecycleMessage).toHaveBeenCalledExactlyOnceWith(
        'session-1',
        expect.objectContaining({ message: expect.objectContaining({ widget: publication }) })
      );
      expect(emitSessionSnapshot).toHaveBeenCalledExactlyOnceWith('session-1');
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  });

  it('injects its admission capability into the ACP runtime before startup', () => {
    const graph = createFakeApplicationGraph();
    const configureAdmission = vi.fn<typeof graph.services.acpRuntimeManager.configureAdmission>();
    graph.services.acpRuntimeManager.configureAdmission = configureAdmission;
    createApplication(graph);
    expect(configureAdmission).toHaveBeenCalledExactlyOnceWith(
      graph.services.applicationUpdateAdmission
    );
    expect(configureAdmission.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(graph.lifecycle.wireDomainBridges).mock.invocationCallOrder[0] ?? 0
    );
  });
  it('holds an application update for an active ACP turn but not for an idle client', () => {
    const { services } = createDefaultApplicationDependencies();
    const { hasWork } = unsafeCoerce<{ dependencies: { hasWork(): boolean } }>(
      services.applicationUpdateService
    ).dependencies;
    // The session capsule is a stub in this graph; give the update work check
    // one idle and one working client to read.
    let workingSession: string | null = null;
    const manager = services.acpRuntimeManager;
    const domain = services.sessionDomainService;
    manager.getAllClients = () =>
      new Map([
        ['idle', unsafeCoerce<AcpProcessHandle>({})],
        ['busy', unsafeCoerce<AcpProcessHandle>({})],
      ]).entries();
    manager.isSessionWorking = (sessionId) => sessionId === workingSession;
    domain.hasPendingUpdateWork = () => false;
    try {
      expect(hasWork()).toBe(false);
      workingSession = 'busy';
      expect(hasWork()).toBe(true);
    } finally {
      Reflect.deleteProperty(manager, 'getAllClients');
      Reflect.deleteProperty(manager, 'isSessionWorking');
      Reflect.deleteProperty(domain, 'hasPendingUpdateWork');
    }
  });
  it('binds agent intake to its own application service graph', () => {
    const { services } = createDefaultApplicationDependencies();
    const getServices = runtimeWiring.create.mock.lastCall?.[0];
    expect(getServices?.()).toBe(services);
  });
  it('binds accepted rename to each application service graph without sharing its queue or publication target', async () => {
    const first = createDefaultApplicationDependencies();
    const second = createDefaultApplicationDependencies();
    const a = unsafeCoerce<RenamedWorkspace>({
      id: 'same-id',
      name: 'First graph',
      status: 'READY',
      updatedAt: new Date(200),
    });
    const b = { ...a, name: 'Second graph' };
    let finish!: (workspace: RenamedWorkspace) => void;
    const slow = vi.fn(
      () =>
        new Promise<RenamedWorkspace>((resolve) => {
          finish = resolve;
        })
    );
    const fast = vi.fn(() => Promise.resolve(b));
    const publishA = vi.fn();
    const publishB = vi.fn();
    first.services.workspaceDataService = Object.assign({}, first.services.workspaceDataService, {
      rename: slow,
    });
    second.services.workspaceDataService = Object.assign({}, second.services.workspaceDataService, {
      rename: fast,
    });
    first.services.workspaceSnapshotStore = Object.assign(
      {},
      first.services.workspaceSnapshotStore,
      { publishAcceptedName: publishA }
    );
    second.services.workspaceSnapshotStore = Object.assign(
      {},
      second.services.workspaceSnapshotStore,
      { publishAcceptedName: publishB }
    );
    const pending = first.services.renameWorkspace('same-id', 'Requested A');
    expect(await second.services.renameWorkspace('same-id', 'Requested B')).toEqual(b);
    expect(publishA).not.toHaveBeenCalled();
    expect(publishB).toHaveBeenCalledExactlyOnceWith('same-id', b.name, 200);
    finish(a);
    expect(await pending).toEqual(a);
    expect(publishA).toHaveBeenCalledExactlyOnceWith('same-id', a.name, 200);
  });

  it('searches GitHub issues through the application-owned project and CLI capabilities', async () => {
    const { services } = createDefaultApplicationDependencies();
    services.projectManagementService = Object.assign({}, services.projectManagementService, {
      list: vi
        .fn()
        .mockResolvedValue([
          { id: 'p1', slug: 'factory', name: 'Factory', githubOwner: 'org', githubRepo: 'repo' },
        ]),
    });
    services.githubCLIService = Object.assign({}, services.githubCLIService, {
      searchIssues: vi.fn().mockResolvedValue([
        {
          number: 42,
          title: 'Graph issue',
          body: 'Details',
          url: 'https://github.com/org/repo/issues/42',
          state: 'OPEN',
          createdAt: '2026-01-01T00:00:00Z',
          author: { login: 'martin' },
        },
      ]),
    });
    await expect(
      services.searchGitHubIssues({ query: '#42', limit: 30, includeArchived: false })
    ).resolves.toEqual({
      results: [expect.objectContaining({ projectId: 'p1', title: 'Graph issue' })],
      errors: [],
    });
  });

  it('creates the process run-script service on first composition, not on import, and shares it', async () => {
    vi.resetModules();
    const app = await vi.importActual<typeof import('./app-context')>('./app-context');
    const { createRunScriptService } =
      await vi.importMock<typeof import('./services/run-script')>('./services/run-script');
    expect(createRunScriptService).not.toHaveBeenCalled();

    const first = app.createDefaultApplicationDependencies();
    const second = app.createDefaultApplicationDependencies();

    expect(createRunScriptService).toHaveBeenCalledExactlyOnceWith({
      registerShutdownHandlers: true,
    });
    expect(second.services.runScriptService).toBe(first.services.runScriptService);
  });

  it('disposes a default graph composed under the test module mocks', async () => {
    const dependencies = createDefaultApplicationDependencies();
    await expect(
      disposeApplication(unsafeCoerce<Application>({ ...dependencies, config: {} }))
    ).resolves.toBeUndefined();
    expect(dependencies.services.runScriptService.cleanup).toHaveBeenCalled();
    expect(dependencies.lifecycle.database.$disconnect).toHaveBeenCalled();
  });

  it('auto-stubs fake graph members no test configured, separately per graph', () => {
    const first = createFakeApplicationGraph('first');
    const second = createFakeApplicationGraph('second');

    expect(first.services.cryptoService.encrypt('key')).toBeUndefined();
    expect(first.services.cryptoService.encrypt).toHaveBeenCalledExactlyOnceWith('key');
    expect(second.services.cryptoService.encrypt).not.toHaveBeenCalled();
    expect(first.services.workspaceMetadata).toBeUndefined();
  });

  it('shares the runtime server endpoint with lifecycle composition', () => {
    const dependencies = createDefaultApplicationDependencies();

    expect(dependencies.services.serverInstanceService).toBe(serverInstanceService);
  });

  it('binds project settings to the graph-owned repository and crypto capabilities', async () => {
    const { services } = createDefaultApplicationDependencies();
    const update = vi.fn().mockRejectedValue(new Error('storage unavailable'));
    const validateRepoPath = vi.fn().mockResolvedValue({ valid: true });
    const encrypt = vi.fn((key: string) => `encrypted:${key}`);
    services.projectManagementService = Object.assign({}, services.projectManagementService, {
      validateRepoPath,
      update,
    });
    services.cryptoService = Object.assign({}, services.cryptoService, { encrypt });
    await expect(
      services.updateProjectSettings({
        id: 'p1',
        repoPath: '/repo',
        issueTrackerConfig: {
          linear: { apiKey: 'new-key', teamId: 'team-1', teamName: 'Core', viewerName: 'Alice' },
        },
      })
    ).rejects.toThrow('storage unavailable');
    expect(validateRepoPath).toHaveBeenCalledWith('/repo');
    expect(encrypt).toHaveBeenCalledExactlyOnceWith('new-key');
    expect(update).toHaveBeenCalledWith('p1', {
      repoPath: '/repo',
      issueTrackerConfig: {
        linear: {
          apiKey: 'encrypted:new-key',
          teamId: 'team-1',
          teamName: 'Core',
          viewerName: 'Alice',
        },
      },
    });
  });

  it('binds conditional project settings writes to the graph-owned project capability', async () => {
    const { services } = createDefaultApplicationDependencies();
    const findById = vi
      .fn()
      .mockResolvedValue({ startupScriptCommand: null, startupScriptPath: null });
    const updateIfStartupUnchanged = vi
      .fn()
      .mockRejectedValue(new Error('conditional storage unavailable'));
    services.projectManagementService = Object.assign({}, services.projectManagementService, {
      findById,
      updateIfStartupUnchanged,
    });
    await expect(
      services.updateProjectSettings({ id: 'p1', startupScriptCommand: 'pnpm dev' })
    ).rejects.toThrow('conditional storage unavailable');
    expect(updateIfStartupUnchanged).toHaveBeenCalledExactlyOnceWith(
      'p1',
      { startupScriptCommand: null, startupScriptPath: null },
      { startupScriptCommand: 'pnpm dev' }
    );
  });

  it('routes child creation through the graph-owned project lookup and launch capability', async () => {
    const actualChildren = await vi.importActual<
      typeof import('@/backend/orchestration/workspace-lifecycle/workspace-children.orchestrator')
    >('@/backend/orchestration/workspace-lifecycle/workspace-children.orchestrator');
    const children = await vi.importMock<
      typeof import('@/backend/orchestration/workspace-lifecycle/workspace-children.orchestrator')
    >('@/backend/orchestration/workspace-lifecycle/workspace-children.orchestrator');
    vi.mocked(children.createChildWorkspace).mockImplementationOnce(
      actualChildren.createChildWorkspace
    );
    const { services } = createDefaultApplicationDependencies();
    const findProject = vi.fn().mockResolvedValue({ id: 'project-1', isArchived: false });
    const launch = vi
      .fn()
      .mockResolvedValue({ workspace: { id: 'injected-child' }, defaultSessionId: null });
    services.projectManagementService = new Proxy(services.projectManagementService, {
      get(target, property, receiver) {
        return property === 'findById' ? findProject : Reflect.get(target, property, receiver);
      },
    });
    services.userSettingsQueryService = unsafeCoerce({
      get: vi.fn(async () => ({ childWorkspacesEnabled: true })),
    });
    services.launchWorkspace = launch;
    const input = {
      projectId: 'project-1',
      parentWorkspaceId: 'parent-1',
      name: 'Child',
      initialPrompt: 'Child task',
      reportBackOn: 'Done',
    };
    await expect(services.createChildWorkspace(input)).resolves.toBe('injected-child');
    expect(findProject).toHaveBeenCalledExactlyOnceWith('project-1');
    expect(launch).toHaveBeenCalledExactlyOnceWith({ type: 'CHILD_WORKSPACE', ...input });
  });

  it('keeps two complete fake graphs isolated', () => {
    const firstDependencies = createFakeApplicationGraph('first');
    const secondDependencies = createFakeApplicationGraph('second');

    const first = createApplication(firstDependencies);
    const second = createApplication(secondDependencies);

    expect(first.lifecycle.wireDomainBridges).toHaveBeenCalledWith(first.services);
    expect(second.lifecycle.wireDomainBridges).toHaveBeenCalledWith(second.services);
    expect(vi.mocked(first.lifecycle.wireDomainBridges).mock.calls[0]?.[0]).toBe(
      firstDependencies.services
    );
    expect(vi.mocked(second.lifecycle.wireDomainBridges).mock.calls[0]?.[0]).toBe(
      secondDependencies.services
    );
    expect(first.lifecycle.eventCollector.start).toHaveBeenCalledOnce();
    expect(second.lifecycle.eventCollector.start).toHaveBeenCalledOnce();
    expect(Object.isFrozen(first)).toBe(true);
    expect(first.services).toBe(firstDependencies.services);
    expect(first.lifecycle).toBe(firstDependencies.lifecycle);
    expect(Object.isFrozen(first.services)).toBe(true);
    expect(Object.isFrozen(first.lifecycle)).toBe(true);
  });

  it('creates an isolated config object for every fake graph', () => {
    const first = createFakeApplicationGraph('first');
    const second = createFakeApplicationGraph('second');

    expect(first.config).not.toBe(second.config);
    (first.config.cors.allowedOrigins as string[]).push('https://first.example');
    expect(second.config.cors.allowedOrigins).toEqual([]);
  });

  it('configures ACP from the supplied fake config service', () => {
    const dependencies = createFakeApplicationGraph('supplied');
    vi.mocked(dependencies.services.configService.getChildProcessEnv).mockReturnValue({
      APPLICATION_LABEL: 'supplied',
      FF_A2UI_SPIKE: '1',
    });

    createApplication(dependencies);

    expect(dependencies.services.acpRuntimeManager.setAcpStartupTimeoutMs).toHaveBeenCalledWith(
      4321
    );
    expect(
      dependencies.services.acpRuntimeManager.setAcpSessionCreationTimeoutMs
    ).toHaveBeenCalledWith(8765);
    expect(dependencies.services.acpRuntimeManager.configureEnvironment).toHaveBeenCalledWith({
      childProcessEnvProvider: expect.any(Function),
    });

    const environment = vi.mocked(dependencies.services.acpRuntimeManager.configureEnvironment).mock
      .calls[0]?.[0];
    expect(environment?.childProcessEnvProvider()).toEqual({
      APPLICATION_LABEL: 'supplied',
      FF_A2UI_SPIKE: '1',
    });
    expect(dependencies.services.configService.getChildProcessEnv).toHaveBeenCalledTimes(1);
  });

  it('disposes graph-owned resources before a server can take ownership', async () => {
    const dependencies = createFakeApplicationGraph('construction-failure');
    const application = createApplication(dependencies);

    await disposeApplication(application);

    expect(application.lifecycle.eventCollector.stop).toHaveBeenCalledOnce();
    expect(application.lifecycle.snapshotReconciliation.stop).toHaveBeenCalledOnce();
    expect(application.services.workspaceGitStateService.stop).toHaveBeenCalledOnce();
  });

  it('attempts ordered disposal after rejection and preserves subsequent errors', async () => {
    const dependencies = createFakeApplicationGraph('rejected-disposal');
    const sessionFailure = new Error('session stop failed');
    const accountFailure = new Error('account cleanup failed');
    let rejectSessions!: (error: Error) => void;
    const calls: string[] = [];
    dependencies.services.sessionLifecycleService.stopAllClients = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          calls.push('sessions');
          rejectSessions = reject;
        })
    );
    dependencies.services.codexAccountService.shutdown = vi.fn(() => {
      calls.push('accounts');
      return Promise.reject(accountFailure);
    });
    const application = createApplication(dependencies);
    const result = disposeApplication(application).catch((error: unknown) => error);
    await vi.waitFor(() => expect(calls).toEqual(['sessions']));
    rejectSessions(sessionFailure);
    expect(await result).toMatchObject({
      message: 'Application disposal failed: step sessions, step codex-accounts',
      errors: [sessionFailure, accountFailure],
    });
    expect(calls).toEqual(['sessions', 'accounts']);
    expect(application.lifecycle.eventCollector.stop).toHaveBeenCalledOnce();
    expect(application.lifecycle.snapshotReconciliation.stop).toHaveBeenCalledOnce();
    expect(application.services.workspaceGitStateService.stop).toHaveBeenCalledOnce();
  });

  it('drains initial-session observations before disposing account dependencies', async () => {
    const dependencies = createFakeApplicationGraph('event-disposal');
    const calls: string[] = [];
    let release!: () => void;
    dependencies.services.sessionLifecycleService.stopAllClients = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          calls.push('sessions');
          release = resolve;
        })
    );
    dependencies.services.codexAccountService.shutdown = vi.fn(() => {
      calls.push('accounts');
      return Promise.resolve();
    });
    const pending = disposeApplication(createApplication(dependencies));
    await vi.waitFor(() => expect(calls).toContain('sessions'));
    expect(calls).toEqual(['sessions']);
    release();
    await pending;
    expect(calls).toEqual(['sessions', 'accounts']);
  });
});
