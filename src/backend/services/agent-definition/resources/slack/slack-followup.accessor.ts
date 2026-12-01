import { z } from 'zod';
import { prisma } from '@/backend/db';
import { ledgerTransaction } from '@/backend/services/agent-definition/resources/agent-ledger-transaction';
import {
  compareSlackTimestamps,
  sameRevisions,
} from '@/backend/services/agent-definition/resources/agent-runtime-guards';
import type { AgentEventPayload } from '@/shared/agent-runtime';
import type { AgentSlackFollowup, Prisma } from '@prisma-gen/client';
import {
  currentFollowupThreads,
  listSlackFollowupNotices,
  loadSlackFollowupRoutes,
  readSlackFollowupRoute,
  type SlackFollowupAddress,
  type SlackFollowupOriginMatcher,
  type SlackFollowupRoute,
} from './slack-thread-binding.accessor';

const DELIVERY_WINDOW_MS = 24 * 60 * 60 * 1000;
const IDENTITY_WINDOW_MS = 7 * DELIVERY_WINDOW_MS;
const LEASE_MS = 60_000;
const MAINTENANCE_BATCH = 100;
const idRow = z.object({ id: z.string() });
const reasonCode = z.string().regex(/^[A-Z][A-Z0-9_]{0,99}$/);
const activeInboxStates = ['PENDING', 'PROCESSING'];
const registrationStatus = 'REGISTERED';
const payloadCleared = { actorId: null, sourceUrl: null, text: null } as const;

type SlackFollowupEvent = {
  connectionId: string;
  providerEventId: string;
  payload: Extract<AgentEventPayload, { provider: 'SLACK'; action: 'message' }>;
};

type Admission = {
  event: SlackFollowupEvent;
  candidates: readonly SlackFollowupRoute[];
  selection: SlackFollowupRoute | null;
  reason: string | null;
  now: Date;
};

export type SlackFollowupItem = SlackFollowupAddress & {
  id: string;
  attemptGeneration: number;
  bindingId: string;
  runId: string;
  sessionId: string;
  definitionRevision: number;
  triggerRevision: number;
  activationGeneration: number;
  installationRevision: number;
  replyTs: string;
  actorId: string;
  sourceUrl: string;
  text: string;
};

type Settlement = {
  status: 'DELIVERED' | 'SKIPPED' | 'UNCERTAIN' | 'RETRY';
  reason: string | null;
  retryAt?: Date;
};

function addressOf(row: SlackFollowupAddress): SlackFollowupAddress {
  return {
    connectionId: row.connectionId,
    workspaceId: row.workspaceId,
    appId: row.appId,
    channelId: row.channelId,
    threadRootTs: row.threadRootTs,
  };
}

function canonicalTimestamp(timestamp: string) {
  const [seconds = '', fraction = ''] = timestamp.split('.');
  return `${BigInt(seconds)}.${fraction.replace(/0+$/, '') || '0'}`;
}

function replyIdentity(address: SlackFollowupAddress, replyTs: string) {
  const { connectionId, workspaceId, appId, channelId } = address;
  return { connectionId, workspaceId, appId, channelId, replyTs };
}

/** Retains opted-in routing before Pause or Delete removes its live authority. */
export async function retainRegisteredSlackThreads(
  tx: Prisma.TransactionClient,
  triggerIds: string[],
  now = new Date()
) {
  for (const route of await currentFollowupThreads(tx, triggerIds)) {
    const address = addressOf(route);
    // A registration key cannot collide with a canonical decimal Slack reply timestamp.
    const replyTs = `thread:${canonicalTimestamp(address.threadRootTs)}`;
    const expiresAt = new Date(now.getTime() + IDENTITY_WINDOW_MS);
    await tx.agentSlackFollowup.upsert({
      where: { connectionId_workspaceId_appId_channelId_replyTs: replyIdentity(address, replyTs) },
      create: { ...address, replyTs, status: registrationStatus, expiresAt, createdAt: now },
      update: { expiresAt, createdAt: now },
    });
  }
}

