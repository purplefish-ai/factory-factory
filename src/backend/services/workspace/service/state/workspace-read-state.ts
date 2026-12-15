import type { WorkspaceDerivedStateInput } from '@/backend/lib/workspace-derived-state';
import type { RunScriptStatus } from '@/shared/core';
import {
  selectActionSession,
  findWorkspaceSessionRuntimeError,
  hasOnlyAnswersAwaitingBackgroundWork,
  hasOnlyBackgroundWork,
  hasStartingSessionSummary,
  hasWorkspaceBackgroundProcesses,
  type SessionSummary,
} from '@/shared/session-runtime';
import type { WorkspaceSummary } from '@/shared/workspace-summary';

/** Normalized persisted fields shared by HTTP reads and accepted snapshot state. */
export interface WorkspaceDerivedStateSource extends Pick<
  WorkspaceDerivedStateInput,
  | 'prs'
  | 'prSummary'
  | 'prUrl'
  | 'prState'
  | 'prCiStatus'
  | 'ratchetState'
  | 'hasHadSessions'
  | 'ratchetEnabled'
  | 'hasMergeConflict'
  | 'prMonitoring'
> {
  status: WorkspaceDerivedStateInput['lifecycle'];
  /** Optional because a snapshot entry may not have hydrated its metadata yet. */
  archiveIncomplete?: boolean;
  /** Present only on snapshot entries; see `WorkspaceSummary.initQueuePosition`. */
  initQueuePosition?: number | null;
  /** The dev server's state; a starting, running or stopping one is a background process. */
  runScriptStatus: RunScriptStatus;
  /**
   * Already-computed Git stats, or null when none are cached. Required so
   * every read path decides; none may spawn `git` to answer.
   */
  gitStats: WorkspaceSummary['gitStats'];
}

export interface WorkspaceDerivedRuntimeInput {
  sessionSummaries: SessionSummary[];
  /** Raw session activity, never an already-projected workspace isWorking. */
  sessionIsWorking: boolean;
  pendingRequestType: WorkspaceDerivedStateInput['pendingRequestType'];
  flowState: WorkspaceDerivedStateInput['flowState'];
}

/** Prepare derivation inputs without reading runtime state or changing raw values. */
export function toWorkspaceDerivedStateInput(
  source: WorkspaceDerivedStateSource,
  runtime: WorkspaceDerivedRuntimeInput
): WorkspaceDerivedStateInput {
  const action = selectActionSession(runtime.sessionSummaries)?.inferredAction;
  const error = findWorkspaceSessionRuntimeError(runtime.sessionSummaries);
  return {
    lifecycle: source.status,
    archiveIncomplete: source.archiveIncomplete === true,
    ...(source.initQueuePosition !== undefined && {
      initQueuePosition: source.initQueuePosition,
    }),
    prSummary: source.prSummary,
    prUrl: source.prUrl,
    prState: source.prState,
    prCiStatus: source.prCiStatus,
    ratchetState: source.ratchetState,
    hasHadSessions: source.hasHadSessions,
    sessionIsWorking: runtime.sessionIsWorking,
    pendingRequestType: runtime.pendingRequestType,
    onlyBackgroundWork: hasOnlyBackgroundWork(runtime.sessionSummaries),
    inferredAction: action?.text,
    answersAwaitBackgroundWork: hasOnlyAnswersAwaitingBackgroundWork(runtime.sessionSummaries),
    delegatedMerge: action?.kind === 'reply' && action.delegatedMerge,
    dismissedKeys: runtime.sessionSummaries.flatMap((s) =>
      s.dismissedAttentionKey ? [s.dismissedAttentionKey] : []
    ),
    prs: source.prs,
    errorIdentity: error && [
      error.sessionId,
      runtime.sessionSummaries.find((s) => s.sessionId === error.sessionId)?.updatedAt ??
        error.message,
    ],
    hasSessionRuntimeError: Boolean(error),
    isSessionStarting: hasStartingSessionSummary(runtime.sessionSummaries),
    ratchetEnabled: source.ratchetEnabled,
    hasMergeConflict: source.hasMergeConflict,
    dispatchStalled: Boolean(source.prMonitoring?.pauseReason),
    prMonitoring: source.prMonitoring,
    hasBackgroundProcesses: hasWorkspaceBackgroundProcesses({
      sessionSummaries: runtime.sessionSummaries,
      runScriptStatus: source.runScriptStatus,
    }),
    gitStats: source.gitStats,
    flowState: runtime.flowState,
  };
}

export interface WorkspaceActivitySource {
  agentSessions?: Array<{ updatedAt: Date }> | null;
  terminalSessions?: Array<{ updatedAt: Date }> | null;
}

/** Most recent valid agent or terminal update, in the snapshot wire format. */
export function deriveLastActivityAt(workspace: WorkspaceActivitySource): string | null {
  const sessionDates = [
    ...(workspace.agentSessions?.map((session) => session.updatedAt) ?? []),
    ...(workspace.terminalSessions?.map((session) => session.updatedAt) ?? []),
  ].filter((date) => Number.isFinite(date?.getTime()));

  if (sessionDates.length === 0) {
    return null;
  }

  return new Date(
    sessionDates.reduce((max, date) => Math.max(max, date.getTime()), -Infinity)
  ).toISOString();
}
