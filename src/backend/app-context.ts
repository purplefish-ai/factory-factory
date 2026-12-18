import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { createChiefOfStaffMcpGrants } from '@/backend/lib/chief-of-staff-mcp-grant';
import { canInferTurnAction } from '@/backend/lib/session-summaries';
import type { createWorkspacePrMcpGrants } from '@/backend/lib/workspace-pr-mcp-grant';
import { createAgentAuthoring } from '@/backend/orchestration/agents/agent-authoring.orchestrator';
import { createAgentManagement } from '@/backend/orchestration/agents/agent-management.orchestrator';
import { createAgentRuntime } from '@/backend/orchestration/agents/agent-runtime.orchestrator';
import { createSlackFollowupDispatch } from '@/backend/orchestration/agents/slack-followup-dispatch.orchestrator';
import { createSlackFollowupRouting } from '@/backend/orchestration/agents/slack-followup-routing.orchestrator';
import {
  createSlackThreadActions,
  createSlackThreadBindingReader,
} from '@/backend/orchestration/agents/slack-thread.orchestrator';
import { createWidgetSpike } from '@/backend/orchestration/agents/widget-spike.orchestrator';
import {
  chiefOfStaffRepositoryParent,
  ensureChiefOfStaffProject,
} from '@/backend/orchestration/chief-of-staff/chief-of-staff-project.orchestrator';
import { dataBackupService } from '@/backend/orchestration/data-backup/data-backup.service';
import { bindIssueMonitoringSession } from '@/backend/orchestration/pull-requests/pr-monitoring.orchestrator';
import { createRatchetService } from '@/backend/orchestration/pull-requests/ratchet-dependencies';
import { listVisibleReviewRequests } from '@/backend/orchestration/pull-requests/review-requests.orchestrator';
import { schedulerService } from '@/backend/orchestration/pull-requests/scheduler.service';
import { createWorkspacePrRecovery } from '@/backend/orchestration/pull-requests/workspace-pr-recovery';
import { createDoneEntryWriter } from '@/backend/orchestration/snapshots/done-entry-persistence.orchestrator';
import {
  createEventCollectorOrchestrator,
  type EventCollectorOrchestrator,
} from '@/backend/orchestration/snapshots/event-collector.orchestrator';
import { SnapshotReconciliationService } from '@/backend/orchestration/snapshots/snapshot-reconciliation.orchestrator';
import { IdleSessionSuspension } from '@/backend/orchestration/workspace-lifecycle/idle-session-suspension.orchestrator';
import { reconciliationService } from '@/backend/orchestration/workspace-lifecycle/reconciliation.service';
import { WorkspaceArchiveRecovery } from '@/backend/orchestration/workspace-lifecycle/workspace-archive-recovery.orchestrator';
import {
  archiveWorkspace,
  cleanupWorkspaceRuntimeResources,
  withArchiveExcluded,
} from '@/backend/orchestration/workspace-lifecycle/workspace-archive.orchestrator';
import {
  createChildWorkspace,
  fireLifecycleNotification,
  persistChildNotification,
  persistParentNotification,
} from '@/backend/orchestration/workspace-lifecycle/workspace-children.orchestrator';
import { createHumanPrompts } from '@/backend/orchestration/workspace-lifecycle/workspace-follow-up.orchestrator';
import { executeStartupScriptPipeline } from '@/backend/orchestration/workspace-lifecycle/workspace-init-script-pipeline';
import {
  initializeWorkspaceWorktree,
  enqueueWorkspaceInitializationTask,
  expectWorkspaceSlotRequest,
  getWorkspaceInitQueuePosition,
  isWorkspaceInitializationPending,
  recoverStaleProvisioningWorkspace,
  retryQueuedDispatchAfterWorkspaceReady,
  workspaceInitQueue,
} from '@/backend/orchestration/workspace-lifecycle/workspace-init.orchestrator';
import { launchWorkspace } from '@/backend/orchestration/workspace-lifecycle/workspace-launch.orchestrator';
import { WorkspaceMetadataOrchestrator } from '@/backend/orchestration/workspace-lifecycle/workspace-metadata.orchestrator';
import {
  deliverWorkspaceNotification,
  recoverWorkspaceMail,
} from '@/backend/orchestration/workspace-lifecycle/workspace-notification-delivery.orchestrator';
import { createWorkspaceRename } from '@/backend/orchestration/workspace-lifecycle/workspace-rename.orchestrator';
import {
  captureWorkspaceRetryGuard,
  readWorkspaceRetryAvailability,
} from '@/backend/orchestration/workspace-lifecycle/workspace-retry-authority';
import { createShutdownPlan, runShutdownPlan } from './application-shutdown';
import { prisma } from './db';
import { registerInterceptors, startInterceptors, stopInterceptors } from './interceptors';
import { ChatImageStore } from './lib/chat-image-store';
import { getChildReviewRunner } from './orchestration/adversarial-review-batch.wiring';
import { triggerAdversarialReview } from './orchestration/adversarial-review.orchestrator';
import {
  ApplicationUpdateService,
  createProcessUpdateSupervisor,
} from './orchestration/application-update.service';
import { cliHealthService } from './orchestration/cli-health.service';
import {
  type BridgeServices,
  configureDomainBridges,
} from './orchestration/domain-bridges.orchestrator';
import { searchGitHubIssues } from './orchestration/github-issue-search.orchestrator';
import { getHostLoadBreakdown } from './orchestration/host-load-breakdown.orchestrator';
import { getWorkspaceLinearContext } from './orchestration/linear-config.helper';
import {
  checkNewProjectGithubName,
  createNewProject,
  describeNewProject,
  type NewProjectPorts,
  normalizeNewProjectDirectory,
  publishProjectToGithub,
} from './orchestration/new-project.orchestrator';
import { updateProjectSettings } from './orchestration/project-settings.orchestrator';
import { getQuickAction, listQuickActions } from './prompts/quick-actions';
import { ActivityLedgerService } from './services/activity';
import { agentManagementService, type AgentManagementService } from './services/agent-definition';
import {
  agentProposalService,
  agentSlackThreadBinding,
  createSlackFollowupInbox,
  slackConnectionService,
  slackDeliveryService,
  type SlackFollowupInbox,
} from './services/agent-definition';
import { applicationReleaseService } from './services/application-update';
import { applicationUpdateAdmission } from './services/application-update-admission.service';
import { codexAccountService } from './services/codex-accounts';
import { configService } from './services/config.service';
import { cryptoService } from './services/crypto.service';
import { decisionLogService } from './services/decision-log';
import {
  checkGithubAuth,
  createGithubRepository,
  githubCLIService,
  prFetchCoordinator,
  prSnapshotService,
  prObservationService,
} from './services/github';
import { type HostMetricsService, hostMetricsService } from './services/host-metrics';
import { jobRunner } from './services/job-runner.service';
import { linearClientService, linearStateSyncService } from './services/linear';
import { cleanupOldLogFiles, createLogger, getLogFilePath } from './services/logger.service';
import { periodicTaskService } from './services/periodic-task';
import { type PortShareService, portShareService } from './services/port-share';
import { findAvailablePort } from './services/port.service';
import {
  createRunScriptService,
  FactoryConfigService,
  type RunScriptService,
  runScriptConfigPersistenceService,
  runScriptStateMachine,
  startupScriptService,
} from './services/run-script';
import { createMetadataSearchService } from './services/search';
import {
  type ServerInstanceService,
  serverInstanceService,
} from './services/server-instance.service';
import {
  type AcpTraceLogger,
  acpRuntimeManager,
  acpTraceLogger,
  chatEventForwarderService,
  createSessionLoadService,
  createSessionDataService,
  createSessionProviderResolverService,
  sessionCommandFactories,
  sessionConfigService,
  sessionPermissionService,
  sessionDispatchService,
  claudeAccountService,
  claudeModelCatalogService,
  codexModelCatalogService,
  providerUsageService,
  readReadyBackgroundPromptRuntime,
  type SessionFileLogger,
  sessionBackgroundDeliveryService,
  findPRDeliveryReceipt,
  sessionDomainService,
  sessionEventBus,
  sessionFileLogger,
  type SessionIdleActivity,
  sessionIdleActivity,
  sessionLifecycleEventService,
  sessionLifecycleService,
  sessionPromptTurnCompletionService,
  type sessionProviderResolverService,
  sessionRepository,
  sessionService,
  voiceNarrationService,
  generateWorkspaceMetadata,
  classifyAgentEvent,
  sessionInterceptorBridge,
  projectQueue,
} from './services/session';
import { settingsHealthService, userSettingsService } from './services/settings';
import { terminalService, terminalSessionService } from './services/terminal';
import {
  archivedBranchCleanupService,
  archivedRefCleanupService,
  computePendingRequestType,
  getWorkspaceInitPolicy,
  gitCloneService,
  gitOpsService,
  createNewRepositoryService,
  orphanedWorktreeService,
  projectManagementService,
  resolveRealPath,
  slugFromName,
  WorkspaceCreationService,
  workspaceActivityService,
  workspaceDataService,
  workspaceMaintenanceService,
  workspaceNotificationService,
  workspacePrSnapshotService,
  workspacePRMonitoringService,
  workspaceQueryService,
  workspaceRelationshipsService,
  workspaceRunScriptService,
  workspaceSnapshotStore,
  workspaceStateMachine,
  worktreeLifecycleService,
  worktreeTrashReclaimer,
} from './services/workspace';
import { workspaceGitStateService } from './services/workspace-git-state.service';
import { configureWorkspaceMcpGrants } from './workspace-mcp-grants';

