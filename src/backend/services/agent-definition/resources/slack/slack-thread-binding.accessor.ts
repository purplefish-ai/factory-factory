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

type Tx = Prisma.TransactionClient;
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
    include: {
      trigger: { include: runtimeTriggerInclude },
      workspace: { select: { id: true, status: true, projectId: true } },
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
export type CurrentSlackThreadBinding = RoutingBinding & { ffWorkspaceId: string };
type CurrentSlackThreadBindingForRun = RoutingBinding & { ffWorkspaceId: string | null };

function currentRouting(binding: BindingRow): RoutingBinding | null {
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
  };
}

async function linkedWorkspace(tx: Tx, binding: BindingRow, sessionId?: string) {
  const { run } = binding;
  const workspace = run.workspace;
  const projectId = run.trigger?.agentDefinition.projectId;
  if (
    workspace?.status !== 'READY' ||
    workspace.projectId !== projectId ||
    run.reservedWorkspaceId !== workspace.id
  ) {
    return null;
  }
  const origin = await tx.workspaceLaunchOrigin.findUnique({ where: { runId: run.id } });
  if (origin?.workspaceId !== workspace.id || origin.projectId !== projectId) {
    return null;
  }
  if (sessionId) {
    const session = await tx.agentSession.findUnique({
      where: { id: sessionId },
      select: { workspaceId: true },
    });
    const sessionOrigin = await tx.agentSessionLaunchOrigin.findUnique({
      where: { runId: run.id },
      select: { sessionId: true, workspaceId: true },
    });
    if (
      session?.workspaceId !== workspace.id ||
      sessionOrigin?.sessionId !== sessionId ||
      sessionOrigin.workspaceId !== workspace.id
    ) {
      return null;
    }
  }
  return workspace.id;
}

export const slackThreadBindingAccessor = {
  readCurrent(sessionId: string): Promise<CurrentSlackThreadBinding | null> {
    return prisma.$transaction(async (tx) => {
      const binding = await tx.agentSlackThreadBinding.findFirst({
        where: { run: { reservedSessionId: sessionId } },
        include,
      });
      if (!binding) {
        return null;
      }
      const routing = currentRouting(binding);
      const ffWorkspaceId = routing && (await linkedWorkspace(tx, binding, sessionId));
      return routing && ffWorkspaceId ? { ...routing, ffWorkspaceId } : null;
    });
  },
  readCurrentForRun(runId: string): Promise<CurrentSlackThreadBindingForRun | null> {
    return prisma.$transaction(async (tx) => {
      const binding = await tx.agentSlackThreadBinding.findUnique({ where: { runId }, include });
      if (!binding) {
        return null;
      }
      const routing = currentRouting(binding);
      return routing ? { ...routing, ffWorkspaceId: await linkedWorkspace(tx, binding) } : null;
    });
  },
};
