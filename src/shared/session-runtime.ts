import type { RunScriptStatus, SessionStatus } from '@/shared/core';
import type { SessionHookActivity } from './acp-protocol/runtime-observation';
import type { AcpBackgroundWork } from './acp-protocol/subagents';
import { PENDING_REQUEST_TYPES, type PendingRequestType } from './pending-request-constants';
import type { WorkspaceSessionRequestFields } from './workspace-conversation-summary';

export const SESSION_RUNTIME_PHASES = [
  'loading',
  'starting',
  'running',
  'idle',
  'stopping',
  'error',
] as const;

export type SessionRuntimePhase = (typeof SESSION_RUNTIME_PHASES)[number];

export const SESSION_RUNTIME_PROCESS_STATES = ['unknown', 'alive', 'stopped'] as const;

export type SessionRuntimeProcessState = (typeof SESSION_RUNTIME_PROCESS_STATES)[number];

export const SESSION_RUNTIME_ACTIVITIES = ['WORKING', 'IDLE'] as const;

export type SessionRuntimeActivity = (typeof SESSION_RUNTIME_ACTIVITIES)[number];

export interface SessionRuntimeLastExit {
  code: number | null;
  timestamp: string;
  unexpected: boolean;
}

export interface SessionSummary {
  sessionId: string;
  name: string | null;
  workflow: string | null;
  model: string | null;
  provider?: 'CLAUDE' | 'CODEX';
  codexAccountId?: string | null;
  claudeAccountId?: string | null;
  persistedStatus: SessionStatus;
  runtimePhase: SessionRuntimePhase;
  processState: SessionRuntimeProcessState;
  activity: SessionRuntimeActivity;
  updatedAt: string;
  lastExit: SessionRuntimeLastExit | null;
  errorMessage?: string | null;
  /** The session's currently presented request, even while work continues. */
  pendingRequestType?: PendingRequestType | null;
  dismissedAttentionKey?: string;
  /** Validated final-turn request. The supporting excerpt stays in the transcript. */
  inferredAction?: WorkspaceSessionRequestFields['inferredAction'];
  pendingTarget?: WorkspaceSessionRequestFields['pendingTarget'];
  /**
   * Background tasks the agent started that are still running, shells
   * included. Shells never make a session working, but they are still
   * processes the workspace owns.
   */
  backgroundTaskCount?: number;
  /** Positive runtime evidence that only agent-owned jobs remain after the prompt. */
  backgroundOnly?: boolean;
}

function pendingTimestamp(summary: SessionSummary): number {
  const time = Date.parse(summary.pendingTarget?.timestamp ?? '');
  return Number.isFinite(time) ? time : Number.POSITIVE_INFINITY;
}

function comparePendingSessions(left: SessionSummary, right: SessionSummary): number {
  const leftTime = pendingTimestamp(left);
  const rightTime = pendingTimestamp(right);
  if (leftTime !== rightTime) {
    return leftTime - rightTime;
  }
  // Legacy summaries lack a target. Keep their previous type precedence
  // without using runtime updatedAt, which changes throughout a turn.
  if (!Number.isFinite(leftTime) && left.pendingRequestType && right.pendingRequestType) {
    const priority =
      PENDING_REQUEST_TYPES.indexOf(left.pendingRequestType) -
      PENDING_REQUEST_TYPES.indexOf(right.pendingRequestType);
    if (priority) {
      return priority;
    }
  }
  return left.sessionId.localeCompare(right.sessionId);
}

/** Select the same owning chat for the workspace label and navigation. */
export function selectPendingSession(summaries: readonly SessionSummary[]): SessionSummary | null {
  let selected: SessionSummary | null = null;
  for (const summary of summaries) {
    if (
      summary.pendingRequestType &&
      (!selected || comparePendingSessions(summary, selected) < 0)
    ) {
      selected = summary;
    }
  }
  return selected;
}

// A routine merge confirmation must not displace another chat's answer.
function actionRank(action: NonNullable<SessionSummary['inferredAction']>) {
  if (action.kind !== 'reply') {
    return 0;
  }
  return action.delegatedMerge ? 2 : 1;
}