export type ApplicationServices = BridgeServices & {
  sessionInterceptorBridge: typeof sessionInterceptorBridge;
  workspacePrRecovery: ReturnType<typeof createWorkspacePrRecovery>;
  workspaceInitQueue: typeof workspaceInitQueue;
  getWorkspaceInitQueuePosition: typeof getWorkspaceInitQueuePosition;
  expectWorkspaceSlotRequest: typeof expectWorkspaceSlotRequest;
  applicationUpdateAdmission: Pick<typeof applicationUpdateAdmission, 'run' | 'assertOpen'>;
  applicationUpdateService: Pick<
    ApplicationUpdateService,
    'start' | 'stop' | 'checkUpdates' | 'requestUpdate' | 'cancelUpdate'
  >;
  /**
   * `drain()` is for tests and diagnostics: never await it on a request path,
   * because it waits on every in-flight launch.
   */
  agentRuntime: ReturnType<typeof createAgentRuntime>;
  classifyAgentEvent: typeof classifyAgentEvent;
  agentAuthoring: ReturnType<typeof createAgentAuthoring>;
  agentManagement: ReturnType<typeof createAgentManagement>;
  agentManagementService: AgentManagementService;
  listVisibleReviewRequests: (
    repository?: string,
    options?: { forceRefresh?: boolean }
  ) => ReturnType<typeof listVisibleReviewRequests>;
  sessionDispatchService: Pick<
    typeof sessionDispatchService,
    | 'configure'
    | 'tryDispatchNextMessage'
    | 'setManualDispatchResume'
    | 'shutdown'
    | 'steerQueuedMessage'
    | 'steerWorkspaceMailSignal'
  >;
  acpRuntimeManager: typeof acpRuntimeManager;
  acpTraceLogger: AcpTraceLogger;
  sessionLoadService: ReturnType<typeof createSessionLoadService>;
  sessionCommandFactories: typeof sessionCommandFactories;
  sessionConfigService: typeof sessionConfigService;
  sessionPermissionService: typeof sessionPermissionService;
  /** Images the chat transport sent as references, for the chat image endpoint. */
  chatImageStore: ChatImageStore;
  checkGithubAuth: typeof checkGithubAuth;
  cliHealthService: typeof cliHealthService;
  configService: typeof configService;
  codexAccountService: typeof codexAccountService;
  claudeAccountService: typeof claudeAccountService;
  cryptoService: typeof cryptoService;
  slackConnectionService: typeof slackConnectionService;
  slackDeliveryService: typeof slackDeliveryService;
  slackFollowupInbox: SlackFollowupInbox;
  slackFollowupRouting: ReturnType<typeof createSlackFollowupRouting>;
  slackFollowupDispatch: { run(signal: AbortSignal): Promise<void>; drain(): Promise<void> };
  doneEntryWriter: ReturnType<typeof createDoneEntryWriter>;
  agentSlackThreadBinding: typeof agentSlackThreadBinding;
  slackThreadBindingReader: ReturnType<typeof createSlackThreadBindingReader>;
  slackThread: ReturnType<typeof createSlackThreadActions>;
  workspacePrMcpGrants?: ReturnType<typeof createWorkspacePrMcpGrants>;
  chiefOfStaffMcpGrants?: ReturnType<typeof createChiefOfStaffMcpGrants>;
  widgetSpike?: Omit<ReturnType<typeof createWidgetSpike>, 'dispose'> & { dispose?(): void };
  agentProposalService: typeof agentProposalService;
  createLogger: typeof createLogger;
  dataBackupService: typeof dataBackupService;
  decisionLogQueryService: typeof decisionLogService;
  metadataSearchService: ReturnType<typeof createMetadataSearchService>;
  searchGitHubIssues: (
    input: Parameters<typeof searchGitHubIssues>[0]
  ) => ReturnType<typeof searchGitHubIssues>;
  getHostLoadBreakdown: () => ReturnType<typeof getHostLoadBreakdown>;
  executeStartupScriptPipeline: typeof executeStartupScriptPipeline;
  claudeModelCatalogService: Pick<typeof claudeModelCatalogService, 'getModels' | 'stop'>;
  codexModelCatalogService: Pick<typeof codexModelCatalogService, 'getModels' | 'stop'>;
  providerUsageService: Pick<typeof providerUsageService, 'getUsage'>;
  factoryConfigService: Pick<typeof FactoryConfigService, 'readConfig'>;
  findAvailablePort: typeof findAvailablePort;
  gitCloneService: typeof gitCloneService;
  gitOpsService: typeof gitOpsService;
  getLogFilePath: typeof getLogFilePath;
  cleanupOldLogFiles: typeof cleanupOldLogFiles;
  getQuickAction: typeof getQuickAction;
  getWorkspaceLinearContext: typeof getWorkspaceLinearContext;
  settingsHealthService: typeof settingsHealthService;
  initializeWorkspaceWorktree: typeof initializeWorkspaceWorktree;
  enqueueWorkspaceInitializationTask: typeof enqueueWorkspaceInitializationTask;
  captureWorkspaceRetryGuard: typeof captureWorkspaceRetryGuard;
  readWorkspaceRetryAvailability: typeof readWorkspaceRetryAvailability;
  linearClientService: typeof linearClientService;
  linearStateSyncService: typeof linearStateSyncService;
  listQuickActions: typeof listQuickActions;
  projectManagementService: typeof projectManagementService;
  updateProjectSettings: (
    input: Parameters<typeof updateProjectSettings>[0]
  ) => ReturnType<typeof updateProjectSettings>;
  newProject: {
    create: (input: Parameters<typeof createNewProject>[0]) => ReturnType<typeof createNewProject>;
    describe: (
      input: Parameters<typeof describeNewProject>[0]
    ) => ReturnType<typeof describeNewProject>;
    checkGithubName: (name: string) => ReturnType<typeof checkNewProjectGithubName>;
    publishToGithub: (
      input: Parameters<typeof publishProjectToGithub>[0]
    ) => ReturnType<typeof publishProjectToGithub>;
    normalizeDirectory: (value: string) => string;
  };
  portShareService: PortShareService;
  hostMetricsService: HostMetricsService;
  runScriptConfigPersistenceService: typeof runScriptConfigPersistenceService;
  runScriptService: RunScriptService;
  runScriptStateMachine: typeof runScriptStateMachine;
  schedulerService: typeof schedulerService;
  serverInstanceService: ServerInstanceService;
  sessionEventBus: typeof sessionEventBus;
  sessionFileLogger: SessionFileLogger;
  sessionIdleActivity: Pick<
    SessionIdleActivity,
    'checkLiveSessions' | 'checkSession' | 'isQuiescentNow'
  >;
  sessionLifecycleEventService: typeof sessionLifecycleEventService;
  sessionLifecycleService: typeof sessionLifecycleService;
  sessionProviderResolverService: typeof sessionProviderResolverService;
  sessionPromptTurnCompletionService: typeof sessionPromptTurnCompletionService;
  sessionRepository: typeof sessionRepository;
  terminalService: typeof terminalService;
  userSettingsQueryService: typeof userSettingsService;
  voiceNarrationService: typeof voiceNarrationService;
  workspaceDataService: typeof workspaceDataService;
  workspaceGitStateService: typeof workspaceGitStateService;
  workspaceNotificationService: typeof workspaceNotificationService;
  workspaceRelationshipsService: typeof workspaceRelationshipsService;
  worktreeLifecycleService: typeof worktreeLifecycleService;
  orphanedWorktreeService: typeof orphanedWorktreeService;
  archivedBranchCleanupService: typeof archivedBranchCleanupService;
  archivedRefCleanupService: typeof archivedRefCleanupService;
  worktreeTrashReclaimer: typeof worktreeTrashReclaimer;
  computePendingRequestType: typeof computePendingRequestType;
  triggerAdversarialReview: typeof triggerAdversarialReview;
  childReviews: ReturnType<typeof getChildReviewRunner>;
  archiveWorkspace: typeof archiveWorkspace;
  cleanupWorkspaceRuntimeResources: typeof cleanupWorkspaceRuntimeResources;
  withArchiveExcluded: typeof withArchiveExcluded;
  cleanupWorkspaceScopedCaches(workspaceId: string): void;
  createChildWorkspace: (input: Parameters<typeof createChildWorkspace>[0]) => Promise<string>;
  ensureChiefOfStaffProject: () => ReturnType<typeof ensureChiefOfStaffProject>;
  drainChiefOfStaffSeeding: () => Promise<void>;
  deliverWorkspaceNotification: typeof deliverWorkspaceNotification;
  recoverWorkspaceMail: (workspaceId: string) => ReturnType<typeof recoverWorkspaceMail>;
  workspaceCreationService: WorkspaceCreationService;
  createWorkspaceCreationService: (
    dependencies: ConstructorParameters<typeof WorkspaceCreationService>[0]
  ) => Pick<WorkspaceCreationService, 'create'>;
  launchWorkspace: (
    source: Parameters<typeof launchWorkspace>[0]
  ) => ReturnType<typeof launchWorkspace>;
  renameWorkspace: ReturnType<typeof createWorkspaceRename>['rename'];
  humanPrompts: ReturnType<typeof createHumanPrompts>;
  fireLifecycleNotification: typeof fireLifecycleNotification;
  persistChildNotification: typeof persistChildNotification;
  persistParentNotification: typeof persistParentNotification;
  retryQueuedDispatchAfterWorkspaceReady: typeof retryQueuedDispatchAfterWorkspaceReady;
};