function sameRoute(left: SlackFollowupRoute, right: SlackFollowupRoute) {
  return (
    left.id === right.id &&
    left.runId === right.runId &&
    left.sessionId === right.sessionId &&
    left.workspaceLink.workspaceId === right.workspaceLink.workspaceId &&
    left.noticeTs === right.noticeTs &&
    left.installationRevision === right.installationRevision &&
    sameRevisions(left, right)
  );
}

function permitted(route: SlackFollowupRoute, actorId: string, replyTs: string) {
  if (!route.noticeTs) {
    return 'SLACK_FOLLOWUP_NOTICE_REQUIRED';
  }
  if (compareSlackTimestamps(replyTs, route.noticeTs) <= 0) {
    return 'SLACK_FOLLOWUP_BEFORE_NOTICE';
  }
  if (route.reactorIds && !route.reactorIds.includes(actorId)) {
    return 'SLACK_FOLLOWUP_SENDER_NOT_ALLOWED';
  }
  return null;
}

async function routesWithDisposition(
  tx: Prisma.TransactionClient,
  address: SlackFollowupAddress,
  now: Date,
  matchesLiveOrigin: SlackFollowupOriginMatcher
) {
  const earliest = new Date(now.getTime() - IDENTITY_WINDOW_MS);
  const routes = await loadSlackFollowupRoutes(tx, address, earliest, matchesLiveOrigin);
  if (routes.registered) {
    return routes;
  }
  const previous = await tx.agentSlackFollowup.findFirst({
    where: {
      ...address,
      createdAt: { gt: earliest },
      OR: [{ status: registrationStatus }, { bindingId: { not: null } }],
    },
    select: { id: true },
  });
  return { ...routes, registered: previous !== null };
}

function replyDisposition(
  admission: Admission,
  current: readonly SlackFollowupRoute[],
  replyTs: string
) {
  const { candidates, selection, reason, event, now } = admission;
  const unchanged =
    current.length === candidates.length &&
    current.every((route) => candidates.some((candidate) => sameRoute(route, candidate)));
  if (!unchanged) {
    return { status: 'SKIPPED', reason: 'SLACK_FOLLOWUP_ROUTE_CHANGED' };
  }
  if (!selection) {
    return {
      status: 'SKIPPED',
      reason: reasonCode.safeParse(reason).data ?? 'SLACK_FOLLOWUP_NO_DESTINATION',
    };
  }
  const route = current.find((candidate) => sameRoute(candidate, selection));
  if (!route) {
    return { status: 'SKIPPED', reason: 'SLACK_FOLLOWUP_ROUTE_CHANGED' };
  }
  const { actorId, sourceUrl, text } = event.payload;
  const rejection = permitted(route, actorId, replyTs);
  if (rejection) {
    return { status: 'SKIPPED', reason: rejection };
  }
  return {
    status: 'PENDING',
    actorId,
    sourceUrl,
    text,
    bindingId: route.id,
    runId: route.runId,
    sessionId: route.sessionId,
    definitionRevision: route.definitionRevision,
    triggerRevision: route.triggerRevision,
    activationGeneration: route.activationGeneration,
    installationRevision: route.installationRevision,
    nextAttemptAt: now,
  };
}

function receive(matchesLiveOrigin: SlackFollowupOriginMatcher, admission: Admission) {
  const { event, now } = admission;
  const { payload } = event;
  if (
    !payload.threadTs ||
    payload.actorType !== 'HUMAN' ||
    compareSlackTimestamps(payload.eventTs, payload.threadTs) <= 0
  ) {
    return Promise.resolve({ handled: false });
  }
  const address = addressOf({
    ...payload,
    connectionId: event.connectionId,
    threadRootTs: payload.threadTs,
  });
  const replyTs = canonicalTimestamp(payload.eventTs);
  return ledgerTransaction(async (tx) => {
    const identity = replyIdentity(address, replyTs);
    const previous = await tx.agentSlackFollowup.findUnique({
      where: { connectionId_workspaceId_appId_channelId_replyTs: identity },
      select: { id: true },
    });
    if (previous) {
      return { handled: true };
    }
    const current = await routesWithDisposition(tx, address, now, matchesLiveOrigin);
    if (!current.registered) {
      return { handled: false };
    }
    await tx.agentSlackFollowup.create({
      data: {
        ...address,
        replyTs,
        expiresAt: new Date(now.getTime() + DELIVERY_WINDOW_MS),
        createdAt: now,
        ...(!payload.text.trim()
          ? { status: 'SKIPPED', reason: 'SLACK_FOLLOWUP_EMPTY_MESSAGE' }
          : replyDisposition(admission, current.candidates, replyTs)),
      },
    });
    return { handled: true };
  });
}

