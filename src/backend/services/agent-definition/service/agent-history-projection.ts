import { ApplicationError } from '@/backend/lib/application-error';
import { publicEvaluationExplanation } from '@/backend/services/agent-definition/resources/agent-evaluation-explanations';
import type { agentManagementHistoryAccessor } from '@/backend/services/agent-definition/resources/agent-management-history.accessor';
import { SERVICE_TIMEOUT_MS } from '@/backend/services/constants';
import { agentEvaluationHistorySchema, agentRunHistorySchema } from '@/shared/agent-history';
import { agentRunResultSchema } from '@/shared/agent-runtime';
import { initialDeliveryEvidenceSchema } from '@/shared/event-agent-delivery';
import { eventAgentExecutionSchema } from '@/shared/event-agent-launch';
import { eventLaunchPreparationSchema } from '@/shared/event-agent-preparation';
import { slackDeliveryReceiptSchema } from '@/shared/slack-delivery';
import { turnLimitMs } from '@/shared/turn-limit';
import { slackMessagePermalink } from './slack/slack-event-message';

function publicReason(reason: string | null) {
  return reason === null
    ? null
    : /^[A-Z][A-Z0-9_]{0,99}$/.test(reason)
      ? reason
      : 'INVALID_STORED_DATA';
}
const timestamp = (value: Date | null) => value?.toISOString() ?? null;

export function evaluationHistoryProjection(
  row: Awaited<ReturnType<typeof agentManagementHistoryAccessor.evaluations>>[number]
) {
  return agentEvaluationHistorySchema.parse({
    id: row.id,
    eventId: row.eventId,
    triggerId: row.triggerId,
    runRelation: row.runId ? 'ASSOCIATED' : row.coalescedRunId ? 'COALESCED' : null,
    runId: row.runId ?? row.coalescedRunId,
    createdAt: row.createdAt.toISOString(),
    status: row.status,
    reasonCode: publicReason(row.reasonCode),
    explanation: publicEvaluationExplanation(row.explanation),
    definitionRevision: row.definitionRevision,
    triggerRevision: row.triggerRevision,
    activationGeneration: row.activationGeneration,
    attemptCount: row.attemptCount,
    nextAttemptAt: timestamp(row.nextAttemptAt),
    expiresAt: row.expiresAt.toISOString(),
  });
}

export function runHistoryProjection(
  row: Awaited<ReturnType<typeof agentManagementHistoryAccessor.runs>>[number]
) {
  if (row.workspaceId && row.reservedWorkspaceId !== row.workspaceId) {
    throw new ApplicationError('NOT_FOUND', 'The run workspace does not match its reservation.');
  }
  const preparation = eventLaunchPreparationSchema.safeParse(row.launchPreparation);
  const evidence = initialDeliveryEvidenceSchema.safeParse(row.initialDelivery?.evidence);
  const result = agentRunResultSchema.safeParse(row.result);
  const execution = eventAgentExecutionSchema.safeParse(row.effectiveExecution);
  const timeoutMs = turnLimitMs(execution.success ? execution.data.turnLimitMinutes : null);
  const outcome = evidence.success ? evidence.data.outcome : undefined;
  return agentRunHistorySchema.parse({
    context:
      row.contextExpiredAt === null
        ? { state: 'RETAINED' }
        : { version: 1, state: 'EXPIRED', expiredAt: row.contextExpiredAt.toISOString() },
    id: row.id,
    agentId: row.agentDefinitionId,
    triggerId: row.triggerId,
    eventId: row.eventId,
    createdAt: row.createdAt.toISOString(),
    startedAt: timestamp(row.startedAt),
    completedAt: timestamp(row.completedAt),
    status: row.status,
    launchPhase: row.launchPhase,
    reasonCode: publicReason(row.reasonCode),
    attemptCount: row.attemptCount,
    attemptGeneration: row.attemptGeneration,
    nextAttemptAt: timestamp(row.nextAttemptAt),
    expiresAt: timestamp(row.expiresAt),
    setupDeadlineAt:
      preparation.success && preparation.data.setupStartedAt
        ? new Date(
            Date.parse(preparation.data.setupStartedAt) + SERVICE_TIMEOUT_MS.eventWorkspaceSetup
          ).toISOString()
        : null,
    turnDeadlineAt:
      row.initialDelivery?.sendingAt && timeoutMs !== undefined
        ? new Date(row.initialDelivery.sendingAt.getTime() + timeoutMs).toISOString()
        : null,
    preparation: preparation.success ? preparation.data : null,
    delivery: row.initialDelivery
      ? {
          state: row.initialDelivery.state,
          sendingAt: timestamp(row.initialDelivery.sendingAt),
          acceptedAt: timestamp(row.initialDelivery.acceptedAt),
          finishedAt: timestamp(row.initialDelivery.finishedAt),
        }
      : null,
    initialOutcome: outcome ? { result: outcome.result, stopReason: outcome.stopReason } : null,
    result: result.success ? result.data : null,
    ...(row.slackThreadBinding && {
      slackSourceUrl: slackMessagePermalink(
        row.slackThreadBinding.channelId,
        row.slackThreadBinding.messageTs,
        row.slackThreadBinding.threadRootTs
      ),
      slackDeliveries: row.slackThreadBinding.deliveries.flatMap((receipt) => {
        const parsed = slackDeliveryReceiptSchema.safeParse(receipt);
        return parsed.success ? [parsed.data] : [];
      }),
    }),
    reservedWorkspaceId: row.reservedWorkspaceId,
    reservedSessionId: row.reservedSessionId,
    workspaceId: row.workspaceId,
    // Agent management orchestration fills in provenance and status together
    // after the workspace owner verifies the run's reserved origin.
    workspaceState: row.reservedWorkspaceId ? 'RESERVED' : 'UNRESERVED',
    workspaceStatus: null,
  });
}