export function selectActionSession(summaries: readonly SessionSummary[]): SessionSummary | null {
  let selected: SessionSummary | null = null;
  for (const summary of summaries) {
    const candidate = summary.inferredAction;
    if (!candidate) {
      continue;
    }
    const existing = selected?.inferredAction;
    // Resolve actual decisions and recovery steps first, oldest first.
    // With only informational replies, open the most recent one.
    if (existing && actionRank(existing) !== actionRank(candidate)) {
      if (actionRank(candidate) < actionRank(existing)) {
        selected = summary;
      }
      continue;
    }
    if (
      !selected ||
      !existing ||
      (candidate.kind === 'reply'
        ? Date.parse(candidate.timestamp) > Date.parse(existing.timestamp)
        : Date.parse(candidate.timestamp) < Date.parse(existing.timestamp)) ||
      (Date.parse(candidate.timestamp) === Date.parse(existing.timestamp) &&
        summary.sessionId.localeCompare(selected.sessionId) < 0)
    ) {
      selected = summary;
    }
  }
  return selected;
}

export interface SessionWorkState extends AcpBackgroundWork {
  controlRuntimeId?: string;
  promptInFlight: boolean;
}

/** Missing work details on any active chat keep foreground precedence. */
export function hasOnlyBackgroundWork(summaries: readonly SessionSummary[]): boolean {
  const active = summaries.filter(isSessionSummaryWorking);
  return active.length > 0 && active.every((session) => session.backgroundOnly === true);
}

/** The same handoff facts for HTTP reads and legacy snapshot projection. */
export function workspaceTurn(summaries: readonly SessionSummary[]) {
  const owner = selectActionSession(summaries);
  const action = owner?.inferredAction;
  if (action?.kind !== 'reply') {
    return { inferredAction: action?.text };
  }
  return {
    reply: action.text,
    answersAwaitBackgroundWork: owner?.backgroundOnly === true && isSessionSummaryWorking(owner),
    delegatedMerge: action.delegatedMerge,
  };
}

export interface SessionRuntimeState {
  phase: SessionRuntimePhase;
  processState: SessionRuntimeProcessState;
  lastExit?: SessionRuntimeLastExit;
  errorMessage?: string;
  activity: SessionRuntimeActivity;
  work?: SessionWorkState;
  activeHook?: SessionHookActivity;
  updatedAt: string;
}

/**
 * Canonical UI-facing session status, derived from the runtime signals in a
 * fixed precedence order. Both the chat reducer (composer status) and the
 * session tab presenter derive from this single function so their semantics
 * cannot drift apart.
 */
export type SessionUiStatusKind =
  | 'loading'
  | 'starting'
  | 'stopping'
  | 'error'
  | 'unexpected-exit'
  | 'stopped'
  | 'awaiting-input'
  | 'working'
  | 'idle';

export interface SessionUiStatusInput {
  phase: SessionRuntimePhase;
  processState: SessionRuntimeProcessState;
  activity: SessionRuntimeActivity;
  lastExit?: SessionRuntimeLastExit | null;
  pendingRequestType?: PendingRequestType | null;
}

export function deriveSessionUiStatusKind(input: SessionUiStatusInput): SessionUiStatusKind {
  if (input.phase === 'loading' || input.phase === 'starting' || input.phase === 'stopping') {
    return input.phase;
  }
  if (input.phase === 'error') {
    return 'error';
  }
  if (input.processState === 'stopped') {
    return input.lastExit?.unexpected ? 'unexpected-exit' : 'stopped';
  }
  // A blocked prompt still reads as WORKING, so a pending request must win
  // over activity: the agent is waiting on the user, not processing.
  if (input.pendingRequestType) {
    return 'awaiting-input';
  }
  if (input.activity === 'WORKING' || input.phase === 'running') {
    return 'working';
  }
  return 'idle';
}

export function sessionUiStatusKindFromSummary(
  summary: Pick<
    SessionSummary,
    'runtimePhase' | 'processState' | 'activity' | 'lastExit' | 'pendingRequestType'
  >
): SessionUiStatusKind {
  return deriveSessionUiStatusKind({
    phase: summary.runtimePhase,
    processState: summary.processState,
    activity: summary.activity,
    lastExit: summary.lastExit,
    pendingRequestType: summary.pendingRequestType,
  });
}