function claimItem(row: AgentSlackFollowup): SlackFollowupItem | null {
  const { id, attemptGeneration, bindingId, runId, sessionId, actorId, sourceUrl, text, replyTs } =
    row;
  const { definitionRevision, triggerRevision, activationGeneration, installationRevision } = row;
  return bindingId &&
    runId &&
    sessionId &&
    actorId &&
    sourceUrl &&
    text &&
    definitionRevision !== null &&
    triggerRevision !== null &&
    activationGeneration !== null &&
    installationRevision !== null
    ? {
        ...addressOf(row),
        id,
        attemptGeneration,
        bindingId,
        runId,
        sessionId,
        actorId,
        sourceUrl,
        text,
        replyTs,
        definitionRevision,
        triggerRevision,
        activationGeneration,
        installationRevision,
      }
    : null;
}

async function expire(tx: Prisma.TransactionClient, now: Date) {
  const stale = await tx.agentSlackFollowup.findMany({
    where: { status: 'PROCESSING', deadlineAt: { lte: now } },
    take: MAINTENANCE_BATCH,
    orderBy: [{ deadlineAt: 'asc' }, { id: 'asc' }],
    select: { id: true },
  });
  await tx.agentSlackFollowup.updateMany({
    where: { id: { in: stale.map(({ id }) => id) } },
    data: {
      ...payloadCleared,
      status: 'UNCERTAIN',
      reason: 'SLACK_FOLLOWUP_DISPATCH_UNCONFIRMED',
      deadlineAt: null,
    },
  });
  const expired = await tx.agentSlackFollowup.findMany({
    where: { status: 'PENDING', expiresAt: { lte: now } },
    take: MAINTENANCE_BATCH,
    orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
    select: { id: true },
  });
  await tx.agentSlackFollowup.updateMany({
    where: { id: { in: expired.map(({ id }) => id) } },
    data: {
      ...payloadCleared,
      status: 'SKIPPED',
      reason: 'SLACK_FOLLOWUP_EXPIRED',
      nextAttemptAt: null,
    },
  });
  const tombstones = await tx.agentSlackFollowup.findMany({
    where: {
      createdAt: { lte: new Date(now.getTime() - IDENTITY_WINDOW_MS) },
      status: { notIn: activeInboxStates },
    },
    take: MAINTENANCE_BATCH,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true },
  });
  await tx.agentSlackFollowup.deleteMany({ where: { id: { in: tombstones.map(({ id }) => id) } } });
}

function claimNext(now: Date) {
  return ledgerTransaction(async (tx) => {
    await expire(tx, now);
    const picked = z.array(idRow).parse(
      await tx.$queryRaw`
      SELECT n."id" FROM "AgentSlackFollowup" n
      WHERE n."status" = 'PENDING' AND n."expiresAt" > ${now} AND n."nextAttemptAt" <= ${now}
        AND NOT EXISTS (
          SELECT 1 FROM "AgentSlackFollowup" prev
          WHERE prev."sessionId" = n."sessionId" AND prev."status" IN ('PENDING', 'PROCESSING')
            AND (prev."status" = 'PROCESSING' OR prev."createdAt" < n."createdAt"
              OR (prev."createdAt" = n."createdAt" AND prev."id" < n."id"))
        )
        ORDER BY n."nextAttemptAt", n."createdAt", n."id" LIMIT 1
    `
    )[0];
    if (!picked) {
      return null;
    }
    const row = await tx.agentSlackFollowup.update({
      where: { id: picked.id },
      data: {
        status: 'PROCESSING',
        nextAttemptAt: null,
        deadlineAt: new Date(now.getTime() + LEASE_MS),
        attemptGeneration: { increment: 1 },
      },
    });
    const item = claimItem(row);
    if (!item) {
      await tx.agentSlackFollowup.update({
        where: { id: row.id },
        data: {
          ...payloadCleared,
          status: 'SKIPPED',
          reason: 'SLACK_FOLLOWUP_INVALID',
          deadlineAt: null,
        },
      });
    }
    return item;
  });
}

