import { ApplicationError } from '@/backend/lib/application-error';
import { collectionFor } from '@/shared/agent-collection';
import type { AgentSpecification } from '@/shared/agent-proposal';
import {
  agentExecutionConfigSchema,
  agentTriggerInputSchema,
  slackReactionSettingsSchema,
} from '@/shared/schemas/agent-definition.schema';
import { type AgentTrigger, Prisma } from '@prisma-gen/client';
import { evaluationExplanations } from './agent-evaluation-explanations';
import { cancelQueuedRuns, pauseTriggers } from './agent-trigger-pause';
import { retainRegisteredSlackThreads } from './slack/slack-followup.accessor';

async function pauseRemovedTriggers(
  tx: Prisma.TransactionClient,
  current: Prisma.AgentDefinitionGetPayload<{ include: { triggers: true } }>,
  retained: Set<string>,
  executionChanged: boolean
) {
  const pausedIds: string[] = [];
  for (const removed of current.triggers.filter((trigger) => !retained.has(trigger.id))) {
    if (
      removed.isConfigured === false &&
      !(executionChanged || removed.isEnabled) &&
      removed.activationState === 'PAUSED'
    ) {
      continue;
    }
    pausedIds.push(removed.id);
    await tx.agentTrigger.update({
      where: { id: removed.id },
      data: { isConfigured: false, triggerRevision: { increment: 1 } },
    });
  }
  return pausedIds;
}

function triggerSettingsChanged(
  previous: AgentTrigger,
  settings: AgentSpecification['triggers'][number]
) {
  const before = agentTriggerInputSchema.safeParse({
    type: previous.type,
    connectionId: previous.connectionId,
    description: previous.description,
    filterInstructions: previous.filterInstructions,
    config: previous.config,
    isEnabled: false,
  });
  return (
    !(previous.isConfigured && before.success) ||
    JSON.stringify(before.data) !==
      JSON.stringify(agentTriggerInputSchema.parse({ ...settings, isEnabled: false }))
  );
}

function retiringSlackTriggers(
  current: AgentTrigger[],
  next: Array<AgentSpecification['triggers'][number] & { id: string }>,
  executionChanged: boolean,
  hadForwarding?: boolean
) {
  if (!hadForwarding) {
    return [];
  }
  const nextById = new Map(next.map((trigger) => [trigger.id, trigger]));
  return current
    .filter((trigger) => {
      const settings = nextById.get(trigger.id);
      return (
        trigger.type === 'SLACK_REACTION' &&
        (executionChanged || !settings || triggerSettingsChanged(trigger, settings))
      );
    })
    .map(({ id }) => id);
}

/** Authoring's literal paused flags are not runtime activation state. */
async function reviseDefinition(
  tx: Prisma.TransactionClient,
  definitionId: string,
  definition: Omit<AgentSpecification, 'triggers'>,
  triggers: Array<AgentSpecification['triggers'][number] & { id: string }>
) {
  const current = await tx.agentDefinition.findUniqueOrThrow({
    where: { id: definitionId },
    include: { triggers: true },
  });
  assertManagementRevision(current.managementRevision);
  const previousExecution = agentExecutionConfigSchema.safeParse(current.executionConfig);
  const previousReaction = slackReactionSettingsSchema
    .nullable()
    .safeParse(current.slackReactionSettings);
  const executionChanged =
    !(previousExecution.success && previousReaction.success) ||
    current.instructions !== definition.instructions ||
    JSON.stringify(previousExecution.data) !== JSON.stringify(definition.executionConfig) ||
    JSON.stringify(previousReaction.data) !==
      JSON.stringify(definition.slackReactionSettings ?? null);
  await retainRegisteredSlackThreads(
    tx,
    retiringSlackTriggers(
      current.triggers,
      triggers,
      executionChanged,
      previousReaction.data?.forwardThreadReplies
    )
  );
  await tx.agentDefinition.update({
    where: { id: definitionId },
    data: {
      ...definition,
      slackReactionSettings: definition.slackReactionSettings ?? Prisma.DbNull,
      managementRevision: { increment: 1 },
      ...(executionChanged ? { definitionRevision: { increment: 1 } } : {}),
    },
  });
  const retained = new Set(triggers.map((trigger) => trigger.id));
  const pausedIds = new Set<string>();
  for (const trigger of triggers) {
    const previous = current.triggers.find((candidate) => candidate.id === trigger.id);
    const { id, ...settings } = trigger;
    if (!previous) {
      await tx.agentTrigger.create({
        data: {
          ...settings,
          id,
          agentDefinitionId: definitionId,
          isConfigured: true,
          isEnabled: false,
        },
      });
      continue;
    }
    const changed = triggerSettingsChanged(previous, settings);
    if (!(changed || executionChanged)) {
      continue;
    }
    pausedIds.add(id);
    // The immediate candidate scan will no longer revisit this trigger.
    if (changed && collectionFor(settings)) {
      await tx.agentEvaluation.updateMany({
        where: {
          triggerId: id,
          runId: null,
          batch: null,
          OR: [{ status: 'MATCHED' }, { status: 'ERROR', nextAttemptAt: { not: null } }],
        },
        data: {
          status: 'SKIPPED',
          reasonCode: 'STALE_REVISION',
          nextAttemptAt: null,
          explanation: evaluationExplanations.pendingIneligible,
        },
      });
    }
    await tx.agentTrigger.update({
      where: { id },
      data: {
        ...settings,
        isConfigured: true,
        ...(changed ? { triggerRevision: { increment: 1 } } : {}),
      },
    });
  }
  for (const id of await pauseRemovedTriggers(tx, current, retained, executionChanged)) {
    pausedIds.add(id);
  }
  await pauseTriggers(tx, { id: { in: [...pausedIds] } });
  if (executionChanged) {
    // Execution edits also invalidate queued work that no paused trigger owns.
    await cancelQueuedRuns(tx, { agentDefinitionId: definitionId });
  }
}

export const agentRevisionAccessor = { reviseDefinition };

function assertManagementRevision(revision: number) {
  if (revision >= 2_147_483_647) {
    throw new ApplicationError('CONFLICT', 'The management revision is exhausted.');
  }
}
