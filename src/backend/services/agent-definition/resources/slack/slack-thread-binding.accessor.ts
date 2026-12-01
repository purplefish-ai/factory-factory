import { prisma } from '@/backend/db';
import {
  permanentRuntimeStateReason,
  rawTriggerInput,
  runtimeTriggerInclude,
} from '@/backend/services/agent-definition/resources/agent-runtime-guards';
import { agentActivationBoundarySchema } from '@/shared/agent-runtime';
import {
  agentTriggerInputSchema,
  slackReactionSettingsSchema,
  type AgentTriggerInput,
} from '@/shared/schemas/agent-definition.schema';
import type { AgentSlackThreadBinding, Prisma } from '@prisma-gen/client';

type ReactionConfig = Extract<AgentTriggerInput, { type: 'SLACK_REACTION' }>['config'];
type Settings = ReturnType<typeof slackReactionSettingsSchema.parse>;

export function slackReactionPermissions(config: ReactionConfig, settings: Settings) {
  return {
    canReply:
      (config.replyPolicy === 'INHERIT' ? settings.defaultReplyPolicy : config.replyPolicy) ===
      'THREAD',
    notifyOutcome: settings.notifyOutcome,
    notifyQuestion: settings.notifyQuestion,
  };
}

const include = {
  run: {
    select: {
      workspaceId: true,
      reservedWorkspaceId: true,
      trigger: { include: runtimeTriggerInclude },
    },
  },
} as const;
type BindingRow = Prisma.AgentSlackThreadBindingGetPayload<{ include: typeof include }>;
type RoutingBinding = Pick<
  AgentSlackThreadBinding,
  | 'id'
  | 'runId'
  | 'connectionId'
  | 'workspaceId'
  | 'appId'
  | 'channelId'
  | 'threadRootTs'
  | 'messageTs'
  | 'reactionTs'
  | 'emoji'
  | 'reactorId'
  | 'canReply'
  | 'notifyOutcome'
  | 'notifyQuestion'
> & { triggerLabel: string };
export type CurrentSlackThreadRoute = RoutingBinding & {
  /** Run reservation only. Orchestration verifies live workspace provenance. */
  workspaceLink: { projectId: string; workspaceId: string } | null;
};

function currentRouting(binding: BindingRow): CurrentSlackThreadRoute | null {
  const { run } = binding;
  const trigger = run.trigger;
  if (!trigger || permanentRuntimeStateReason(trigger)) {
    return null;
  }
  const config = agentTriggerInputSchema.safeParse(rawTriggerInput(trigger));
  const settings = slackReactionSettingsSchema.safeParse(
    trigger.agentDefinition.slackReactionSettings ?? { version: 1 }
  );
  const boundary = agentActivationBoundarySchema.safeParse(trigger.activationBoundary);
  if (
    !config.success ||
    config.data.type !== 'SLACK_REACTION' ||
    config.data.connectionId !== binding.connectionId ||
    config.data.config.channelIds[0] !== binding.channelId ||
    config.data.config.emoji !== binding.emoji ||
    (config.data.config.reactorIds && !config.data.config.reactorIds.includes(binding.reactorId)) ||
    !settings.success ||
    !boundary.success ||
    boundary.data.provider !== 'SLACK' ||
    boundary.data.workspaceId !== binding.workspaceId ||
    boundary.data.appId !== binding.appId ||
    !boundary.data.channels.some(({ channelId }) => channelId === binding.channelId) ||
    // Removing the app token also clears the verified app ID. Keep delivery
    // tied to the active installation rather than the residual bot token.
    trigger.connection?.provider !== 'SLACK' ||
    trigger.connection.appId !== binding.appId ||
    trigger.connection.externalId !== binding.workspaceId ||
    !trigger.connection.appCredentialsEncrypted
  ) {
    return null;
  }
  const current = slackReactionPermissions(config.data.config, settings.data);
  return {
    id: binding.id,
    runId: binding.runId,
    connectionId: binding.connectionId,
    workspaceId: binding.workspaceId,
    appId: binding.appId,
    channelId: binding.channelId,
    threadRootTs: binding.threadRootTs,
    messageTs: binding.messageTs,
    reactionTs: binding.reactionTs,
    emoji: binding.emoji,
    reactorId: binding.reactorId,
    canReply: binding.canReply && current.canReply,
    notifyOutcome: binding.notifyOutcome && current.notifyOutcome,
    notifyQuestion: binding.notifyQuestion && current.notifyQuestion,
    triggerLabel: trigger.description,
    workspaceLink:
      run.workspaceId && run.workspaceId === run.reservedWorkspaceId
        ? { projectId: trigger.agentDefinition.projectId, workspaceId: run.workspaceId }
        : null,
  };
}

export const slackThreadBindingAccessor = {
  routeForSession(sessionId: string): Promise<CurrentSlackThreadRoute | null> {
    return prisma.$transaction(async (tx) => {
      const binding = await tx.agentSlackThreadBinding.findFirst({
        where: { run: { reservedSessionId: sessionId } },
        include,
      });
      return binding ? currentRouting(binding) : null;
    });
  },
  routeForRun(runId: string): Promise<CurrentSlackThreadRoute | null> {
    return prisma.$transaction(async (tx) => {
      const binding = await tx.agentSlackThreadBinding.findUnique({ where: { runId }, include });
      return binding ? currentRouting(binding) : null;
    });
  },
};
