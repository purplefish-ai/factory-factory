import { z } from 'zod';
import { prisma } from '@/backend/db';
import {
  permanentRuntimeStateReason,
  rawTriggerInput,
  runtimeTriggerInclude,
  triggerRevisions,
} from '@/backend/services/agent-definition/resources/agent-runtime-guards';
import { agentActivationBoundarySchema } from '@/shared/agent-runtime';
import { eventWorkspaceIdentitySchema } from '@/shared/event-agent-launch';
import {
  agentTriggerInputSchema,
  slackProviderTimestampSchema,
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
      reservedSessionId: true,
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

export type SlackFollowupAddress = Pick<
  AgentSlackThreadBinding,
  'connectionId' | 'workspaceId' | 'appId' | 'channelId' | 'threadRootTs'
>;

export type SlackFollowupRoute = CurrentSlackThreadRoute &
  ReturnType<typeof triggerRevisions> & {
    workspaceLink: NonNullable<CurrentSlackThreadRoute['workspaceLink']>;
    sessionId: string;
    deliveryKey: string;
    installationRevision: number;
    noticeTs: string | null;
    reactorIds?: readonly string[];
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

const followupInclude = {
  ...include,
  deliveries: {
    where: { lane: 'FOLLOWUP_NOTICE' },
    select: {
      deliveryKey: true,
      status: true,
      slackChannelId: true,
      slackMessageTs: true,
      updatedAt: true,
    },
  },
} as const;
type FollowupRow = Prisma.AgentSlackThreadBindingGetPayload<{ include: typeof followupInclude }>;

function currentFollowup(row: FollowupRow): SlackFollowupRoute | null {
  const route = currentRouting(row);
  const { trigger, reservedSessionId } = row.run;
  if (!(route?.workspaceLink && trigger?.connection && reservedSessionId)) {
    return null;
  }
  const settings = slackReactionSettingsSchema.safeParse(
    trigger.agentDefinition.slackReactionSettings
  );
  const config = agentTriggerInputSchema.safeParse(rawTriggerInput(trigger));
  if (
    !(
      settings.success &&
      settings.data.forwardThreadReplies &&
      config.data?.type === 'SLACK_REACTION'
    )
  ) {
    return null;
  }
  const installationRevision = trigger.connection.slackFollowupRevision;
  const deliveryKey = `${trigger.activationGeneration}:${trigger.triggerRevision}:${installationRevision}`;
  const notice = row.deliveries.find(
    (receipt) =>
      receipt.deliveryKey === deliveryKey &&
      receipt.status === 'SENT' &&
      receipt.slackChannelId === route.channelId
  );
  return {
    ...route,
    ...triggerRevisions(trigger),
    workspaceLink: route.workspaceLink,
    sessionId: reservedSessionId,
    installationRevision,
    deliveryKey,
    noticeTs: slackProviderTimestampSchema.safeParse(notice?.slackMessageTs).data ?? null,
    reactorIds: config.data.config.reactorIds,
  };
}

function followupCandidates(rows: FollowupRow[]) {
  return rows.flatMap((row) => {
    const candidate = currentFollowup(row);
    return candidate ? [candidate] : [];
  });
}

/** Reads the same durable launch proofs as the orchestration reader, under the inbox lock. */
async function hasLiveFollowupOrigin(tx: Prisma.TransactionClient, route: SlackFollowupRoute) {
  const { workspaceId, projectId } = route.workspaceLink;
  const [workspace, origin, session, sessionOrigin] = await Promise.all([
    tx.workspace.findUnique({
      where: { id: workspaceId },
      select: { status: true, projectId: true, creationSource: true, creationMetadata: true },
    }),
    tx.workspaceLaunchOrigin.findUnique({ where: { runId: route.runId } }),
    tx.agentSession.findUnique({ where: { id: route.sessionId }, select: { workspaceId: true } }),
    tx.agentSessionLaunchOrigin.findUnique({ where: { runId: route.runId } }),
  ]);
  const identity = eventWorkspaceIdentitySchema.safeParse(workspace?.creationMetadata);
  return (
    workspace?.status === 'READY' &&
    workspace.projectId === projectId &&
    workspace.creationSource === 'EVENT_AGENT' &&
    identity.data?.runId === route.runId &&
    identity.data.reservedSessionId === route.sessionId &&
    origin?.workspaceId === workspaceId &&
    origin.projectId === projectId &&
    session?.workspaceId === workspaceId &&
    sessionOrigin?.workspaceId === workspaceId &&
    sessionOrigin.sessionId === route.sessionId
  );
}

async function liveFollowups(tx: Prisma.TransactionClient, candidates: SlackFollowupRoute[]) {
  const live = await Promise.all(
    candidates.map((candidate) => hasLiveFollowupOrigin(tx, candidate))
  );
  return candidates.filter((_, index) => live[index]);
}

export async function currentFollowupThreads(tx: Prisma.TransactionClient, triggerIds: string[]) {
  if (!triggerIds.length) {
    return [];
  }
  return followupCandidates(
    await tx.agentSlackThreadBinding.findMany({
      where: { run: { triggerId: { in: triggerIds }, workspaceId: { not: null } } },
      include: followupInclude,
    })
  );
}

function recentlyArchivedFollowup(row: FollowupRow, earliestReceiptAt: Date) {
  const { trigger, workspaceId, reservedWorkspaceId, reservedSessionId } = row.run;
  const project = trigger?.agentDefinition.project;
  if (
    !(trigger && project?.isArchived) ||
    project.updatedAt <= earliestReceiptAt ||
    trigger.activationState !== 'ACTIVE' ||
    !workspaceId ||
    workspaceId !== reservedWorkspaceId ||
    !reservedSessionId
  ) {
    return false;
  }
  const settings = slackReactionSettingsSchema.safeParse(
    trigger.agentDefinition.slackReactionSettings
  );
  return settings.data?.forwardThreadReplies === true;
}

export async function loadSlackFollowupRoutes(
  tx: Prisma.TransactionClient,
  address: SlackFollowupAddress,
  earliestReceiptAt: Date
) {
  const rows = await tx.agentSlackThreadBinding.findMany({
    where: address,
    include: followupInclude,
  });
  const candidates = followupCandidates(rows);
  return {
    registered:
      candidates.length > 0 ||
      rows.some(
        (row) =>
          recentlyArchivedFollowup(row, earliestReceiptAt) ||
          row.deliveries.some((receipt) => receipt.updatedAt > earliestReceiptAt)
      ),
    candidates: await liveFollowups(tx, candidates),
  };
}

export async function readSlackFollowupRoute(tx: Prisma.TransactionClient, bindingId: string) {
  const row = await tx.agentSlackThreadBinding.findUnique({
    where: { id: bindingId },
    include: followupInclude,
  });
  const candidate = row ? currentFollowup(row) : null;
  return candidate && (await hasLiveFollowupOrigin(tx, candidate)) ? candidate : null;
}

export function listSlackFollowupNotices(now: Date, after?: string) {
  const limit = 20;
  return prisma.$transaction(async (tx) => {
    const ids = z.array(z.object({ id: z.string() })).parse(
      await tx.$queryRaw`
      SELECT b."id" FROM "AgentSlackThreadBinding" b
      JOIN "AgentRun" r ON r."id" = b."runId"
      JOIN "AgentTrigger" t ON t."id" = r."triggerId"
      JOIN "AgentDefinition" a ON a."id" = t."agentDefinitionId"
      JOIN "Project" p ON p."id" = a."projectId"
      JOIN "AgentConnection" c ON c."id" = b."connectionId"
      JOIN "Workspace" w ON w."id" = r."workspaceId"
        WHERE b."id" > ${after ?? ''}
          AND r."workspaceId" = r."reservedWorkspaceId" AND r."reservedSessionId" IS NOT NULL
        AND w."status" = 'READY' AND t."type" = 'SLACK_REACTION'
        AND t."isConfigured" = 1 AND t."isEnabled" = 1 AND t."activationState" = 'ACTIVE'
        AND a."isEnabled" = 1 AND p."isArchived" = 0
        AND json_extract(a."validatedIntent", '$.definitionRevision') = a."definitionRevision"
        AND json_extract(a."slackReactionSettings", '$.forwardThreadReplies') = 1
        AND c."isEnabled" = 1 AND c."appCredentialsEncrypted" IS NOT NULL
        AND c."credentialsEncrypted" IS NOT NULL AND c."externalId" = b."workspaceId"
        AND c."appId" = b."appId" AND t."connectionId" = c."id"
        AND NOT EXISTS (
          SELECT 1 FROM "AgentSlackDelivery" n WHERE n."bindingId" = b."id"
            AND n."lane" = 'FOLLOWUP_NOTICE'
            AND n."deliveryKey" = (t."activationGeneration" || ':' || t."triggerRevision" || ':' || c."slackFollowupRevision")
            AND (n."status" != 'RETRYABLE' OR n."nextAttemptAt" IS NULL OR n."nextAttemptAt" > ${now})
        )
      ORDER BY b."id" LIMIT ${limit}
    `
    );
    if (ids.length === 0) {
      return { candidates: [], nextCursor: null };
    }
    const rows = await tx.agentSlackThreadBinding.findMany({
      where: { id: { in: ids.map(({ id }) => id) } },
      orderBy: { id: 'asc' },
      include: followupInclude,
    });
    const candidates = await liveFollowups(tx, followupCandidates(rows));
    return { candidates, nextCursor: ids.length === limit ? (ids.at(-1)?.id ?? null) : null };
  });
}