export type AppServices = ApplicationServices;
export type AppConfig = ReturnType<typeof configService.getSystemConfig>;

export type ApplicationLifecycle = {
  database: typeof prisma;
  jobs: Pick<typeof jobRunner, 'stopAll'>;
  interceptors: {
    register: typeof registerInterceptors;
    start: typeof startInterceptors;
    stop: typeof stopInterceptors;
  };
  wireDomainBridges: typeof configureDomainBridges;
  eventCollector: EventCollectorOrchestrator;
  snapshotReconciliation: SnapshotReconciliationService;
  archiveRecovery: Pick<WorkspaceArchiveRecovery, 'start' | 'stop'>;
  idleSessionSuspension: Pick<IdleSessionSuspension, 'start' | 'stop'>;
};

export type ApplicationDependencies = {
  readonly services: ApplicationServices;
  readonly lifecycle: ApplicationLifecycle;
};

export type Application = {
  readonly services: Readonly<ApplicationServices>;
  readonly lifecycle: Readonly<ApplicationLifecycle>;
  readonly config: AppConfig;
};

let processRunScriptService: RunScriptService | null = null;

/**
 * The run-script service registers process signal and exit handlers, so a
 * process has one, shared by every graph it composes. It is created on first
 * composition rather than when this module is imported.
 */