export function createInitialSessionRuntimeState(): SessionRuntimeState {
  return {
    phase: 'idle',
    processState: 'stopped',
    activity: 'IDLE',
    updatedAt: new Date().toISOString(),
  };
}

function formatUnexpectedExitMessage(lastExit: SessionRuntimeLastExit): string {
  return `Exited unexpectedly${lastExit.code !== null ? ` (code ${lastExit.code})` : ''}`;
}

function resolveSessionRuntimeErrorMessage(
  phase: SessionRuntimePhase,
  errorMessage: string | null | undefined,
  lastExit: SessionRuntimeLastExit | null | undefined
): string | null {
  const trimmedError = errorMessage?.trim();

  if (phase === 'error') {
    if (trimmedError) {
      return trimmedError;
    }
    if (lastExit?.unexpected) {
      return formatUnexpectedExitMessage(lastExit);
    }
    return 'Session entered an error state';
  }

  if (lastExit?.unexpected) {
    return trimmedError || formatUnexpectedExitMessage(lastExit);
  }

  return null;
}

export function getSessionSummaryErrorMessage(
  summary: Pick<SessionSummary, 'runtimePhase' | 'errorMessage' | 'lastExit'>
): string | null {
  return resolveSessionRuntimeErrorMessage(
    summary.runtimePhase,
    summary.errorMessage,
    summary.lastExit
  );
}

export function getSessionRuntimeErrorMessage(
  runtime: Pick<SessionRuntimeState, 'phase' | 'errorMessage' | 'lastExit'>
): string | null {
  return resolveSessionRuntimeErrorMessage(runtime.phase, runtime.errorMessage, runtime.lastExit);
}

export function isSessionSummaryWorking(
  summary: Pick<SessionSummary, 'activity' | 'runtimePhase'>
): boolean {
  // activity tracks prompt/work-in-flight state; runtimePhase tracks process lifecycle.
  // Persisted or merged snapshots can briefly expose only one of these signals.
  return summary.activity === 'WORKING' || summary.runtimePhase === 'running';
}

export function hasWorkingSessionSummary(
  summaries: Pick<SessionSummary, 'activity' | 'runtimePhase'>[]
): boolean {
  return summaries.some((summary) => isSessionSummaryWorking(summary));
}

/**
 * A session that has been spawned but has not yet reported work.
 *
 * `isSessionSummaryWorking` counts only `running`/`WORKING`, so the window
 * between spawning an ACP session and its first activity reads as not-working.
 * Workspace init marks the workspace READY while that spawn is still in flight,
 * so without this the card falls to the idle column mid-launch.
 */
export function hasStartingSessionSummary(
  summaries: Pick<SessionSummary, 'runtimePhase'>[]
): boolean {
  return summaries.some(
    (summary) => summary.runtimePhase === 'starting' || summary.runtimePhase === 'loading'
  );
}

/** A session still running background tasks it started, shells included. */
export function hasBackgroundWorkSessionSummary(
  summaries: Pick<SessionSummary, 'backgroundTaskCount'>[]
): boolean {
  return summaries.some((summary) => (summary.backgroundTaskCount ?? 0) > 0);
}

/** Background tasks any session started, or a dev server whose process is live. */
export function hasWorkspaceBackgroundProcesses(input: {
  sessionSummaries: Pick<SessionSummary, 'backgroundTaskCount'>[];
  runScriptStatus: RunScriptStatus | null | undefined;
}): boolean {
  return (
    hasBackgroundWorkSessionSummary(input.sessionSummaries) ||
    input.runScriptStatus === 'STARTING' ||
    input.runScriptStatus === 'RUNNING' ||
    input.runScriptStatus === 'STOPPING'
  );
}

export function findWorkspaceSessionRuntimeError(
  summaries: SessionSummary[] | undefined
): { sessionId: string; message: string } | null {
  if (!summaries || summaries.length === 0) {
    return null;
  }

  for (const summary of summaries) {
    // A provider limit can leave the runtime running while the prompt has already failed.
    const message =
      (summary.backgroundOnly && summary.errorMessage?.trim()) ||
      getSessionSummaryErrorMessage(summary);
    if (message) {
      return {
        sessionId: summary.sessionId,
        message,
      };
    }
  }

  return null;
}
