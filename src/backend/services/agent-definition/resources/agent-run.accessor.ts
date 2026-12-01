import { randomUUID } from 'node:crypto';
import { configService } from '@/backend/services/config.service';
import {
  agentAdmissionInputSchema,
  agentEvaluationSnapshotSchema,
  agentEvaluationFailureSnapshotSchema,
  agentEventPayloadSchema,
  type AdmissionResult,
  type AgentAdmissionInput,
  type AgentRuntimeReason,
} from '@/shared/agent-runtime';
import { slackReactionSettingsSchema } from '@/shared/schemas/agent-definition.schema';
import type { Prisma } from '@prisma-gen/client';
import { evaluationExplanations } from './agent-evaluation-explanations';
import { ledgerTransaction } from './agent-ledger-transaction';
import {
  eventEligibility,
  compareSlackTimestamps,
  runtimeStateReason,
  runtimeTriggerInclude,
  sameRevisions,
  triggerRevisions,
  type RuntimeTrigger,
} from './agent-runtime-guards';
import { slackReactionPermissions } from './slack/slack-thread-binding.accessor';

type Decision = Prisma.AgentEvaluationGetPayload<{ include: { event: true } }>;
type AdmissionContext = { requested: Decision; trigger: RuntimeTrigger };
type Owner = { owner: Decision; ownerTrigger: RuntimeTrigger };

async function admissionContext(
  tx: Prisma.TransactionClient,
  input: AgentAdmissionInput
): Promise<AdmissionContext | { reason: AgentRuntimeReason }> {
  const requested = await tx.agentEvaluation.findUnique({
    where: { id: input.evaluationId },
    include: { event: true },
  });
  if (!requested) {
    return { reason: 'NOT_FOUND' };
  }
  if (!sameRevisions(requested, input)) {
    return { reason: 'STALE_REVISION' };
  }
  if (requested.status !== 'MATCHED') {
    return { reason: 'NOT_MATCHED' };
  }
  const trigger = await tx.agentTrigger.findUnique({
    where: { id: requested.triggerId },
    include: runtimeTriggerInclude,
  });
  if (
    !trigger ||
    trigger.agentDefinitionId !== requested.agentDefinitionId ||
    trigger.connectionId !== requested.connectionId
  ) {
    return { reason: 'OWNERSHIP_MISMATCH' };
  }
  if (!sameRevisions(triggerRevisions(trigger), input)) {
    return { reason: 'STALE_REVISION' };
  }
  const unavailable =
    runtimeStateReason(trigger) ?? eventEligibility(trigger, requested.event, new Date());
  if (unavailable) {
    return { reason: unavailable };
  }
  return { requested, trigger };
}

async function firstMatchedEvaluation(
  tx: Prisma.TransactionClient,
  requested: Decision,
  trigger: RuntimeTrigger
): Promise<Owner | { reason: AgentRuntimeReason }> {
  // A caller cannot choose context by racing a later trigger's admission.
  const triggers = await tx.agentTrigger.findMany({
    where: {
      agentDefinitionId: requested.agentDefinitionId,
      connectionId: requested.connectionId,
      isEnabled: true,
      isConfigured: true,
      activationState: 'ACTIVE',
      id: { lte: requested.triggerId },
    },
    orderBy: { id: 'asc' },
    include: runtimeTriggerInclude,
  });
  for (const candidate of triggers) {
    const eligibility = eventEligibility(candidate, requested.event, new Date());
    if (eligibility === 'INVALID_STORED_DATA') {
      return { reason: eligibility };
    }
    if (eligibility) {
      continue;
    }
    const decision = await tx.agentEvaluation.findUnique({
      where: {
        eventId_triggerId_definitionRevision_triggerRevision_activationGeneration: {
          eventId: requested.eventId,
          triggerId: candidate.id,
          definitionRevision: requested.definitionRevision,
          triggerRevision: candidate.triggerRevision,
          activationGeneration: candidate.activationGeneration,
        },
      },
      include: { event: true },
    });
    if (!decision) {
      return { reason: 'EARLIER_EVALUATION_PENDING' };
    }
    if (decision.status === 'ERROR') {
      return { reason: 'EARLIER_EVALUATION_ERROR' };
    }
    if (decision.status === 'MATCHED') {
      return { owner: decision, ownerTrigger: candidate };
    }
  }
  return { owner: requested, ownerTrigger: trigger };
}

async function expireWaitingRuns(tx: Prisma.TransactionClient, agentDefinitionId: string) {
  const now = new Date();
  const expired = await tx.agentRun.findMany({
    where: { agentDefinitionId, status: 'QUEUED', expiresAt: { lte: now } },
    select: { id: true },
  });
  const ids = expired.map((run) => run.id);
  await tx.agentRun.updateMany({
    where: { id: { in: ids } },
    data: {
      status: 'CANCELLED',
      launchPhase: 'FINISHED',
      reasonCode: 'QUEUE_EXPIRED',
      completedAt: now,
    },
  });
  await tx.agentInitialDelivery.updateMany({
    where: { runId: { in: ids }, state: 'PENDING' },
    data: { state: 'FINISHED', finishedAt: now },
  });
}

