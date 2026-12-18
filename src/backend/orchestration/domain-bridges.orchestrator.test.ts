import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  launchWorkspace,
  type WorkspaceLaunchPorts,
} from '@/backend/orchestration/workspace-lifecycle/workspace-launch.orchestrator';

const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

const mockWorkspaceCreationService = vi.hoisted(() => ({ create: vi.fn() }));

vi.mock('@/backend/services/logger.service', () => ({
  createLogger: () => mockLogger,
}));

vi.mock('@/backend/orchestration/workspace-lifecycle/reconciliation.service', () => ({
  reconciliationService: { configure: vi.fn() },
}));

vi.mock('@/backend/services/workspace', () => ({
  workspacePRMonitoringService: { get: vi.fn(), listLegacyRetirementCandidates: vi.fn() },
  WorkspaceCreationService: class {
    create = mockWorkspaceCreationService.create;
  },
  workspaceDataService: {
    configureDeletionCapture: vi.fn(),
    findById: vi.fn(),
    findFixerContext: vi.fn(),
    findPRContext: vi.fn(),
    findStatusSnapshot: vi.fn(),
    resetPRDiscoveryBackoff: vi.fn(),
  },
  workspaceMaintenanceService: { findNeedingWorktree: vi.fn() },
  workspacePrSnapshotService: {
    record: vi.fn(),
  },
  workspaceRatchetService: { recordSessionEnd: vi.fn() },
  workspaceRunScriptService: {
    clearInitOutput: vi.fn(),
    appendInitOutput: vi.fn(),
    setInitScriptPid: vi.fn(),
    clearInitScriptPid: vi.fn(),
  },
  workspaceQueryService: { configure: vi.fn(), filterReviewRequests: vi.fn() },
  workspaceSnapshotStore: { configure: vi.fn() },
  workspaceActivityService: {
    markSessionRunning: vi.fn(),
    markSessionIdle: vi.fn(),
    on: vi.fn(),
  },
  workspaceStateMachine: { markFailed: vi.fn(), markReady: vi.fn() },
  getWorkspaceInitPolicy: vi.fn(),
}));

vi.mock('@/backend/services/session', () => ({
  sessionBackgroundDeliveryService: { configure: vi.fn() },
  findPRDeliveryReceipt: vi.fn(),
  acpRuntimeManager: {
    isSessionRunning: vi.fn(),
    isSessionWorking: vi.fn(),
    isAnySessionWorking: vi.fn(),
  },
  sessionDataService: {
    findAgentSessionById: vi.fn(),
    createAgentSession: vi.fn(),
    deleteAgentSession: vi.fn(),
    updateAgentSession: vi.fn(),
    findAgentSessionsByWorkspaceId: vi.fn(),
  },
  sessionService: {
    configure: vi.fn(),
    sendSessionMessage: vi.fn(),
  },
  sessionLifecycleService: {
    configure: vi.fn(),
    getRuntimeSnapshot: vi.fn(),
    stopSession: vi.fn(),
    startSession: vi.fn(),
  },
  sessionPromptTurnCompletionService: {
    setHandler: vi.fn(),
  },
  sessionLifecycleEventService: {
    findLatestSessionFailure: vi.fn(async () => null),
  },
  sessionDomainService: {
    clearSession: vi.fn(),
    injectCommittedUserMessage: vi.fn(),
    getTranscriptSnapshot: vi.fn(),
    getQueueLength: vi.fn(),
  },
  chatEventForwarderService: { configure: vi.fn(), getAllPendingRequests: vi.fn() },
  sessionDispatchService: { configure: vi.fn(), tryDispatchNextMessage: vi.fn() },
}));

vi.mock('@/backend/services/github', () => ({
  prObservationService: { configure: vi.fn() },
  githubCLIService: {
    extractPRInfo: vi.fn(),
    getPRFullDetails: vi.fn(),
    getReviewComments: vi.fn(),
    getResolvedReviewCommentIds: vi.fn(),
    getAuthenticatedUsername: vi.fn(),
    checkHealth: vi.fn(),
    listReviewRequests: vi.fn(),
  },
  prFetchCoordinator: {
    coordinate: vi.fn(),
  },
  prSnapshotService: { configure: vi.fn(), refreshWorkspace: vi.fn() },
}));

vi.mock('@/backend/services/periodic-task', () => ({
  periodicTaskService: { configure: vi.fn() },
}));

vi.mock('@/backend/services/run-script', () => ({
  startupScriptService: { configure: vi.fn() },
}));

vi.mock('@/backend/services/terminal', () => ({
  terminalSessionService: { recoverOrphanedSessions: vi.fn() },
}));

vi.mock('@/backend/orchestration/workspace-lifecycle/workspace-init.orchestrator', () => ({
  initializeWorkspaceWorktree: vi.fn(),
  isWorkspaceInitializationPending: vi.fn(() => false),
  recoverStaleProvisioningWorkspace: vi.fn(),
}));

