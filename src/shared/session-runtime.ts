import type { RunScriptStatus, SessionStatus } from '@/shared/core';
import type { SessionHookActivity } from './acp-protocol/runtime-observation';
import type { AcpBackgroundTask } from './acp-protocol/subagents';
import type { PendingRequestType } from './pending-request-types';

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
  /** The interactive request blocking this session on the user, if any. */
  pendingRequestType?: PendingRequestType | null;
  /**
   * Background tasks the agent started that are still running, shells
   * included. Shells never make a session working, but they are still
   * processes the workspace owns.
   */
  backgroundTaskCount?: number;
}

export interface SessionWorkState {
  controlRuntimeId?: string;
  promptInFlight: boolean;
  backgroundTasks: AcpBackgroundTask[];
  runningSubagents: number;
  activeGoals: number;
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
    const message = getSessionSummaryErrorMessage(summary);
    if (message) {
      return {
        sessionId: summary.sessionId,
        message,
      };
    }
  }

  return null;
}
