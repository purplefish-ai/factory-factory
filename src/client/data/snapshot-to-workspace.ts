import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@/client/data/trpc';
import { deriveWorkspaceSidebarStatus } from '@/shared/core';
import { kanbanColumnForStatusReason } from '@/shared/kanban-column-projection';
import {
  selectActionSession,
  findWorkspaceSessionRuntimeError,
  hasOnlyAnswersAwaitingBackgroundWork,
  hasOnlyBackgroundWork,
  hasStartingSessionSummary,
  hasWorkspaceBackgroundProcesses,
} from '@/shared/session-runtime';
import { deriveWorkspaceFlowState } from '@/shared/workspace-flow-state';
import { deriveWorkspacePRSelection, type WorkspacePullRequest } from '@/shared/workspace-pr';
import { deriveWorkspacePRSummary } from '@/shared/workspace-pr-summary';
import {
  projectWorkspaceSnapshotMetadata,
  WorkspaceSnapshotEntrySchema,
  type WorkspaceSnapshotEntry,
} from '@/shared/workspace-snapshot';
import { deriveWorkspaceStatusReason } from '@/shared/workspace-status-reason';

type RouterOutputs = inferRouterOutputs<AppRouter>;

/** One row of the project workspace list — what the sidebar and the board render. */
export type ProjectWorkspace = RouterOutputs['workspace']['listForProject']['workspaces'][number];
export type WorkspaceDetail = RouterOutputs['workspace']['get'];

/** A version claim alone cannot retire repairs for imperative/non-wire callers. */
export function isCompleteWorkspaceSnapshot(entry: WorkspaceSnapshotEntry): boolean {
  return entry.summaryVersion === 1 && WorkspaceSnapshotEntrySchema.safeParse(entry).success;
}

/**
 * Fields a snapshot entry doesn't carry, because they change through explicit
 * mutations rather than live workspace activity.
 *
 * An existing cache row supplies them; these defaults only apply to a
 * workspace a snapshot introduces before any fetch has returned it.
 */
function mutationOnlyFieldDefaults() {
  return {
    initErrorMessage: null,
    worktreePath: null,
    githubIssueNumber: null,
    githubIssueUrl: null,
    linearIssueId: null,
    linearIssueIdentifier: null,
    linearIssueUrl: null,
    creationSource: 'MANUAL',
  } as const;
}

/** Legacy events lack a collection; merge their observation into cached associations. */
function projectSnapshotPRs(
  entry: WorkspaceSnapshotEntry,
  cachedPRs: readonly WorkspacePullRequest[]
): WorkspacePullRequest[] {
  if (entry.prs?.length || !entry.prUrl) {
    return entry.prs ?? [];
  }
  const cachedPR = cachedPRs.find((pr) => pr.url === entry.prUrl);
  const legacyId = `legacy-pr-${entry.workspaceId}`;
  const fallbackId = cachedPRs.some((pr) => pr.id === legacyId)
    ? `${legacyId}-${entry.prUrl}`
    : legacyId;
  const legacyPR: WorkspacePullRequest = {
    id: cachedPR?.id ?? fallbackId,
    identitySource: cachedPR ? cachedPR.identitySource : 'legacy-snapshot',
    url: entry.prUrl,
    number: entry.prNumber,
    title: cachedPR?.title ?? null,
    headRefName: cachedPR?.headRefName ?? null,
    baseRefName: cachedPR?.baseRefName ?? null,
    state: entry.prState,
    reviewState:
      entry.prState === 'DRAFT'
        ? (cachedPR?.reviewState ?? null)
        : entry.prState === 'CHANGES_REQUESTED' || entry.prState === 'APPROVED'
          ? entry.prState
          : null,
    ciStatus: entry.prCiStatus,
    hasMergeConflict: entry.hasMergeConflict,
    syncedAt: entry.prUpdatedAt,
  };
  return cachedPR
    ? cachedPRs.map((pr) => (pr.id === cachedPR.id ? legacyPR : pr))
    : [...cachedPRs, legacyPR];
}