vi.mock(
  '@/backend/orchestration/pull-requests/pr-observation.orchestrator',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@/backend/orchestration/pull-requests/pr-observation.orchestrator')
    >()),
    resetStablePRBackoff: vi.fn(),
  })
);

import { resetStablePRBackoff } from '@/backend/orchestration/pull-requests/pr-observation.orchestrator';
import { reconciliationService } from '@/backend/orchestration/workspace-lifecycle/reconciliation.service';
import {
  initializeWorkspaceWorktree,
  isWorkspaceInitializationPending,
  recoverStaleProvisioningWorkspace,
} from '@/backend/orchestration/workspace-lifecycle/workspace-init.orchestrator';
import {
  githubCLIService,
  prFetchCoordinator,
  prSnapshotService,
  prObservationService,
} from '@/backend/services/github';
import { createLogger } from '@/backend/services/logger.service';
import { periodicTaskService } from '@/backend/services/periodic-task';
import { startupScriptService } from '@/backend/services/run-script';
import {
  acpRuntimeManager,
  chatEventForwarderService,
  sessionDispatchService,
  sessionDataService,
  sessionDomainService,
  sessionLifecycleEventService,
  sessionLifecycleService,
  sessionPromptTurnCompletionService,
  sessionService,
} from '@/backend/services/session';
import { terminalSessionService } from '@/backend/services/terminal';
import {
  getWorkspaceInitPolicy,
  workspaceActivityService,
  workspaceDataService,
  workspaceMaintenanceService,
  workspacePrSnapshotService,
  workspaceQueryService,
  workspaceRunScriptService,
  workspaceSnapshotStore,
  workspaceStateMachine,
} from '@/backend/services/workspace';
import * as backgroundDispatch from './background-action-dispatch.orchestrator';
import { type BridgeServices, configureDomainBridges } from './domain-bridges.orchestrator';
import { createPRMonitoringTestServices } from './testing/pr-monitoring-services.test-support';

const prServices = createPRMonitoringTestServices();

function getBridge<T>(mockFn: (arg: T) => void): T {
  return vi.mocked(mockFn).mock.calls[0]![0];
}

function createBridgeServices(
  overrides: Partial<BridgeServices> = {},
  createWorkspace: WorkspaceLaunchPorts['createWorkspace'] = mockWorkspaceCreationService.create
): BridgeServices {
  const services: BridgeServices = {
    ...prServices,
    chatEventForwarderService,
    doneEntryWriter: { write: vi.fn() },
    sessionDispatchService,
    createLogger,
    getWorkspaceInitPolicy,
    githubCLIService,
    periodicTaskService,
    prFetchCoordinator,
    prSnapshotService,
    isWorkspaceInitializationPending,
    recoverStaleProvisioningWorkspace,
    reconciliationService,
    sessionLifecycleEventService,
    sessionPromptTurnCompletionService,
    sessionPermissionService: { setInterventionObserver: vi.fn() },
    activityLedger: { configure: vi.fn(), noteIntervention: vi.fn() } as never,
    sessionService,
    startupScriptService,
    terminalSessionService,
    workspaceActivityService,
    launchWorkspace: (source) =>
      launchWorkspace(source, {
        createWorkspace,
        createDefaultSession: (input) => services.sessionDataService.createAgentSession(input),
        initializeWorktree: (id, options) => services.initializeWorkspaceWorktree(id, options),
        getMaxSessionsPerWorkspace: vi.fn(),
        resolveProvider: vi.fn(),
        checkCliHealth: vi.fn(),
        getLaunchOptions: vi.fn(),
        logger: services.createLogger('domain-bridges'),
      }),
    workspaceDataService,
    workspaceMaintenanceService,
    workspacePrSnapshotService,
    workspaceQueryService,
    workspaceRunScriptService,
    workspaceSnapshotStore,
    workspaceStateMachine,
    initializeWorkspaceWorktree,
    ...overrides,
  };
  return services;
}