async function reactionReservation(
  tx: Prisma.TransactionClient,
  owner: Decision,
  ownerTrigger: RuntimeTrigger,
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
    ownerTrigger.id,
    owner.connectionId,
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

async function reserveRun(tx: Prisma.TransactionClient, selected: Owner): Promise<AdmissionResult> {
  const { owner, ownerTrigger } = selected;
  const snapshot = agentEvaluationSnapshotSchema.safeParse(owner.configurationSnapshot);
  if (!snapshot.success || snapshot.data.input.eventId !== owner.eventId) {
    return { status: 'REJECTED', reason: 'INVALID_STORED_DATA' };
  }
  const limits = configService.getAgentRuntimeLimits();
  await expireWaitingRuns(tx, owner.agentDefinitionId);
  const reaction = await reactionReservation(tx, owner, ownerTrigger, snapshot.data);
  if (reaction.status === 'INVALID') {
    return { status: 'REJECTED', reason: 'INVALID_STORED_DATA' };
  }
  if (reaction.status === 'COALESCED') {
    return reaction;
  }
  const waiting = await tx.agentRun.count({
    where: { agentDefinitionId: owner.agentDefinitionId, status: 'QUEUED' },
  });
  if (waiting >= limits.waitingPerDefinition) {
    await tx.agentEvaluation.updateMany({
      where: {
        agentDefinitionId: owner.agentDefinitionId,
        eventId: owner.eventId,
        status: 'MATCHED',
      },
      data: {
        status: 'SKIPPED',
        reasonCode: 'QUEUE_OVERFLOW',
        explanation: evaluationExplanations.queueOverflow,
      },
    });
    return { status: 'REJECTED', reason: 'QUEUE_OVERFLOW' };
  }
  const initialMessageId = randomUUID();
  const run = await tx.agentRun.create({
    data: {
      agentDefinitionId: owner.agentDefinitionId,
      triggerId: ownerTrigger.id,
      eventId: owner.eventId,
      idempotencyKey: reaction.status === 'READY' ? reaction.key : `event:${owner.eventId}`,
      // A launch continues the successful evaluation attempt; prior retries consume
      // the same end-to-end budget. The initial claim increments this counter.
      attemptCount: owner.attemptCount - 1,
      definitionRevision: owner.definitionRevision,
      triggerRevision: owner.triggerRevision,
      activationGeneration: owner.activationGeneration,
      definitionSnapshot: snapshot.data.definition,
      triggerSnapshot: snapshot.data.trigger,
      input: snapshot.data.input,
      reservedWorkspaceId: randomUUID(),
      reservedSessionId: randomUUID(),
      initialMessageId,
      expiresAt: new Date(Date.now() + limits.waitingExpiryMs),
      initialDelivery: { create: { sendAttemptId: randomUUID(), messageId: initialMessageId } },
      ...(reaction.status === 'READY' ? { slackThreadBinding: { create: reaction.binding } } : {}),
    },
  });
  await tx.agentEvaluation.updateMany({
    where: {
      agentDefinitionId: owner.agentDefinitionId,
      eventId: owner.eventId,
      status: 'MATCHED',
    },
    data: { runId: run.id },
  });
  return { status: 'ADMITTED', runId: run.id };
}

async function admitRun(value: AgentAdmissionInput): Promise<AdmissionResult> {
  const input = agentAdmissionInputSchema.parse(value);
  return await ledgerTransaction(async (tx) => {
    const context = await admissionContext(tx, input);
    if ('reason' in context) {
      return { status: 'REJECTED', reason: context.reason };
    }
    const { requested, trigger } = context;
    const existing = await tx.agentRun.findUnique({
      where: {
        agentDefinitionId_eventId: {
          agentDefinitionId: requested.agentDefinitionId,
          eventId: requested.eventId,
        },
      },
    });
    if (existing) {
      await tx.agentEvaluation.update({
        where: { id: requested.id },
        data: { runId: existing.id },
      });
      return { status: 'COALESCED', runId: existing.id };
    }
    const overflowed = await tx.agentEvaluation.findFirst({
      where: {
        agentDefinitionId: requested.agentDefinitionId,
        eventId: requested.eventId,
        reasonCode: 'QUEUE_OVERFLOW',
      },
      select: { id: true },
    });
    if (overflowed) {
      await tx.agentEvaluation.update({
        where: { id: requested.id },
        data: {
          status: 'SKIPPED',
          reasonCode: 'QUEUE_OVERFLOW',
          explanation: evaluationExplanations.eventOverflowed,
        },
      });
      return { status: 'REJECTED', reason: 'QUEUE_OVERFLOW' };
    }
    const selected =
      trigger.type === 'SLACK_REACTION'
        ? { owner: requested, ownerTrigger: trigger }
        : await firstMatchedEvaluation(tx, requested, trigger);
    if ('reason' in selected) {
      return { status: 'DEFERRED', reason: selected.reason };
    }
    return reserveRun(tx, selected);
  });
}

export const agentRunAccessor = { admitRun };
