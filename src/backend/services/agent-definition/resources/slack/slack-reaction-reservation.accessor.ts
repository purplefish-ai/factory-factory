import { evaluationExplanations } from '@/backend/services/agent-definition/resources/agent-evaluation-explanations';
import { compareSlackTimestamps } from '@/backend/services/agent-definition/resources/agent-runtime-guards';
import {
  agentEvaluationFailureSnapshotSchema,
  agentEventPayloadSchema,
  type agentEvaluationSnapshotSchema,
} from '@/shared/agent-runtime';
import { slackReactionSettingsSchema } from '@/shared/schemas/agent-definition.schema';
import type { Prisma } from '@prisma-gen/client';
import { slackReactionPermissions } from './slack-thread-binding.accessor';

type ReactionDecision = Prisma.AgentEvaluationGetPayload<{ include: { event: true } }>;

/** Resolve reaction coalescing while admission still holds the ledger transaction. */
export async function prepareSlackReactionReservation(
  tx: Prisma.TransactionClient,
  owner: ReactionDecision,
  snapshot: ReturnType<typeof agentEvaluationSnapshotSchema.parse>
) {
  if (snapshot.trigger.type !== 'SLACK_REACTION') {
    return snapshot.input.slackReaction
      ? { status: 'INVALID' as const }
      : { status: 'LEGACY' as const };
  }
  const payload = agentEventPayloadSchema.safeParse(owner.event.payload);
  const context = snapshot.input.slackReaction;
  if (
    !payload.success ||
    payload.data.provider !== 'SLACK' ||
    payload.data.action !== 'reaction_added' ||
    !context ||
    snapshot.trigger.config.emoji !== payload.data.emoji ||
    snapshot.trigger.config.channelIds[0] !== payload.data.channelId ||
    (snapshot.trigger.config.reactorIds &&
      !snapshot.trigger.config.reactorIds.includes(payload.data.actorId)) ||
    compareSlackTimestamps(context.threadRootTs, payload.data.messageTs) > 0 ||
    compareSlackTimestamps(context.threadRootTs, context.lastContextTs) > 0 ||
    compareSlackTimestamps(context.lastContextTs, payload.data.reactionTs) > 0
  ) {
    return { status: 'INVALID' as const };
  }
  const reaction = payload.data;
  const threadKey = JSON.stringify([
    owner.triggerId,
    owner.connectionId,
    reaction.workspaceId,
    reaction.appId,
    reaction.channelId,
    context.threadRootTs,
    reaction.emoji,
  ]);
  const previous = await tx.agentSlackThreadBinding.findFirst({
    where: { threadKey },
    orderBy: { attempt: 'desc' },
    include: {
      run: {
        select: {
          status: true,
          reasonCode: true,
          workerGeneration: true,
          launchPreparation: true,
          workspaceId: true,
          completedAt: true,
        },
      },
    },
  });
  if (previous) {
    const run = previous.run;
    if (
      run.status !== 'CANCELLED' ||
      (run.reasonCode !== 'QUEUE_EXPIRED' && run.reasonCode !== 'STALE_REVISION') ||
      run.workerGeneration !== 0 ||
      run.launchPreparation !== null ||
      run.workspaceId !== null ||
      !run.completedAt ||
      owner.event.occurredAt <= run.completedAt
    ) {
      await tx.agentEvaluation.update({
        where: { id: owner.id },
        data: {
          status: 'SKIPPED',
          reasonCode: 'REACTION_COALESCED',
          explanation: evaluationExplanations.reactionCoalesced,
          coalescedRunId: previous.runId,
          configurationSnapshot: agentEvaluationFailureSnapshotSchema.parse({
            version: 1,
            kind: 'NON_DISPATCHING',
            definition: {
              name: snapshot.definition.name,
              instructions: snapshot.definition.instructions,
              isEnabled: snapshot.definition.isEnabled,
              executionConfig: snapshot.definition.executionConfig,
            },
            trigger: snapshot.trigger,
            input: { version: 1, eventId: owner.eventId, context: [] },
          }),
        },
      });
      return { status: 'COALESCED' as const, runId: previous.runId };
    }
  }
  const settings =
    snapshot.definition.slackReactionSettings ?? slackReactionSettingsSchema.parse({ version: 1 });
  const attempt = (previous?.attempt ?? 0) + 1;
  return {
    status: 'READY' as const,
    key: `slack-thread:${JSON.stringify([threadKey, attempt])}`,
    binding: {
      threadKey,
      attempt,
      connectionId: owner.connectionId,
      workspaceId: reaction.workspaceId,
      appId: reaction.appId,
      channelId: reaction.channelId,
      threadRootTs: context.threadRootTs,
      messageTs: reaction.messageTs,
      reactionTs: reaction.reactionTs,
      emoji: reaction.emoji,
      reactorId: reaction.actorId,
      ...slackReactionPermissions(snapshot.trigger.config, settings),
    },
  };
}