describe('configureDomainBridges', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uses each injected dispatcher for lifecycle and prompt-completion queue requests', async () => {
    const first = { configure: vi.fn(), tryDispatchNextMessage: vi.fn(async () => undefined) };
    const second = { configure: vi.fn(), tryDispatchNextMessage: vi.fn(async () => undefined) };
    configureDomainBridges(createBridgeServices({ sessionDispatchService: first }));
    const firstLifecycle = vi.mocked(sessionLifecycleService.configure).mock.calls.at(-1)?.[0];
    const firstCompletion = vi
      .mocked(sessionPromptTurnCompletionService.setHandler)
      .mock.calls.at(-1)?.[0];
    await firstLifecycle?.messageQueue?.tryDispatchNextMessage('first-session');
    await firstCompletion?.('first-session', true);

    configureDomainBridges(createBridgeServices({ sessionDispatchService: second }));
    const secondLifecycle = vi.mocked(sessionLifecycleService.configure).mock.calls.at(-1)?.[0];
    const secondCompletion = vi
      .mocked(sessionPromptTurnCompletionService.setHandler)
      .mock.calls.at(-1)?.[0];
    await secondLifecycle?.messageQueue?.tryDispatchNextMessage('second-session');
    await secondCompletion?.('second-session', true);
    await firstLifecycle?.messageQueue?.tryDispatchNextMessage('first-after-reconfigure');
    await firstCompletion?.('first-after-reconfigure', true);

    expect(first.configure).toHaveBeenCalledOnce();
    expect(second.configure).toHaveBeenCalledOnce();
    expect(first.tryDispatchNextMessage.mock.calls).toEqual([
      ['first-session'],
      ['first-session', { bypassTurnInProgressBackoff: true }],
      ['first-after-reconfigure'],
      ['first-after-reconfigure', { bypassTurnInProgressBackoff: true }],
    ]);
    expect(second.tryDispatchNextMessage.mock.calls).toEqual([
      ['second-session'],
      ['second-session', { bypassTurnInProgressBackoff: true }],
    ]);
    expect(sessionDispatchService.tryDispatchNextMessage).not.toHaveBeenCalled();
  });

  it('configures the reconciliation bridge', () => {
    configureDomainBridges(createBridgeServices());

    expect(reconciliationService.configure).toHaveBeenCalledTimes(1);
  });

  it('uses the supplied worktree initializer for reconciliation', async () => {
    const injectedInitializer = vi.fn().mockResolvedValue(undefined);
    configureDomainBridges(
      createBridgeServices({ initializeWorkspaceWorktree: injectedInitializer })
    );

    const bridge = getBridge(reconciliationService.configure);
    await bridge.workspace.initializeWorktree('ws-injected', { useExistingBranch: true });

    expect(injectedInitializer).toHaveBeenCalledWith('ws-injected', {
      useExistingBranch: true,
    });
    expect(initializeWorkspaceWorktree).not.toHaveBeenCalled();
  });

  it('configures workspace domain services', () => {
    configureDomainBridges(createBridgeServices());

    expect(workspaceQueryService.configure).toHaveBeenCalledTimes(1);
  });

  it('configures GitHub domain services', () => {
    configureDomainBridges(createBridgeServices());

    expect(prSnapshotService.configure).toHaveBeenCalledTimes(1);
  });

  it('configures session domain services', () => {
    configureDomainBridges(createBridgeServices());

    expect(chatEventForwarderService.configure).toHaveBeenCalledTimes(1);
    expect(sessionDispatchService.configure).toHaveBeenCalledTimes(1);
    expect(sessionService.configure).toHaveBeenCalledTimes(1);
    expect(sessionLifecycleService.configure).toHaveBeenCalledTimes(1);
    expect(sessionPromptTurnCompletionService.setHandler).toHaveBeenCalledTimes(1);
  });

  it('configures run-script domain services', () => {
    configureDomainBridges(createBridgeServices());

    expect(startupScriptService.configure).toHaveBeenCalledTimes(1);
  });

  it('configures periodic task domain services', () => {
    configureDomainBridges(createBridgeServices());

    expect(periodicTaskService.configure).toHaveBeenCalledTimes(1);
  });

  it('configures only the caller-supplied periodic task service', () => {
    const configure = vi.fn();
    const suppliedPeriodicTaskService = new Proxy(periodicTaskService, {
      get(target, property, receiver) {
        return property === 'configure' ? configure : Reflect.get(target, property, receiver);
      },
    });

    configureDomainBridges(
      createBridgeServices({ periodicTaskService: suppliedPeriodicTaskService })
    );

    expect(configure).toHaveBeenCalledTimes(1);
    expect(periodicTaskService.configure).not.toHaveBeenCalled();
  });

  describe('reconciliation bridge delegation', () => {
    it('workspace bridge recovery delegates to recoverStaleProvisioningWorkspace', async () => {
      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(reconciliationService.configure);

      await bridge.workspace.recoverStaleProvisioningWorkspace('ws1', 'timed out');
      expect(recoverStaleProvisioningWorkspace).toHaveBeenCalledWith('ws1', 'timed out');
    });

    it('workspace bridge pending check delegates to isWorkspaceInitializationPending', () => {
      vi.mocked(isWorkspaceInitializationPending).mockReturnValueOnce(true);
      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(reconciliationService.configure);

      expect(bridge.workspace.isInitializationPending('ws1')).toBe(true);
      expect(isWorkspaceInitializationPending).toHaveBeenCalledWith('ws1');
    });

    it('workspace bridge initializeWorktree delegates to initializeWorkspaceWorktree', async () => {
      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(reconciliationService.configure);

      await bridge.workspace.initializeWorktree('ws1', { branchName: 'feature/test' });
      expect(initializeWorkspaceWorktree).toHaveBeenCalledWith('ws1', {
        branchName: 'feature/test',
      });
    });
  });

  describe('workspace bridge delegation', () => {
    it('returns filtered review requests through the configured github bridge', async () => {
      const archived = {
        number: 1,
        title: 'Archived PR',
        url: 'https://github.com/org/repo/pull/1',
        repository: { nameWithOwner: 'org/repo' },
        author: { login: 'author' },
        createdAt: '2026-01-01T00:00:00Z',
        isDraft: false,
        reviewDecision: 'REVIEW_REQUIRED' as const,
        additions: 1,
        deletions: 0,
        changedFiles: 1,
      };
      const live = { ...archived, number: 2, url: 'https://github.com/org/repo/pull/2' };
      const prs = [archived, live];
      vi.mocked(githubCLIService.listReviewRequests).mockResolvedValue(prs);
      vi.mocked(workspaceQueryService.filterReviewRequests).mockResolvedValue([live]);
      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(workspaceQueryService.configure);

      await expect(bridge.github.listReviewRequests()).resolves.toEqual([live]);
      expect(workspaceQueryService.filterReviewRequests).toHaveBeenCalledWith(prs);
    });

    it('searches every repository for the workspace review count', async () => {
      const pr = {
        number: 1,
        title: 'First repository PR',
        url: 'https://github.com/org/repo/pull/1',
        repository: { nameWithOwner: 'org/repo' },
        author: { login: 'author' },
        createdAt: '2026-01-01T00:00:00Z',
        isDraft: false,
        reviewDecision: 'REVIEW_REQUIRED' as const,
        additions: 1,
        deletions: 0,
        changedFiles: 1,
      };
      const otherRepository = {
        ...pr,
        title: 'Second repository PR',
        url: 'https://github.com/other/project/pull/1',
        repository: { nameWithOwner: 'other/project' },
      };
      vi.mocked(githubCLIService.listReviewRequests).mockResolvedValueOnce([pr, otherRepository]);
      vi.mocked(workspaceQueryService.filterReviewRequests).mockImplementationOnce(
        async (prs) => prs
      );
      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(workspaceQueryService.configure);

      await expect(bridge.github.listReviewRequests()).resolves.toEqual([pr, otherRepository]);
      expect(githubCLIService.listReviewRequests).toHaveBeenCalledOnce();
      expect(vi.mocked(githubCLIService.listReviewRequests).mock.calls[0]?.[0]).toBeUndefined();
    });

    it('workspaceQueryService gets github bridge with checkHealth', async () => {
      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(workspaceQueryService.configure);

      await bridge.github.checkHealth();
      expect(githubCLIService.checkHealth).toHaveBeenCalled();
    });

    it('workspaceQueryService gets session bridge with runtime snapshots', () => {
      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(workspaceQueryService.configure);

      bridge.session.getRuntimeSnapshot('s1');
      expect(sessionLifecycleService.getRuntimeSnapshot).toHaveBeenCalledWith('s1');
    });

    it('workspaceQueryService gets prSnapshot bridge with refreshWorkspace', async () => {
      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(workspaceQueryService.configure);

      await bridge.prSnapshot.refreshWorkspace('ws1', { force: false });
      expect(prSnapshotService.refreshWorkspace).toHaveBeenCalledWith('ws1', { force: false });
    });
  });

  describe('periodic task bridge delegation', () => {
    it('creates periodic task workspaces and logs background init failures', async () => {
      const workspace = {
        id: 'ws-periodic',
      } as Awaited<ReturnType<typeof mockWorkspaceCreationService.create>>;
      mockWorkspaceCreationService.create.mockResolvedValue(workspace);
      vi.mocked(sessionDataService.createAgentSession).mockResolvedValue({
        id: 'session-1',
      } as Awaited<ReturnType<typeof sessionDataService.createAgentSession>>);
      vi.mocked(initializeWorkspaceWorktree).mockRejectedValue(new Error('init failed'));

      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(periodicTaskService.configure);

      await expect(
        bridge.timerDispatch.dispatchTimerEvent({
          kind: 'timer_due',
          executionId: 'execution-1',
          projectId: 'project-1',
          name: 'Periodic task run',
          prompt: 'Do the recurring work',
          periodicTaskId: 'periodic-task-1',
        })
      ).resolves.toEqual({ workspaceId: 'ws-periodic' });
      await Promise.resolve();

      expect(mockWorkspaceCreationService.create).toHaveBeenCalledWith({
        type: 'PERIODIC_TASK',
        projectId: 'project-1',
        name: 'Periodic task run',
        periodicTaskId: 'periodic-task-1',
        initialPrompt: 'Do the recurring work',
        ratchetEnabled: true,
      });
      expect(sessionDataService.createAgentSession).toHaveBeenCalledWith({
        workspaceId: 'ws-periodic',
        workflow: 'periodic-task',
        name: 'Agent',
      });
      expect(mockLogger.error).toHaveBeenCalledWith(
        'Failed to initialize workspace for periodic task',
        expect.any(Error),
        { workspaceId: 'ws-periodic' }
      );
    });

    it('adapts the supplied launch result without creating or initializing a second workspace', async () => {
      const dispatch = vi.spyOn(backgroundDispatch, 'dispatchBackgroundAction');
      const launch = vi.fn().mockResolvedValue({
        workspace: { id: 'injected-periodic' },
        defaultSessionId: 'session-injected',
      });
      configureDomainBridges(createBridgeServices({ launchWorkspace: launch }));
      const bridge = getBridge(periodicTaskService.configure);
      await expect(
        bridge.timerDispatch.dispatchTimerEvent({
          kind: 'timer_due',
          executionId: 'execution-1',
          projectId: 'p1',
          name: 'Scheduled name',
          prompt: 'Scheduled prompt',
          periodicTaskId: 'task-1',
        })
      ).resolves.toEqual({ workspaceId: 'injected-periodic' });
      expect(launch).toHaveBeenCalledExactlyOnceWith({
        type: 'PERIODIC_TASK',
        projectId: 'p1',
        name: 'Scheduled name',
        initialPrompt: 'Scheduled prompt',
        periodicTaskId: 'task-1',
        ratchetEnabled: true,
      });
      expect(dispatch).toHaveBeenCalledExactlyOnceWith(
        {
          target: 'new_workspace',
          event: {
            kind: 'timer_due',
            executionId: 'execution-1',
            projectId: 'p1',
            name: 'Scheduled name',
            prompt: 'Scheduled prompt',
            periodicTaskId: 'task-1',
          },
        },
        { launchWorkspace: launch }
      );
      expect(mockWorkspaceCreationService.create).not.toHaveBeenCalled();
      expect(sessionDataService.createAgentSession).not.toHaveBeenCalled();
      expect(initializeWorkspaceWorktree).not.toHaveBeenCalled();
    });

    it('propagates required-session failure without starting background initialization', async () => {
      mockWorkspaceCreationService.create.mockResolvedValue({ id: 'retained-periodic' });
      const failure = new Error('required session failed');
      vi.mocked(sessionDataService.createAgentSession).mockRejectedValueOnce(failure);
      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(periodicTaskService.configure);
      await expect(
        bridge.timerDispatch.dispatchTimerEvent({
          kind: 'timer_due',
          executionId: 'execution-1',
          projectId: 'p1',
          name: 'Scheduled name',
          prompt: 'Scheduled prompt',
          periodicTaskId: 'task-1',
        })
      ).rejects.toBe(failure);
      expect(mockWorkspaceCreationService.create).toHaveBeenCalledOnce();
      expect(initializeWorkspaceWorktree).not.toHaveBeenCalled();
    });

    it('launches periodic tasks through overridden creation, session and initialization capabilities', async () => {
      const events: string[] = [];
      mockWorkspaceCreationService.create.mockResolvedValue({ id: 'global-workspace' });
      vi.mocked(sessionDataService.createAgentSession).mockResolvedValue({
        id: 'global-session',
      } as Awaited<ReturnType<typeof sessionDataService.createAgentSession>>);
      vi.mocked(initializeWorkspaceWorktree).mockResolvedValue(undefined);
      const createWorkspace = vi.fn(() => {
        events.push('workspace');
        return Promise.resolve({ id: 'overridden-workspace' } as Awaited<
          ReturnType<BridgeServices['launchWorkspace']>
        >['workspace']);
      });
      const createAgentSession = vi.fn(() => {
        events.push('session');
        return Promise.resolve({ id: 'overridden-session' } as Awaited<
          ReturnType<typeof sessionDataService.createAgentSession>
        >);
      });
      const initialize = vi.fn(() => {
        events.push('initialize');
        return Promise.resolve();
      });
      const overriddenSessionData = new Proxy(sessionDataService, {
        get(target, property, receiver) {
          return property === 'createAgentSession'
            ? createAgentSession
            : Reflect.get(target, property, receiver);
        },
      });
      configureDomainBridges(
        createBridgeServices(
          {
            sessionDataService: overriddenSessionData,
            initializeWorkspaceWorktree: initialize,
          },
          createWorkspace
        )
      );
      const bridge = getBridge(periodicTaskService.configure);
      const input = {
        kind: 'timer_due' as const,
        executionId: 'execution-override',
        projectId: 'p1',
        name: 'Overridden task',
        prompt: 'Run scheduled work',
        periodicTaskId: 'task-override',
      };
      await expect(bridge.timerDispatch.dispatchTimerEvent(input)).resolves.toEqual({
        workspaceId: 'overridden-workspace',
      });
      expect(events).toEqual(['workspace', 'session', 'initialize']);
      expect(createWorkspace).toHaveBeenCalledExactlyOnceWith({
        type: 'PERIODIC_TASK',
        projectId: 'p1',
        name: 'Overridden task',
        initialPrompt: 'Run scheduled work',
        periodicTaskId: 'task-override',
        ratchetEnabled: true,
      });
      expect(createAgentSession).toHaveBeenCalledExactlyOnceWith({
        workspaceId: 'overridden-workspace',
        workflow: 'periodic-task',
        name: 'Agent',
      });
      expect(initialize).toHaveBeenCalledExactlyOnceWith('overridden-workspace', undefined);
      expect(mockWorkspaceCreationService.create).not.toHaveBeenCalled();
      expect(sessionDataService.createAgentSession).not.toHaveBeenCalled();
      expect(initializeWorkspaceWorktree).not.toHaveBeenCalled();
    });

    it('includes agent working state in periodic task workspace status', async () => {
      vi.mocked(workspaceDataService.findStatusSnapshot).mockResolvedValue({
        status: 'READY',
        prUrl: null,
        prNumber: null,
        initCompletedAt: new Date('2026-05-20T12:00:00Z'),
      } as Awaited<ReturnType<typeof workspaceDataService.findStatusSnapshot>>);
      vi.mocked(sessionDataService.findAgentSessionsByWorkspaceId).mockResolvedValue([
        { id: 'session-1' },
        { id: 'session-2' },
      ] as Awaited<ReturnType<typeof sessionDataService.findAgentSessionsByWorkspaceId>>);
      vi.mocked(acpRuntimeManager.isAnySessionWorking).mockReturnValue(true);

      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(periodicTaskService.configure);

      await expect(bridge.status.getWorkspaceStatus('ws-periodic')).resolves.toEqual({
        status: 'READY',
        prUrl: null,
        prNumber: null,
        isAgentWorking: true,
        initCompletedAt: new Date('2026-05-20T12:00:00Z'),
        sessionFailureMessage: null,
        hasLaunchedSession: false,
      });
      expect(acpRuntimeManager.isAnySessionWorking).toHaveBeenCalledWith([
        'session-1',
        'session-2',
      ]);
    });

    it('treats queued periodic task session messages as active agent work', async () => {
      vi.mocked(workspaceDataService.findStatusSnapshot).mockResolvedValue({
        status: 'READY',
        prUrl: null,
        prNumber: null,
        initCompletedAt: new Date('2026-05-20T12:00:00Z'),
      } as Awaited<ReturnType<typeof workspaceDataService.findStatusSnapshot>>);
      vi.mocked(sessionDataService.findAgentSessionsByWorkspaceId).mockResolvedValue([
        { id: 'session-1' },
        { id: 'session-2' },
      ] as Awaited<ReturnType<typeof sessionDataService.findAgentSessionsByWorkspaceId>>);
      vi.mocked(acpRuntimeManager.isAnySessionWorking).mockReturnValue(false);
      vi.mocked(acpRuntimeManager.isSessionRunning).mockReturnValue(true);
      vi.mocked(sessionDomainService.getQueueLength).mockReturnValueOnce(0).mockReturnValueOnce(1);

      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(periodicTaskService.configure);

      await expect(bridge.status.getWorkspaceStatus('ws-periodic')).resolves.toEqual({
        status: 'READY',
        prUrl: null,
        prNumber: null,
        isAgentWorking: true,
        initCompletedAt: new Date('2026-05-20T12:00:00Z'),
        sessionFailureMessage: null,
        hasLaunchedSession: false,
      });
      expect(sessionDomainService.getQueueLength).toHaveBeenCalledWith('session-1');
      expect(sessionDomainService.getQueueLength).toHaveBeenCalledWith('session-2');
    });

    it('reports the latest provider session failure in periodic task workspace status', async () => {
      vi.mocked(workspaceDataService.findStatusSnapshot).mockResolvedValue({
        status: 'READY',
        prUrl: null,
        prNumber: null,
        initCompletedAt: new Date('2026-05-20T12:00:00Z'),
      } as Awaited<ReturnType<typeof workspaceDataService.findStatusSnapshot>>);
      vi.mocked(sessionDataService.findAgentSessionsByWorkspaceId).mockResolvedValue([
        { id: 'session-1', providerSessionId: null },
        { id: 'session-2', providerSessionId: 'provider-session-2' },
      ] as Awaited<ReturnType<typeof sessionDataService.findAgentSessionsByWorkspaceId>>);
      vi.mocked(acpRuntimeManager.isAnySessionWorking).mockReturnValue(false);
      vi.mocked(acpRuntimeManager.isSessionRunning).mockReturnValue(false);
      vi.mocked(sessionLifecycleEventService.findLatestSessionFailure).mockResolvedValueOnce({
        message: 'Claude returned an error: overloaded',
        createdAt: new Date('2026-05-20T12:05:00Z'),
      });

      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(periodicTaskService.configure);

      await expect(bridge.status.getWorkspaceStatus('ws-periodic')).resolves.toMatchObject({
        isAgentWorking: false,
        sessionFailureMessage: 'Claude returned an error: overloaded',
        hasLaunchedSession: true,
      });
      expect(sessionLifecycleEventService.findLatestSessionFailure).toHaveBeenCalledWith(
        'ws-periodic'
      );
    });

    it('does not read queued messages for stopped periodic task sessions', async () => {
      vi.mocked(workspaceDataService.findStatusSnapshot).mockResolvedValue({
        status: 'READY',
        prUrl: null,
        prNumber: null,
        initCompletedAt: new Date('2026-05-20T12:00:00Z'),
      } as Awaited<ReturnType<typeof workspaceDataService.findStatusSnapshot>>);
      vi.mocked(sessionDataService.findAgentSessionsByWorkspaceId).mockResolvedValue([
        { id: 'session-1' },
      ] as Awaited<ReturnType<typeof sessionDataService.findAgentSessionsByWorkspaceId>>);
      vi.mocked(acpRuntimeManager.isAnySessionWorking).mockReturnValue(false);
      vi.mocked(acpRuntimeManager.isSessionRunning).mockReturnValue(false);

      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(periodicTaskService.configure);

      await expect(bridge.status.getWorkspaceStatus('ws-periodic')).resolves.toMatchObject({
        isAgentWorking: false,
      });
      expect(acpRuntimeManager.isSessionRunning).toHaveBeenCalledWith('session-1');
      expect(sessionDomainService.getQueueLength).not.toHaveBeenCalled();
    });
  });

  describe('session bridge delegation', () => {
    it('chatEventForwarder workspace bridge delegates markSessionRunning', () => {
      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(chatEventForwarderService.configure);

      bridge.workspace.markSessionRunning('ws1', 's1');
      expect(workspaceActivityService.markSessionRunning).toHaveBeenCalledWith('ws1', 's1');
    });

    it('chatEventForwarder workspace bridge delegates markSessionIdle', () => {
      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(chatEventForwarderService.configure);

      bridge.workspace.markSessionIdle('ws1', 's1', 12);
      expect(workspaceActivityService.markSessionIdle).toHaveBeenCalledWith('ws1', 's1', 12);
      expect(prServices.workspacePRMonitoringService.get).toHaveBeenCalledWith('ws1');
    });

    it('chatEventForwarder workspace bridge delegates on', () => {
      const handler = vi.fn();
      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(chatEventForwarderService.configure);

      bridge.workspace.on('request_notification', handler);
      expect(workspaceActivityService.on).toHaveBeenCalledWith('request_notification', handler);
    });

    it('dispatcher initPolicy bridge delegates getWorkspaceInitPolicy', () => {
      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(sessionDispatchService.configure);

      bridge.initPolicy.getWorkspaceInitPolicy({ status: 'READY' });
      expect(getWorkspaceInitPolicy).toHaveBeenCalledWith({ status: 'READY' });
    });

    it('sessionService workspace bridge delegates markSessionRunning', () => {
      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(sessionService.configure);

      bridge.workspace.markSessionRunning('ws1', 's1');
      expect(workspaceActivityService.markSessionRunning).toHaveBeenCalledWith('ws1', 's1');
    });

    it('sessionService workspace bridge delegates markSessionIdle', () => {
      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(sessionService.configure);

      bridge.workspace.markSessionIdle('ws1', 's1', 12);
      expect(workspaceActivityService.markSessionIdle).toHaveBeenCalledWith('ws1', 's1', 12);
      expect(prServices.workspacePRMonitoringService.get).toHaveBeenCalledWith('ws1');
    });

    it.each([
      ['chatEventForwarder', chatEventForwarderService.configure],
      ['sessionService', sessionService.configure],
    ] as const)(
      '%s session transitions return the workspace PRs to the normal observation cadence',
      (_name, configure) => {
        configureDomainBridges(createBridgeServices());
        const bridge = getBridge(configure as (arg: unknown) => void) as {
          workspace: {
            markSessionRunning(workspaceId: string, sessionId: string): number;
            markSessionIdle(workspaceId: string, sessionId: string, generation?: number): void;
          };
        };
        vi.mocked(resetStablePRBackoff).mockClear();
        vi.mocked(workspaceActivityService.markSessionRunning).mockReturnValueOnce(5);

        expect(bridge.workspace.markSessionRunning('ws1', 's1')).toBe(5);
        bridge.workspace.markSessionIdle('ws2', 's1', 12);
        expect(vi.mocked(resetStablePRBackoff).mock.calls.map((call) => call[1])).toEqual([
          'ws1',
          'ws2',
        ]);
        // Every entry point resets the same observation cache scope.
        const [running, idle] = vi.mocked(resetStablePRBackoff).mock.calls;
        expect(running?.[0].cacheScope).toBe(idle?.[0].cacheScope);
      }
    );

    it('session lifecycle message queue bridge delegates pending dispatch to the dispatcher', async () => {
      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(sessionLifecycleService.configure);

      await bridge.messageQueue?.tryDispatchNextMessage('s1');
      expect(sessionDispatchService.tryDispatchNextMessage).toHaveBeenCalledWith('s1');
    });

    it('session lifecycle archive bridge restores widget rows before a chat is archived', async () => {
      const widgetSpike = { hydrate: vi.fn(async () => undefined) };
      configureDomainBridges(createBridgeServices({ widgetSpike }));
      const bridge = getBridge(sessionLifecycleService.configure);

      expect(bridge.archiveTranscript).toBeDefined();
      await bridge.archiveTranscript?.hydrate('s1');
      expect(widgetSpike.hydrate).toHaveBeenCalledExactlyOnceWith('s1');
    });

    it('session lifecycle archive bridge does nothing without the widget prototype', async () => {
      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(sessionLifecycleService.configure);

      expect(bridge.archiveTranscript).toBeDefined();
      await expect(bridge.archiveTranscript?.hydrate('s1')).resolves.toBeUndefined();
    });

    it('prompt completion dispatches both sessions and schedules metadata for a completed turn', async () => {
      const workspaceMetadata = { schedule: vi.fn(), start: vi.fn(), stop: vi.fn() };
      configureDomainBridges(createBridgeServices({ workspaceMetadata }));
      const onPromptTurnComplete = vi.mocked(sessionPromptTurnCompletionService.setHandler).mock
        .calls[0]?.[0];

      expect(onPromptTurnComplete).toBeTypeOf('function');
      await onPromptTurnComplete?.('s1', false);
      expect(workspaceMetadata.schedule).not.toHaveBeenCalled();
      vi.mocked(sessionDomainService.getTranscriptSnapshot)
        .mockReturnValueOnce([
          {
            id: 'u',
            source: 'user',
            text: 'Audit this',
            order: 1,
            timestamp: '2026-12-14T15:01:00Z',
          },
        ])
        .mockReturnValueOnce([
          {
            id: 'p',
            source: 'agent',
            message: { type: 'pr_update', text: 'Merged' },
            order: 2,
            timestamp: '2026-12-14T15:02:00Z',
          },
        ]);
      await onPromptTurnComplete?.('s2', true);
      await onPromptTurnComplete?.('pr', true);
      vi.mocked(sessionDomainService.getTranscriptSnapshot).mockReturnValueOnce([
        {
          id: 'workspace-notification-1',
          source: 'user',
          text: 'New status',
          order: 3,
          timestamp: '2026-12-14T15:03:00Z',
        },
      ]);
      await onPromptTurnComplete?.('notification', true);
      expect(workspaceMetadata.schedule).toHaveBeenCalledExactlyOnceWith('s2');
      for (const id of ['s1', 's2', 'pr', 'notification']) {
        expect(sessionDispatchService.tryDispatchNextMessage).toHaveBeenCalledWith(id, {
          bypassTurnInProgressBackoff: true,
        });
      }
    });
  });

  describe('run-script bridge delegation', () => {
    it('startupScript workspace bridge delegates markReady', async () => {
      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(startupScriptService.configure);

      await bridge.workspace.markReady('ws1');
      expect(workspaceStateMachine.markReady).toHaveBeenCalledWith('ws1');
    });

    it('startupScript workspace bridge delegates markFailed', async () => {
      configureDomainBridges(createBridgeServices());
      const bridge = getBridge(startupScriptService.configure);

      await bridge.workspace.markFailed('ws1', 'script error');
      expect(workspaceStateMachine.markFailed).toHaveBeenCalledWith('ws1', 'script error');
    });
  });

  describe('idempotency', () => {
    it('can be called multiple times without error', () => {
      configureDomainBridges(createBridgeServices());
      configureDomainBridges(createBridgeServices());

      expect(reconciliationService.configure).toHaveBeenCalledTimes(2);
      expect(workspaceQueryService.configure).toHaveBeenCalledTimes(2);
    });
  });
});

it('wires PR monitoring through the injected graph rather than global instances', async () => {
  const observer = { ...prObservationService, configure: vi.fn() };
  const background = {
    ...prServices.sessionBackgroundDeliveryService,
    configure: vi.fn(),
  };
  const settings = {
    ...prServices.userSettingsService,
    get: vi.fn(async () => ({ ratchetReviewTriggerMode: 'all' })),
  };
  configureDomainBridges(
    createBridgeServices({
      prObservationService: observer as unknown as BridgeServices['prObservationService'],
      sessionBackgroundDeliveryService:
        background as unknown as BridgeServices['sessionBackgroundDeliveryService'],
      userSettingsService: settings as unknown as BridgeServices['userSettingsService'],
    })
  );
  expect(background.configure).toHaveBeenCalledOnce();
  await getBridge(observer.configure).readPolicy();
  expect(settings.get).toHaveBeenCalledOnce();
});