function getProcessRunScriptService(): RunScriptService {
  processRunScriptService ??= createRunScriptService({ registerShutdownHandlers: true });
  return processRunScriptService;
}

export function createDefaultApplicationDependencies(): ApplicationDependencies {
  let eventCollector: EventCollectorOrchestrator | null = null;
  let chiefOfStaffSeeding: ReturnType<typeof ensureChiefOfStaffProject> | undefined;
  const repositories = createNewRepositoryService();
  const workspaceCreationService = new WorkspaceCreationService({
    logger: createLogger('workspace-creation'),
  });
  const workspaceRename = createWorkspaceRename({
    rename: (id, name) => services.workspaceDataService.rename(id, name),
    publishAcceptedName: (id, name, updatedAt) =>
      services.workspaceSnapshotStore.publishAcceptedName(id, name, updatedAt),
  });
  const hasRuntimeWork = () =>
    [...services.acpRuntimeManager.getAllClients()].some(([id]) =>
      services.acpRuntimeManager.isSessionWorking(id)
    ) || services.agentRuntime.hasWork();
  const applicationUpdateService = new ApplicationUpdateService({
    release: applicationReleaseService,
    admission: applicationUpdateAdmission,
    jobs: jobRunner,
    supervisor: createProcessUpdateSupervisor(),
    manualCommand: existsSync(join(applicationReleaseService.getPackageRoot(), 'src/cli/index.ts'))
      ? 'Update this checkout with git pull and pnpm install, then restart Factory Factory.'
      : 'npm install -g factory-factory@latest',
    hasWork: hasRuntimeWork,
    canSwitchWriter: () =>
      applicationUpdateAdmission.canSwitchWriter(
        () => services.sessionDomainService.hasPendingUpdateWork() || hasRuntimeWork()
      ),
  });
  // Workspace startup binds the issue conversation inside this graph's PR
  // monitoring scope, read at call time so tests can replace the dispatcher.
  const workspaceDispatch = () => ({
    sessionDispatch: services.sessionDispatchService,
    bindMonitoringSession: (workspaceId: string, sessionId: string) =>
      bindIssueMonitoringSession(workspaceId, sessionId, services),
  });
  const slackFollowupInbox = createSlackFollowupInbox((route, tx) =>
    services.slackThreadBindingReader.matchesLiveOrigin(route, route.sessionId, tx)
  );
  const services: ApplicationServices = {
    activityLedger: new ActivityLedgerService(),
    applicationUpdateAdmission,
    applicationUpdateService,
    listVisibleReviewRequests: (repository, options) =>
      listVisibleReviewRequests(services, repository, options),
    acpRuntimeManager,
    acpTraceLogger,
    chatEventForwarderService,
    sessionCommandFactories,
    sessionLoadService: createSessionLoadService({
      domain: {
        claimRetainedStore: (id) => services.sessionDomainService.claimRetainedStore(id),
        getTranscriptSnapshot: (id) => services.sessionDomainService.getTranscriptSnapshot(id),
        getRuntimeSnapshot: (id) => services.sessionDomainService.getRuntimeSnapshot(id),
        createProviderHistoryFence: (id, providerId) =>
          services.sessionDomainService.createProviderHistoryFence(id, providerId),
        isHistoryHydrated: (id) => services.sessionDomainService.isHistoryHydrated(id),
        getHistoryHydrationSource: (id) =>
          services.sessionDomainService.getHistoryHydrationSource(id),
        markHistoryHydrated: (id, source) =>
          services.sessionDomainService.markHistoryHydrated(id, source),
        clearHistoryRetryCooldown: (id) =>
          services.sessionDomainService.clearHistoryRetryCooldown(id),
        canAttemptHistoryHydration: (id) =>
          services.sessionDomainService.canAttemptHistoryHydration(id),
        setHistoryRetryAt: (id, retryAt) =>
          services.sessionDomainService.setHistoryRetryAt(id, retryAt),
        replaceTranscript: (id, transcript, options) =>
          services.sessionDomainService.replaceTranscript(id, transcript, options),
        emitDelta: (id, event) => services.sessionDomainService.emitDelta(id, event),
        prepareLoad: (id, runtime) => services.sessionDomainService.prepareLoad(id, runtime),
        finishLoad: (id) => services.sessionDomainService.finishLoad(id),
      },
      config: {
        getSessionConfigProjection: (id) =>
          services.sessionConfigService.reader.getSessionConfigProjection(id),
      },
      hydrateLifecycleEvents: async (id) => {
        await services.sessionLifecycleEventService.hydrate(id);
        await services.widgetSpike?.hydrate(id);
      },
      getRuntimeSnapshot: (id) => services.sessionLifecycleService.getRuntimeSnapshot(id),
      projectQueue: (id) => projectQueue(id, services.sessionDomainService),
    }),
    sessionConfigService,
    sessionPermissionService,
    sessionDispatchService,
    chatImageStore: new ChatImageStore(),
    checkGithubAuth,
    cliHealthService,
    configService,
    codexAccountService,
    claudeAccountService,
    computePendingRequestType,
    triggerAdversarialReview,
    get childReviews() {
      return getChildReviewRunner(services);
    },
    cryptoService,
    slackConnectionService,
    slackDeliveryService,
    slackFollowupInbox,
    agentSlackThreadBinding,
    slackThreadBindingReader: createSlackThreadBindingReader({
      readRouteForSession: (sessionId) =>
        services.agentSlackThreadBinding.routeForSession(sessionId),
      readRouteForRun: (runId) => services.agentSlackThreadBinding.routeForRun(runId),
      readWorkspaceOrigin: (input, tx) =>
        services.workspaceDataService.readEventOriginWithWorkspaceStatus(input, tx),
      findSessionWorkspaceId: (sessionId, tx) =>
        services.sessionDataService.findWorkspaceIdForSession(sessionId, tx),
      findSessionOrigin: (sessionId, tx) =>
        services.sessionDataService.findEventSessionOriginIdentity(sessionId, tx),
    }),
    slackFollowupRouting: createSlackFollowupRouting({
      inbox: slackFollowupInbox,
      postFollowupNotice: (input) => services.slackDeliveryService.postFollowupNotice(input),
    }),
    doneEntryWriter: createDoneEntryWriter(workspaceDataService, createLogger('done-entries')),
    slackFollowupDispatch: createSlackFollowupDispatch({
      inbox: slackFollowupInbox,
      readyRuntime: (id) => readReadyBackgroundPromptRuntime(id, services),
      send: (id, message, guard) =>
        services.sessionService.sendSessionMessage(
          id,
          message,
          [
            {
              origin: 'SYSTEM',
              sourceRef: `slack-followup-${id}-${Date.now()}`,
              text: 'Slack follow-up',
            },
          ],
          guard
        ),
    }),
    slackThread: createSlackThreadActions({
      readBinding: (sessionId) =>
        services.configService.getAgentRuntimeLimits().slackIntakeEnabled
          ? services.slackThreadBindingReader.readCurrent(sessionId)
          : Promise.resolve(null),
      readThread: (input) => services.slackConnectionService.readThread(input),
      reply: (input) => services.slackDeliveryService.replyToThread(input),
    }),
    agentProposalService,
    agentAuthoring: createAgentAuthoring(() => services),
    agentManagementService,
    agentManagement: createAgentManagement(() => services),
    agentRuntime: createAgentRuntime(() => services),
    classifyAgentEvent,
    createLogger,
    dataBackupService,
    decisionLogQueryService: decisionLogService,
    metadataSearchService: createMetadataSearchService(),
    searchGitHubIssues: (input) =>
      searchGitHubIssues(input, {
        listProjects: (filters) => services.projectManagementService.list(filters),
        searchIssues: (owner, repo, query, limit) =>
          services.githubCLIService.searchIssues(owner, repo, query, limit),
      }),
    getHostLoadBreakdown: () =>
      getHostLoadBreakdown({
        listAgentProcesses: () => services.acpRuntimeManager.getAllActiveProcesses(),
        findSessions: (ids) => services.sessionDataService.findAgentSessionsByIds(ids),
        listTerminals: () => services.terminalService.getAllTerminals(),
        findWorkspaces: (ids) => services.workspaceDataService.findByIdsWithProject(ids),
        serverPid: process.pid,
        getTopProcesses: (owners) => services.hostMetricsService.getTopProcesses(owners),
      }),
    executeStartupScriptPipeline,
    claudeModelCatalogService,
    codexModelCatalogService,
    providerUsageService,
    factoryConfigService: FactoryConfigService,
    findAvailablePort,
    gitCloneService,
    gitOpsService,
    getLogFilePath,
    cleanupOldLogFiles,
    getQuickAction,
    getWorkspaceLinearContext,
    settingsHealthService,
    enqueueWorkspaceInitializationTask,
    captureWorkspaceRetryGuard,
    readWorkspaceRetryAvailability,
    initializeWorkspaceWorktree: (workspaceId, options) =>
      initializeWorkspaceWorktree(workspaceId, options, workspaceDispatch()),
    getWorkspaceInitPolicy,
    githubCLIService,
    linearClientService,
    linearStateSyncService,
    listQuickActions,
    periodicTaskService,
    portShareService,
    hostMetricsService,
    projectManagementService,
    updateProjectSettings: (input) =>
      updateProjectSettings(input, {
        validateRepoPath: (repoPath) =>
          services.projectManagementService.validateRepoPath(repoPath),
        findById: (id) => services.projectManagementService.findById(id),
        update: (id, updates) => services.projectManagementService.update(id, updates),
        updateIfStartupUnchanged: (id, expected, updates) =>
          services.projectManagementService.updateIfStartupUnchanged(id, expected, updates),
        encrypt: (apiKey) => services.cryptoService.encrypt(apiKey),
      }),
    newProject: createNewProjectService(() => services),
    prFetchCoordinator,
    prSnapshotService,
    workspacePrRecovery: createWorkspacePrRecovery(() => services),
    prObservationService,
    ratchetService: createRatchetService(() => services),
    workspaceInitQueue,
    getWorkspaceInitQueuePosition,
    expectWorkspaceSlotRequest,
    isWorkspaceInitializationPending,
    recoverStaleProvisioningWorkspace,
    runScriptConfigPersistenceService,
    reconciliationService,
    runScriptService: getProcessRunScriptService(),
    runScriptStateMachine,
    schedulerService,
    serverInstanceService,
    sessionDataService: createSessionDataService({
      eventAccounts: {
        getRuntimeContext: (id) => services.codexAccountService.getRuntimeContext(id),
        getEnabledAccountIds: () => services.codexAccountService.getEnabledAccountIds(),
      },
      accounts: {
        withAccountReservation: (input, operation) =>
          services.codexAccountService.withAccountReservation(input, operation),
      },
      claudeAccounts: {
        withAccountReservation: (input, operation) =>
          services.claudeAccountService.withAccountReservation(input, operation),
      },
      providerResolver: {
        resolveSessionDefaults: (input) =>
          services.sessionProviderResolverService.resolveSessionDefaults(input),
      },
    }),
    sessionBackgroundDeliveryService,
    findPRDeliveryReceipt,
    sessionDomainService,
    sessionInterceptorBridge,
    sessionEventBus,
    sessionFileLogger,
    sessionIdleActivity,
    sessionLifecycleEventService,
    sessionLifecycleService,
    sessionProviderResolverService: createSessionProviderResolverService({
      getDefaultSessionProvider: () =>
        services.userSettingsQueryService.getDefaultSessionProvider(),
      getModelDefaults: () => services.userSettingsQueryService.get(),
      findWorkspace: (id) => services.workspaceDataService.findById(id),
    }),
    sessionPromptTurnCompletionService,
    sessionRepository,
    sessionService,
    startupScriptService,
    terminalService,
    terminalSessionService,
    userSettingsQueryService: userSettingsService,
    userSettingsService,
    voiceNarrationService,
    workspaceActivityService,
    workspaceCreationService,
    workspaceDataService,
    renameWorkspace: workspaceRename.rename,
    humanPrompts: createHumanPrompts(() => services),
    workspaceMaintenanceService,
    workspaceGitStateService,
    workspaceNotificationService,
    workspacePrSnapshotService,
    workspacePRMonitoringService,
    workspaceQueryService,
    workspaceRelationshipsService,
    workspaceRunScriptService,
    workspaceSnapshotStore,
    workspaceStateMachine,
    worktreeLifecycleService,
    orphanedWorktreeService,
    archivedBranchCleanupService,
    archivedRefCleanupService,
    worktreeTrashReclaimer,
    archiveWorkspace,
    cleanupWorkspaceRuntimeResources,
    withArchiveExcluded,
    cleanupWorkspaceScopedCaches: (workspaceId) => {
      if (!eventCollector) {
        throw new Error('Event collector is not initialized');
      }
      eventCollector.removeWorkspace(workspaceId);
    },
    createChildWorkspace: (input) =>
      createChildWorkspace(input, {
        getSettings: () => services.userSettingsQueryService.get(),
        findProject: (projectId) => services.projectManagementService.findById(projectId),
        launchWorkspace: (source) => services.launchWorkspace(source),
      }),
    ensureChiefOfStaffProject: () => {
      // One seeding at a time in this process; the data-directory lock keeps
      // a second backend off the same database.
      chiefOfStaffSeeding ??= ensureChiefOfStaffProject({
        findChiefOfStaff: () => services.projectManagementService.findChiefOfStaff(),
        repositoryParentDir: () =>
          chiefOfStaffRepositoryParent(services.configService, (path) =>
            services.projectManagementService.checkProjectLocation(path)
          ),
        inspectDestination: (parentDir, name) => repositories.inspectDestination(parentDir, name),
        createRepository: (parentDir, name) => repositories.create(parentDir, name),
        createProject: (input) =>
          services.projectManagementService.create(input, {
            worktreeBaseDir: services.configService.getWorktreeBaseDir(),
          }),
        renameProject: (id, name) => services.projectManagementService.update(id, { name }),
      }).finally(() => {
        chiefOfStaffSeeding = undefined;
      });
      return chiefOfStaffSeeding;
    },
    drainChiefOfStaffSeeding: async () => {
      await chiefOfStaffSeeding?.catch(() => undefined);
    },
    recoverWorkspaceMail: (workspaceId) =>
      recoverWorkspaceMail(workspaceId, { sessionDispatch: services.sessionDispatchService }),
    deliverWorkspaceNotification: (input) =>
      deliverWorkspaceNotification(input, {
        sessionDispatch: services.sessionDispatchService,
      }),
    createWorkspaceCreationService: (creationDependencies) =>
      new WorkspaceCreationService(creationDependencies),
    launchWorkspace: (source) => {
      const logger = services.createLogger(
        source.type === 'CHILD_WORKSPACE'
          ? 'workspace-children-orchestrator'
          : source.type === 'PERIODIC_TASK'
            ? 'domain-bridges'
            : 'workspace-trpc'
      );
      return launchWorkspace(source, {
        getMaxSessionsPerWorkspace: () => services.configService.getMaxSessionsPerWorkspace(),
        resolveProvider: (...args) =>
          services.sessionProviderResolverService.resolveProviderForWorkspaceCreation(...args),
        checkCliHealth: () => services.cliHealthService.checkHealth(),
        getLaunchOptions: (input) => services.sessionConfigService.getLaunchOptions(input),
        validateClaudeAccount: async (input) => {
          const settings = await services.userSettingsQueryService.get();
          return services.claudeAccountService.validateLaunch({
            ...input,
            model: input.model ?? settings.defaultClaudeModel,
          });
        },
        validateCodexAccount: async (input) => {
          const settings = await services.userSettingsQueryService.get();
          return services.codexAccountService.getPreviewRuntimeContext({
            ...input,
            model: input.model ?? settings.defaultCodexModel,
          });
        },
        createWorkspace: (input) =>
          source.type === 'PERIODIC_TASK'
            ? services.workspaceCreationService.create(input)
            : services.createWorkspaceCreationService({ logger }).create(input),
        createDefaultSession: (input) =>
          services.sessionDataService.createAgentSession({
            ...input,
            ...(source.type === 'CHILD_WORKSPACE' || source.type === 'PERIODIC_TASK'
              ? { selectClaudeAccount: false }
              : {}),
          }),
        initializeWorktree: (workspaceId, options) =>
          services.initializeWorkspaceWorktree(workspaceId, options),
        logger,
      });
    },
    fireLifecycleNotification,
    persistChildNotification,
    persistParentNotification,
    retryQueuedDispatchAfterWorkspaceReady: (workspaceId, startedSessionId, _dependencies, guard) =>
      retryQueuedDispatchAfterWorkspaceReady(
        workspaceId,
        startedSessionId,
        workspaceDispatch(),
        ...(guard ? ([guard] as const) : [])
      ),
  };

  services.workspaceMetadata = new WorkspaceMetadataOrchestrator({
    metadataEnabled: configService.getWorkspaceMetadataConfig().enabled,
    findSession: (id) => services.sessionDataService.findWorkspaceMetadataContext(id),
    history: (id) => services.sessionInterceptorBridge.getSessionConversationHistory(id, ''),
    canInfer: (id) => {
      const domain = services.sessionDomainService;
      return (
        !domain.getPendingInteractiveRequest(id) &&
        domain.getQueueLength(id, { includeDispatching: true, humanOnly: true }) === 0 &&
        canInferTurnAction(domain.getRuntimeSnapshot(id))
      );
    },
    releaseAction: (id, turn) => services.sessionDataService.releaseAction(id, turn),
    reserveAction: (id, source) => services.sessionDataService.reserveAction(id, source),
    acceptAction: (id, source, action) =>
      services.sessionDataService.acceptAction(id, source, action),
    findWorkspace: (id) => services.workspaceDataService.findMetadataContext(id),
    reserve: (id, requestId) => services.workspaceDataService.reserveMetadata(id, requestId),
    accept: (input) => services.workspaceDataService.acceptMetadata(input),
    generate: generateWorkspaceMetadata,
    publish: (workspace, projectId, conversationSummary) => {
      services.workspaceSnapshotStore.publishAcceptedName(
        workspace.id,
        workspace.name,
        workspace.updatedAt.getTime()
      );
      services.workspaceSnapshotStore.upsert(
        workspace.id,
        { projectId, conversationSummary },
        'metadata:generated',
        Date.now()
      );
    },
  });
  eventCollector = createEventCollectorOrchestrator(services);

  return {
    services,
    lifecycle: {
      database: prisma,
      jobs: jobRunner,
      interceptors: {
        register: registerInterceptors,
        start: startInterceptors,
        stop: stopInterceptors,
      },
      wireDomainBridges: configureDomainBridges,
      eventCollector,
      snapshotReconciliation: new SnapshotReconciliationService({
        createLogger: services.createLogger,
        gitOpsService: services.gitOpsService,
        session: {
          getRuntimeSnapshot: (id) => services.sessionLifecycleService.getRuntimeSnapshot(id),
          getAllPendingRequests: () => services.chatEventForwarderService.getAllPendingRequests(),
        },
        workspaceMaintenanceService: services.workspaceMaintenanceService,
        workspaceSnapshotStore: services.workspaceSnapshotStore,
      }),
      archiveRecovery: new WorkspaceArchiveRecovery({ archive: services }),
      idleSessionSuspension: createIdleSessionSuspension(services),
    },
  };
}