function liveClaim(item: SlackFollowupItem, now: Date) {
  return {
    id: item.id,
    status: 'PROCESSING',
    attemptGeneration: item.attemptGeneration,
    deadlineAt: { gt: now },
  };
}

function authorize(matchesLiveOrigin: SlackFollowupOriginMatcher, item: SlackFollowupItem) {
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const claim = await tx.agentSlackFollowup.findFirst({
      where: { ...liveClaim(item, now), expiresAt: { gt: now } },
    });
    const original = claim && claimItem(claim);
    if (!original || original.bindingId !== item.bindingId || original.actorId !== item.actorId) {
      return null;
    }
    const { candidates } = await loadSlackFollowupRoutes(
      tx,
      addressOf(original),
      new Date(now.getTime() - IDENTITY_WINDOW_MS),
      matchesLiveOrigin
    );
    // A run reserves a globally unique session ID, so two routes are two destinations.
    const route = candidates.length === 1 ? candidates[0] : undefined;
    return route?.id === original.bindingId &&
      route.runId === original.runId &&
      route.sessionId === original.sessionId &&
      sameRevisions(route, original) &&
      route.installationRevision === original.installationRevision &&
      !permitted(route, original.actorId, original.replyTs)
      ? route
      : null;
  });
}

function renew(item: SlackFollowupItem, now: Date) {
  return ledgerTransaction(async (tx) => {
    const renewed = await tx.agentSlackFollowup.updateMany({
      where: liveClaim(item, now),
      data: { deadlineAt: new Date(now.getTime() + LEASE_MS) },
    });
    return renewed.count === 1;
  });
}

function settle(item: SlackFollowupItem, settlement: Settlement, now: Date) {
  return ledgerTransaction(async (tx) => {
    const row = await tx.agentSlackFollowup.findFirst({ where: liveClaim(item, now) });
    if (!row) {
      return;
    }
    const reason = reasonCode.safeParse(settlement.reason).data ?? null;
    const retry = settlement.status === 'RETRY' && row.expiresAt > now;
    await tx.agentSlackFollowup.update({
      where: { id: item.id },
      data: retry
        ? {
            status: 'PENDING',
            reason,
            deadlineAt: null,
            nextAttemptAt: settlement.retryAt ?? new Date(now.getTime() + 1000),
          }
        : {
            ...payloadCleared,
            status: settlement.status === 'RETRY' ? 'SKIPPED' : settlement.status,
            reason: settlement.status === 'RETRY' ? 'SLACK_FOLLOWUP_EXPIRED' : reason,
            deadlineAt: null,
            nextAttemptAt: null,
          },
    });
  });
}

export const slackFollowupAccessor = {
  routes: (matchesLiveOrigin: SlackFollowupOriginMatcher, address: SlackFollowupAddress) =>
    prisma.$transaction((tx) =>
      routesWithDisposition(tx, addressOf(address), new Date(), matchesLiveOrigin)
    ),
  admit: receive,
  maintain: (now: Date) => ledgerTransaction((tx) => expire(tx, now)),
  claimNext,
  authorize,
  renew,
  settle,
  dueNotices: listSlackFollowupNotices,
  noticeRoute: (matchesLiveOrigin: SlackFollowupOriginMatcher, bindingId: string) =>
    prisma.$transaction((tx) => readSlackFollowupRoute(tx, bindingId, matchesLiveOrigin)),
  recentReasons: () =>
    prisma.agentSlackFollowup.findMany({
      where: { status: { not: registrationStatus } },
      select: { id: true, channelId: true, status: true, reason: true, createdAt: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 20,
    }),
};
