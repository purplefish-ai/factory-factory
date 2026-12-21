import { createPRDeliveryPorts } from '@/backend/orchestration/pull-requests/pr-delivery-dependencies';
import { createPRBackgroundDeliveryPort } from '@/backend/orchestration/pull-requests/pr-event-delivery-port';
import { wakePRDelivery } from '@/backend/orchestration/pull-requests/pr-event-delivery.orchestrator';
import {
  createPRObservationPorts,
  type PRMonitoringServices,
} from '@/backend/orchestration/pull-requests/pr-monitoring-dependencies';
import {
  observePRWithOutcome,
  resetStablePRBackoff,
} from '@/backend/orchestration/pull-requests/pr-observation.orchestrator';
import { listVisibleReviewRequests } from '@/backend/orchestration/pull-requests/review-requests.orchestrator';
import type { reconciliationService } from '@/backend/orchestration/workspace-lifecycle/reconciliation.service';
import { createWorkspaceDeletionCapture } from '@/backend/orchestration/workspace-lifecycle/workspace-deletion.orchestrator';
import type {
  initializeWorkspaceWorktree,
  isWorkspaceInitializationPending,
  recoverStaleProvisioningWorkspace,
} from '@/backend/orchestration/workspace-lifecycle/workspace-init.orchestrator';
import type {
  PeriodicTaskLaunchSource,
  WorkspaceLauncher,
} from '@/backend/orchestration/workspace-lifecycle/workspace-launch.orchestrator';
import {
  type ActivityLedgerService,
  commandSignatures,
  shellInputsSince,
} from '@/backend/services/activity';
/**
 * Domain Bridge Wiring
 *
 * Configures the cross-domain bridges of one application graph from the
 * services object supplied by the composition root (`app-context.ts`). Must run
 * before those domain services are used. Domain services never import each
 * other; they receive capabilities via these bridges.
 */