/** The idle-session job over the application's live sessions, snapshot and process table. */
export function createIdleSessionSuspension(
  services: Pick<
    ApplicationServices,
    | 'sessionIdleActivity'
    | 'sessionDomainService'
    | 'sessionLifecycleService'
    | 'sessionDispatchService'
    | 'userSettingsQueryService'
    | 'workspaceSnapshotStore'
    | 'hostMetricsService'
  >,
  runner?: ConstructorParameters<typeof IdleSessionSuspension>[1]
): IdleSessionSuspension {
  return new IdleSessionSuspension(
    {
      getSuspendMinutes: () => services.userSettingsQueryService.getIdleSessionSuspendMinutes(),
      checkSessions: (signal) => services.sessionIdleActivity.checkLiveSessions(signal),
      checkSession: (sessionId) => services.sessionIdleActivity.checkSession(sessionId),
      isQuiescentNow: (sessionId) => services.sessionIdleActivity.isQuiescentNow(sessionId),
      suspend: (sessionId, checks) =>
        services.sessionLifecycleService.suspendIdleSession(sessionId, checks),
      dispatchQueued: async (sessionId) => {
        const queued = services.sessionDomainService.getQueueLength(sessionId, {
          includeDispatching: false,
        });
        if (queued > 0) {
          await services.sessionDispatchService.tryDispatchNextMessage(sessionId);
        }
      },
      findWorkspace: (sessionId) => {
        for (const workspaceId of services.workspaceSnapshotStore.getAllWorkspaceIds()) {
          const entry = services.workspaceSnapshotStore.getByWorkspaceId(workspaceId);
          if (entry?.sessionSummaries.some((summary) => summary.sessionId === sessionId)) {
            return { workspaceId, prState: entry.prState };
          }
        }
        return undefined;
      },
      readProcesses: () => services.hostMetricsService.listProcesses(),
    },
    runner
  );
}

