import { z } from 'zod';
import { configService } from '@/backend/services/config.service';
import { hasSecretQuestion, isSecretQuestion } from '@/shared/acp-protocol/question-input';
import { hasAgentBackgroundWork } from '@/shared/acp-protocol/subagents';
import type { SessionStatus as DbSessionStatus } from '@/shared/core';
import {
  getAskUserQuestions,
  getPendingRequestType,
  isAsyncQuestionForm,
  type PendingRequestSummaryInput,
  type PendingRequestType,
} from '@/shared/pending-request-types';
import {
  hasWorkingSessionSummary as hasWorkingRuntimeSessionSummary,
  isSessionSummaryWorking as isRuntimeSessionSummaryWorking,
  type SessionRuntimeState,
  type SessionSummary,
} from '@/shared/session-runtime';
import { WorkspaceSessionSummarySchema } from '@/shared/workspace-summary';

type TurnRuntime = Pick<SessionRuntimeState, 'phase' | 'work'>;

function isBackgroundOnly({ phase, work }: TurnRuntime): boolean {
  return phase === 'running' && work?.promptInFlight === false && hasAgentBackgroundWork(work);
}

/** Called for completed replies. Live jobs can keep the runtime running between prompts. */
export function canInferTurnAction(runtime: TurnRuntime): boolean {
  return (runtime.phase === 'idle' && !runtime.work?.promptInFlight) || isBackgroundOnly(runtime);
}

interface SessionLike {
  id: string;
  name: string | null;
  workflow: string | null;
  model: string | null;
  provider?: 'CLAUDE' | 'CODEX';
  codexAccountId?: string | null;
  claudeAccountId?: string | null;
  status: DbSessionStatus;
  actionTurnId?: string | null;
  inferredAction?: unknown;
  attentionDismissal?: unknown;
}

const dismissalSchema = z.object({
  turnId: z.string().nullable(),
  key: z.string().nullable(),
});

function pendingTarget(
  request: PendingRequestSummaryInput | undefined,
  type: PendingRequestType | null
): SessionSummary['pendingTarget'] {
  if (!request?.requestId || !request.timestamp) {
    return null;
  }
  const { requestId, timestamp, input, elicitation } = request;
  const question = type === 'user_question';
  const preview =
    question && input && !isSecretQuestion(input) && !hasSecretQuestion(input)
      ? getAskUserQuestions(input)[0]
          ?.question.trim()
          .replace(/\s+/g, ' ')
          .slice(0, 120)
          .replace(/[\uD800-\uDBFF]$/, '')
      : null;
  return {
    requestId,
    timestamp,
    delivery: question && isAsyncQuestionForm(elicitation, input) ? 'async' : 'blocking',
    preview: preview ?? null,
  };
}

/** The live request and runtime are independent, including during streaming. */
export function buildWorkspaceSessionSummaries(
  sessions: SessionLike[],
  getRuntimeSnapshot: (sessionId: string) => SessionRuntimeState,
  pendingRequests: ReadonlyMap<string, PendingRequestSummaryInput>
): SessionSummary[] {
  return sessions.map((session) => {
    const runtime = getRuntimeSnapshot(session.id);
    const pendingRequest = pendingRequests.get(session.id);
    const pendingRequestType = pendingRequest ? getPendingRequestType(pendingRequest) : null;
    const dismissal = dismissalSchema.safeParse(session.attentionDismissal).data;
    const action =
      !pendingRequest &&
      session.inferredAction &&
      (!session.actionTurnId || dismissal?.turnId !== session.actionTurnId)
        ? WorkspaceSessionSummarySchema.shape.inferredAction.safeParse(session.inferredAction).data
        : null;
    const inferredAction =
      action && (action.kind === 'reply' || configService.getWorkspaceMetadataConfig().enabled)
        ? action
        : null;
    const backgroundTaskCount = runtime.work?.backgroundTasks.length ?? 0;
    return {
      sessionId: session.id,
      name: session.name,
      workflow: session.workflow,
      model: session.model,
      provider: session.provider,
      ...(session.codexAccountId !== undefined ? { codexAccountId: session.codexAccountId } : {}),
      ...(session.claudeAccountId ? { claudeAccountId: session.claudeAccountId } : {}),
      persistedStatus: session.status,
      runtimePhase: runtime.phase,
      processState: runtime.processState,
      activity: runtime.activity,
      updatedAt: runtime.updatedAt,
      lastExit: runtime.lastExit ?? null,
      errorMessage: runtime.errorMessage ?? null,
      pendingRequestType,
      ...(dismissal?.key && { dismissedAttentionKey: dismissal.key }),
      ...(inferredAction
        ? { inferredAction: { ...inferredAction, turnId: session.actionTurnId ?? undefined } }
        : {}),
      pendingTarget: pendingTarget(pendingRequest, pendingRequestType),
      ...(isBackgroundOnly(runtime) ? { backgroundOnly: true } : {}),
      ...(backgroundTaskCount > 0 ? { backgroundTaskCount } : {}),
    };
  });
}

export function isSessionSummaryWorking(summary: SessionSummary): boolean {
  return isRuntimeSessionSummaryWorking(summary);
}

export function hasWorkingSessionSummary(summaries: SessionSummary[]): boolean {
  return hasWorkingRuntimeSessionSummary(summaries);
}