import type {
  githubCLIService,
  prFetchCoordinator,
  prSnapshotService,
} from '@/backend/services/github';
import type { createLogger } from '@/backend/services/logger.service';
import type { periodicTaskService } from '@/backend/services/periodic-task';
import type { startupScriptService } from '@/backend/services/run-script';
import type {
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
import type { sessionPermissionService } from '@/backend/services/session';
import type { terminalSessionService } from '@/backend/services/terminal';
import {
  type getWorkspaceInitPolicy,
  type WorkspaceInitPolicyInput,
  type workspaceActivityService,
  type workspaceDataService,
  type workspaceMaintenanceService,
  type workspacePrSnapshotService,
  type workspaceQueryService,
  type workspaceRunScriptService,
  type workspaceSnapshotStore,
  type workspaceStateMachine,
} from '@/backend/services/workspace';
import { deriveWorkspaceSidebarStatus } from '@/shared/core';
import { workspaceMetadataTranscript } from '@/shared/workspace-metadata-transcript';
import { dispatchBackgroundAction } from './background-action-dispatch.orchestrator';
import type { DoneEntryWriter } from './snapshots/done-entry-persistence.orchestrator';
export type BridgeServices = PRMonitoringServices & {
  workspaceMetadata?: {
    schedule(sessionId: string, initialOnly?: boolean): Promise<void>;
    start(): void;
    stop(): Promise<void>;
  };
  /** The sandbox widget prototype, present only with `FF_A2UI_SPIKE=1`. */
  widgetSpike?: { hydrate(sessionId: string): Promise<void> };
  chatEventForwarderService: typeof chatEventForwarderService;
  sessionDispatchService: Pick<
    typeof sessionDispatchService,
    'configure' | 'tryDispatchNextMessage'
  >;
  createLogger: typeof createLogger;
  /** Persists observed entries into Done; shutdown drains it before the database closes. */
  doneEntryWriter: Pick<DoneEntryWriter, 'write'>;
  getWorkspaceInitPolicy: typeof getWorkspaceInitPolicy;
  githubCLIService: typeof githubCLIService;
  initializeWorkspaceWorktree: typeof initializeWorkspaceWorktree;
  isWorkspaceInitializationPending: typeof isWorkspaceInitializationPending;
  periodicTaskService: typeof periodicTaskService;
  prFetchCoordinator: typeof prFetchCoordinator;
  prSnapshotService: typeof prSnapshotService;
  recoverStaleProvisioningWorkspace: typeof recoverStaleProvisioningWorkspace;
  reconciliationService: typeof reconciliationService;
  acpRuntimeManager: typeof acpRuntimeManager;
  sessionDataService: typeof sessionDataService;
  sessionDomainService: typeof sessionDomainService;
  sessionLifecycleEventService: Pick<
    typeof sessionLifecycleEventService,
    'findLatestSessionFailure'
  >;
  sessionLifecycleService: typeof sessionLifecycleService;
  sessionPromptTurnCompletionService: typeof sessionPromptTurnCompletionService;
  sessionPermissionService: Pick<typeof sessionPermissionService, 'setInterventionObserver'>;
  activityLedger: ActivityLedgerService;
  sessionService: typeof sessionService;
  startupScriptService: typeof startupScriptService;
  terminalSessionService: typeof terminalSessionService;
  workspaceActivityService: typeof workspaceActivityService;
  launchWorkspace: WorkspaceLauncher<PeriodicTaskLaunchSource>;
  workspaceDataService: typeof workspaceDataService;
  workspaceMaintenanceService: typeof workspaceMaintenanceService;
  workspacePrSnapshotService: typeof workspacePrSnapshotService;
  workspaceQueryService: typeof workspaceQueryService;
  workspaceRunScriptService: typeof workspaceRunScriptService;
  workspaceSnapshotStore: typeof workspaceSnapshotStore;
  workspaceStateMachine: typeof workspaceStateMachine;
};

export function configureDomainBridges(services: BridgeServices): void {
  const {
    acpRuntimeManager,
    chatEventForwarderService,
    sessionDispatchService,
    createLogger,
    doneEntryWriter,
    getWorkspaceInitPolicy,
    githubCLIService,
    initializeWorkspaceWorktree,
    isWorkspaceInitializationPending,
    periodicTaskService,
    prSnapshotService,
    recoverStaleProvisioningWorkspace,
    reconciliationService,
    sessionDataService,
    sessionDomainService,
    sessionLifecycleEventService,
    sessionLifecycleService,
    sessionPromptTurnCompletionService,
    sessionPermissionService,
    activityLedger,
    sessionService,
    startupScriptService,
    terminalSessionService,
    workspaceActivityService,
    launchWorkspace,
    workspaceDataService,
    workspaceMaintenanceService,
    workspacePrSnapshotService,
    workspaceQueryService,
    workspaceRunScriptService,
    workspaceSnapshotStore,
    workspaceStateMachine,
    widgetSpike,
  } = services;
  const logger = createLogger('domain-bridges');
  workspaceDataService.configureDeletionCapture(createWorkspaceDeletionCapture(activityLedger));

  const { prObservationService, sessionBackgroundDeliveryService, userSettingsService } = services;
  const observationPorts = createPRObservationPorts(services);
  const deliveryPorts = createPRDeliveryPorts(services, logger);
  sessionBackgroundDeliveryService.configure(createPRBackgroundDeliveryPort(deliveryPorts));
  prObservationService.configure({
    findPR: (target) => workspacePrSnapshotService.find(target),
    readPolicy: async () => ({
      reviewTriggerMode: (await userSettingsService.get()).ratchetReviewTriggerMode,
    }),
  });
  reconciliationService.configure({
    workspace: {
      initializeWorktree: (id, options) => initializeWorkspaceWorktree(id, options),
      isInitializationPending: (id) => isWorkspaceInitializationPending(id),
      findNeedingWorktree: () => workspaceMaintenanceService.findNeedingWorktree(),
      releaseArchivedBlobs: (signal) => workspaceMaintenanceService.releaseArchivedBlobs(signal),
      recoverStaleProvisioningWorkspace: (id, reason) =>
        recoverStaleProvisioningWorkspace(id, reason),
    },
    terminal: {
      recoverOrphanedSessions: () => terminalSessionService.recoverOrphanedSessions(),
    },
  });

  // === Workspace domain bridges ===
  workspaceQueryService.configure({
    session: {
      getAllPendingRequests: () => chatEventForwarderService.getAllPendingRequests(),
      getRuntimeSnapshot: (id) => sessionLifecycleService.getRuntimeSnapshot(id),
    },
    github: {
      checkHealth: () => githubCLIService.checkHealth(),
      listReviewRequests: () => listVisibleReviewRequests(services),
    },
    prSnapshot: {
      refreshWorkspace: (id, options) => prSnapshotService.refreshWorkspace(id, options),
    },
  });

  // === GitHub domain bridges ===
  prSnapshotService.configure({
    observe: (target, options) => observePRWithOutcome(observationPorts, target, options),
    workspace: {
      listPRs: (id) => workspacePrSnapshotService.list(id),
      findPR: (target) => workspacePrSnapshotService.find(target),
      attachPR: (id, url) => workspacePrSnapshotService.attach(id, url),
      attachToolDiscoveredPR: (id, workingDir, url, isCurrent) =>
        workspacePrSnapshotService.attachToolDiscoveredPR(id, workingDir, url, isCurrent),
      detachPR: (target) => workspacePrSnapshotService.detach(target),
      attachDiscoveredPRsIfClaimMatches: (id, claim, urls) =>
        workspacePrSnapshotService.attachDiscoveredPRsIfClaimMatches(id, claim, urls),
      findPRContext: (id) => workspaceDataService.findPRContext(id),
    },
  });

  // === Session domain bridges ===
  // A turn starting or finishing may push, so its PRs leave the stable-PR backoff.
  const markSessionRunning = (workspaceId: string, sessionId: string) => {
    resetStablePRBackoff(observationPorts, workspaceId);
    return workspaceActivityService.markSessionRunning(workspaceId, sessionId);
  };
  const markSessionIdle = (workspaceId: string, sessionId: string, generation?: number) => {
    resetStablePRBackoff(observationPorts, workspaceId);
    workspaceActivityService.markSessionIdle(workspaceId, sessionId, generation);
    void wakePRDelivery(workspaceId, deliveryPorts).catch((error) => {
      logger.warn('PR delivery wake deferred after session became idle', { workspaceId, error });
    });
  };
  chatEventForwarderService.configure({
    workspace: {
      markSessionRunning,
      markSessionIdle,
      on: (event, handler) => workspaceActivityService.on(event, handler),
    },
  });

  const sessionWorkspaceBridge = {
    markSessionRunning,
    markSessionIdle,
    resetPRDiscoveryBackoff: (workspaceId: string) =>
      workspaceDataService.resetPRDiscoveryBackoff(workspaceId),
  };

  activityLedger.configure({
    readWorkspace: async (workspaceId) => {
      const workspace = await workspaceDataService.findActivityIdentity(workspaceId);
      if (!workspace) {
        return null;
      }
      return {
        projectId: workspace.projectId,
        projectName: workspace.project.name,
        name: workspace.name,
        creationSource: workspace.creationSource,
        createdAt: workspace.createdAt,
        prFacts: workspace.prs.map((pr) => ({
          url: pr.url,
          state: pr.state,
        })),
      };
    },
    readShellInputs: (sessionId, since) =>
      shellInputsSince(sessionDomainService.peekTranscript(sessionId), since),
    reconcile: {
      listWorkspaces: async (input) =>
        (await workspaceDataService.findActivityBackfillPage(input)).map((workspace) => ({
          id: workspace.id,
          projectId: workspace.projectId,
          projectName: workspace.project.name,
          name: workspace.name,
          creationSource: workspace.creationSource,
          createdAt: workspace.createdAt,
          updatedAt: workspace.updatedAt,
          worktreePath: workspace.worktreePath,
          status: workspace.status,
          sessions: workspace.agentSessions,
        })),
      loadHistory: (session, workspace) =>
        sessionDataService.loadHistoryMessages(session, workspace.worktreePath),
    },
  });
  sessionPermissionService.setInterventionObserver((sessionId, { kind, toolName, input }) => {
    const command = typeof input.command === 'string' ? input.command : undefined;
    const sig = (command ? commandSignatures(command)[0] : undefined) ?? toolName;
    activityLedger.noteIntervention(sessionId, { kind, sig });
  });
  sessionService.configure({
    workspace: sessionWorkspaceBridge,
    activity: activityLedger,
  });

  sessionLifecycleService.configure({
    workspace: sessionWorkspaceBridge,
    messageQueue: {
      tryDispatchNextMessage: (sessionId, options) =>
        sessionDispatchService.tryDispatchNextMessage(sessionId, ...(options ? [options] : [])),
    },
    // Widget rows live in the prototype's sidecar, which permanent deletion
    // removes, so a closing chat copies them into its archive first.
    archiveTranscript: {
      hydrate: async (sessionId) => {
        await widgetSpike?.hydrate(sessionId);
      },
    },
  });

  sessionDispatchService.configure({
    initPolicy: {
      getWorkspaceInitPolicy: (input) => getWorkspaceInitPolicy(input as WorkspaceInitPolicyInput),
    },
  });
  sessionPromptTurnCompletionService.setHandler((sessionId, completedReply) => {
    if (completedReply && services.workspaceMetadata) {
      const { humanTurn } = workspaceMetadataTranscript(
        sessionDomainService.getTranscriptSnapshot(sessionId)
      );
      if (humanTurn) {
        void services.workspaceMetadata.schedule(sessionId);
      }
    }
    return sessionDispatchService.tryDispatchNextMessage(sessionId, {
      bypassTurnInProgressBackoff: true,
    });
  });

  // === Run-script domain bridges ===
  startupScriptService.configure({
    workspace: {
      markReady: (id) => workspaceStateMachine.markReady(id),
      markFailed: (id, msg) => workspaceStateMachine.markFailed(id, msg),
      clearInitOutput: (id, guard) => workspaceRunScriptService.clearInitOutput(id, guard),
      appendInitOutput: (id, output, maxSize, guard) =>
        workspaceRunScriptService.appendInitOutput(id, output, maxSize, guard),
      setInitScriptPid: (id, pid, guard) =>
        workspaceRunScriptService.setInitScriptPid(id, pid, guard),
      clearInitScriptPid: (id, pid, guard) =>
        workspaceRunScriptService.clearInitScriptPid(id, pid, guard),
    },
  });

  // === Periodic task domain bridges ===
  periodicTaskService.configure({
    timerDispatch: {
      async dispatchTimerEvent(event) {
        const { workspaceId } = await dispatchBackgroundAction(
          { target: 'new_workspace', event },
          { launchWorkspace }
        );
        return { workspaceId };
      },
    },
    status: {
      async getWorkspaceStatus(workspaceId) {
        const ws = await workspaceDataService.findStatusSnapshot(workspaceId);
        if (!ws) {
          return null;
        }
        const [sessions, sessionFailure] = await Promise.all([
          sessionDataService.findAgentSessionsByWorkspaceId(workspaceId),
          sessionLifecycleEventService.findLatestSessionFailure(workspaceId),
        ]);
        const sessionIds = sessions.map((session) => session.id);
        return {
          status: ws.status,
          prUrl: ws.prUrl,
          prNumber: ws.prNumber,
          isAgentWorking:
            acpRuntimeManager.isAnySessionWorking(sessionIds) ||
            sessionIds.some(
              (sessionId) =>
                acpRuntimeManager.isSessionRunning(sessionId) &&
                sessionDomainService.getQueueLength(sessionId) > 0
            ),
          initCompletedAt: ws.initCompletedAt,
          sessionFailureMessage: sessionFailure?.message ?? null,
          // Every successful provider start persists its session ID before prompting.
          hasLaunchedSession: sessions.some((session) => Boolean(session.providerSessionId)),
        };
      },
    },
  });

  // === Snapshot store derivation functions ===
  workspaceSnapshotStore.configure({
    deriveSidebarStatus: deriveWorkspaceSidebarStatus,
    persistDoneSince: (workspaceId, doneSince) => doneEntryWriter.write(workspaceId, doneSince),
  });
}