export function createApplication(
  dependencies: ApplicationDependencies = createDefaultApplicationDependencies()
): Application {
  const { services, lifecycle } = dependencies;
  if (typeof services.acpRuntimeManager.configureWorkspaceMcpGrant !== 'function') {
    throw new TypeError('The application graph must provide configureWorkspaceMcpGrant');
  }
  if (typeof services.slackThread?.prepareMcpGrant !== 'function') {
    throw new TypeError('The application graph must provide slackThread.prepareMcpGrant');
  }
  if (!services.widgetSpike && services.configService.isA2uiSpikeEnabled?.()) {
    services.widgetSpike = createWidgetSpike({
      baseDir: services.configService.getBaseDir(),
      domain: services.sessionDomainService,
      readIdentity: (id) => services.sessionDataService.findAgentSessionById(id),
    });
  }
  services.acpRuntimeManager.setAcpStartupTimeoutMs?.(
    services.configService.getAcpStartupTimeoutMs()
  );
  services.acpRuntimeManager.setAcpSessionCreationTimeoutMs?.(
    services.configService.getAcpSessionCreationTimeoutMs()
  );
  services.acpRuntimeManager.configureAdmission?.(services.applicationUpdateAdmission);
  const grants = configureWorkspaceMcpGrants(services);
  services.workspacePrMcpGrants = grants.workspacePrMcpGrants;
  services.chiefOfStaffMcpGrants = grants.chiefOfStaffMcpGrants;
  services.acpRuntimeManager.configureEnvironment?.({
    childProcessEnvProvider: () => services.configService.getChildProcessEnv(),
  });
  lifecycle.wireDomainBridges(services);
  lifecycle.eventCollector.start();
  services.applicationUpdateService?.start();

  return Object.freeze({
    services: Object.freeze(services),
    lifecycle: Object.freeze(lifecycle),
    config: services.configService.getSystemConfig(),
  });
}