function projectLegacyPRState(entry: WorkspaceSnapshotEntry, prs: WorkspacePullRequest[]) {
  const prSummary = deriveWorkspacePRSummary(prs, entry.ratchetEnabled);
  const solePR = prs.length === 1 ? prs[0] : undefined;
  const prState = solePR?.state ?? prSummary.state;
  const prCiStatus = solePR?.ciStatus ?? prSummary.ciStatus;
  const prUrl = solePR?.url ?? null;
  const prNumber = solePR?.number ?? null;
  const ratchetState = prSummary.ratchetState;
  const flow = deriveWorkspaceFlowState({
    prSummary,
    prUrl,
    prState,
    prCiStatus,
    ratchetState,
    prUpdatedAt: entry.prUpdatedAt ? new Date(entry.prUpdatedAt) : null,
    ratchetEnabled: entry.ratchetEnabled,
  });
  const action = selectActionSession(entry.sessionSummaries)?.inferredAction;
  const statusReason =
    entry.statusReason.code === 'SETUP_FAILED' || entry.statusReason.code === 'ARCHIVE_INCOMPLETE'
      ? entry.statusReason
      : deriveWorkspaceStatusReason({
          lifecycle: entry.status,
          initQueuePosition: entry.initQueuePosition,
          hasHadSessions: entry.hasHadSessions,
          isWorking: entry.isWorking,
          isSessionStarting:
            entry.statusReason.code === 'STARTING_SESSION' ||
            hasStartingSessionSummary(entry.sessionSummaries),
          pendingRequestType: entry.pendingRequestType,
          onlyBackgroundWork: hasOnlyBackgroundWork(entry.sessionSummaries),
          inferredAction: action?.text,
          answersAwaitBackgroundWork: hasOnlyAnswersAwaitingBackgroundWork(entry.sessionSummaries),
          delegatedMerge: action?.kind === 'reply' && action.delegatedMerge,
          hasSessionRuntimeError:
            entry.statusReason.code === 'SESSION_ERROR' ||
            Boolean(findWorkspaceSessionRuntimeError(entry.sessionSummaries)),
          flowPhase: flow.phase,
          ciObservation: flow.ciObservation,
          prState,
          prCiStatus,
          ratchetState,
          ratchetEnabled: entry.ratchetEnabled,
          hasMergeConflict: prSummary.hasMergeConflict,
          dispatchStalled: false,
          prMonitoring: entry.prMonitoring,
          hasBackgroundProcesses: hasWorkspaceBackgroundProcesses({
            sessionSummaries: entry.sessionSummaries,
            runScriptStatus: entry.runScriptStatus,
          }),
          gitStats: entry.gitStats,
          hasPrHistory: prSummary.totalCount > 0 || prUrl !== null,
        });
  return {
    prSummary,
    prUrl,
    prNumber,
    prState,
    prCiStatus,
    ratchetState,
    flowPhase: flow.phase,
    ciObservation: flow.ciObservation,
    ratchetButtonAnimated: flow.shouldAnimateRatchetButton,
    statusReason,
    kanbanColumn: kanbanColumnForStatusReason(statusReason.code),
    sidebarStatus: deriveWorkspaceSidebarStatus({
      isWorking: entry.isWorking,
      prSummary,
      prUrl,
      prState,
      prCiStatus,
      ratchetState,
    }),
  };
}