function createNewProjectService(
  getServices: () => Application['services']
): Application['services']['newProject'] {
  const newRepositoryService = createNewRepositoryService();
  const ports: NewProjectPorts = {
    getSavedDirectory: async () =>
      (await getServices().userSettingsQueryService.get()).newProjectDirectory,
    builtInDirectory: () => getServices().configService.getProjectsDir(),
    reposDir: () => getServices().configService.getReposDir(),
    realPath: resolveRealPath,
    checkProjectLocation: (repoPath) =>
      getServices().projectManagementService.checkProjectLocation(repoPath),
    inspectDestination: (parentDir, name) =>
      newRepositoryService.inspectDestination(parentDir, name),
    createRepository: (parentDir, name) => newRepositoryService.create(parentDir, name),
    createProject: (input) =>
      getServices().projectManagementService.create(input, {
        worktreeBaseDir: getServices().configService.getWorktreeBaseDir(),
      }),
    findProject: (id) => getServices().projectManagementService.findById(id),
    updateProject: (id, data) => getServices().projectManagementService.update(id, data),
    pushFirstBranch: (repoPath, expected) =>
      newRepositoryService.pushFirstBranch(repoPath, expected),
    slugFromName,
    github: {
      authenticatedUser: async () => {
        const auth = await getServices().checkGithubAuth();
        return auth.authenticated ? (auth.user ?? null) : null;
      },
      checkAvailability: (owner, name) =>
        getServices().githubCLIService.checkRepositoryAvailability(owner, name),
      createRepository: createGithubRepository,
    },
  };
  return {
    create: (input) => createNewProject(input, ports),
    describe: (input) => describeNewProject(input, ports),
    checkGithubName: (name) => checkNewProjectGithubName(name, ports),
    publishToGithub: (input) => publishProjectToGithub(input, ports),
    normalizeDirectory: (value) => normalizeNewProjectDirectory(value, ports),
  };
}

/**
 * Tear down an application no server took ownership of. Runs the same ordered
 * plan as server shutdown, without the server's transport hooks, and rejects
 * with every failure once all steps have been attempted.
 */
export async function disposeApplication(application: Application): Promise<void> {
  const failures: unknown[] = [];
  const failed: string[] = [];
  await runShutdownPlan(createShutdownPlan(application), ({ kind, name, error }) => {
    failures.push(error);
    failed.push(`${kind} ${name}`);
  });
  if (failures.length) {
    throw new AggregateError(failures, `Application disposal failed: ${failed.join(', ')}`);
  }
}

export type AppContext = Application;

export type { AcpTraceLogger, SessionFileLogger };