/** The snapshot-backed half of a list row, shared with the detail cache. */
function projectSnapshotToLiveFields(
  entry: WorkspaceSnapshotEntry,
  hasLegacyPR: boolean,
  existing?: Pick<ProjectWorkspace, 'prs' | 'createdAt' | 'initQueuePosition'>
) {
  const prs = hasLegacyPR ? projectSnapshotPRs(entry, existing?.prs ?? []) : (entry.prs ?? []);
  const createdAt = new Date(entry.createdAt);
  return {
    id: entry.workspaceId,
    projectId: entry.projectId,
    name: entry.name,
    status: entry.status,
    createdAt:
      existing?.createdAt && existing.createdAt.getTime() === createdAt.getTime()
        ? existing.createdAt
        : createdAt,
    branchName: entry.branchName,
    prs,
    ...deriveWorkspacePRSelection(prs),
    ...(entry.prCollectionRevision !== undefined
      ? { prCollectionRevision: entry.prCollectionRevision }
      : {}),
    prSummary: entry.prSummary ?? deriveWorkspacePRSummary(prs, entry.ratchetEnabled),
    prUrl: entry.prUrl,
    prNumber: entry.prNumber,
    prState: entry.prState,
    prCiStatus: entry.prCiStatus,
    ratchetEnabled: entry.ratchetEnabled,
    ratchetState: entry.ratchetState,
    prMonitoring: entry.prMonitoring,
    runScriptStatus: entry.runScriptStatus,
    sessionSummaries: entry.sessionSummaries,
    pendingRequestType: entry.pendingRequestType,
    isWorking: entry.isWorking,
    kanbanColumn: entry.kanbanColumn,
    ...(entry.waitingSince !== undefined ? { waitingSince: entry.waitingSince } : {}),
    ...(entry.doneSince !== undefined ? { doneSince: entry.doneSince } : {}),
    // Absent means not waiting: clear a cached position rather than keep it.
    ...(entry.initQueuePosition !== undefined || existing?.initQueuePosition != null
      ? { initQueuePosition: entry.initQueuePosition ?? null }
      : {}),
    sidebarStatus: entry.sidebarStatus,
    ratchetButtonAnimated: entry.ratchetButtonAnimated,
    flowPhase: entry.flowPhase,
    ciObservation: entry.ciObservation,
    statusReason: entry.statusReason,
    ...(hasLegacyPR ? projectLegacyPRState(entry, prs) : {}),
  };
}

export function projectSnapshotToWorkspace(
  entry: WorkspaceSnapshotEntry,
  existing?: ProjectWorkspace
): ProjectWorkspace {
  const complete = isCompleteWorkspaceSnapshot(entry);
  const hasLegacyPR = !(complete || entry.prs?.length) && Boolean(entry.prUrl);
  const liveFields = projectSnapshotToLiveFields(entry, hasLegacyPR, existing);
  if (complete && entry.summaryVersion === 1) {
    return {
      ...mutationOnlyFieldDefaults(),
      ...existing,
      ...liveFields,
      ...projectWorkspaceSnapshotMetadata(entry),
      gitStats: entry.gitStats,
      lastActivityAt: entry.lastActivityAt,
    };
  }
  return {
    ...mutationOnlyFieldDefaults(),
    ...existing,
    ...liveFields,
    gitStats: entry.gitStats,
    lastActivityAt: entry.lastActivityAt,
  };
}

export function mergeProjectSnapshotIntoWorkspaceDetail(
  entry: WorkspaceSnapshotEntry,
  existing: WorkspaceDetail | undefined
): WorkspaceDetail | undefined {
  if (!existing) {
    return undefined;
  }

  const complete = isCompleteWorkspaceSnapshot(entry);
  const hasLegacyPR = !(complete || entry.prs?.length) && Boolean(entry.prUrl);
  const liveFields = projectSnapshotToLiveFields(entry, hasLegacyPR, existing);
  return {
    ...existing,
    ...liveFields,
    prHasMergeConflict: hasLegacyPR
      ? liveFields.prSummary.hasMergeConflict
      : entry.hasMergeConflict,
    prUpdatedAt: entry.prUpdatedAt
      ? existing.prUpdatedAt?.getTime() === new Date(entry.prUpdatedAt).getTime()
        ? existing.prUpdatedAt
        : new Date(entry.prUpdatedAt)
      : null,
    hasHadSessions: entry.hasHadSessions,
  };
}
