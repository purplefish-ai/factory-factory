import { z } from 'zod';
import { prisma } from '@/backend/db';
import { ApplicationError } from '@/backend/lib/application-error';
import { ledgerTransaction } from '@/backend/services/agent-definition/resources/agent-ledger-transaction';
import type { AgentSlackDelivery, Prisma } from '@prisma-gen/client';
import { readSlackFollowupNoticeKey } from './slack-thread-binding.accessor';

const SEND_DEADLINE_MS = 30_000;
const MAX_ATTEMPTS = 3;
const BATCH_SIZE = 20;
const DELIVERY_WINDOW_MS = 24 * 60 * 60 * 1000;

type Attempt = Pick<AgentSlackDelivery, 'id' | 'attemptGeneration'>;
type Result =
  | { status: 'SENT'; slackChannelId: string; slackMessageTs: string; permalink: string | null }
  | { status: 'RETRYABLE'; reasonCode: string; retryAfterMs: number }
  | { status: 'FAILED' | 'UNCERTAIN' | 'SUPPRESSED'; reasonCode: string };

function nextAttempt(now: Date) {
  return {
    status: 'SENDING',
    attemptGeneration: { increment: 1 },
    reasonCode: null,
    deadlineAt: new Date(now.getTime() + SEND_DEADLINE_MS),
    nextAttemptAt: null,
  };
}

async function expireSending(tx: Prisma.TransactionClient, now: Date, bindingId?: string) {
  const expired = await tx.agentSlackDelivery.findMany({
    where: { status: 'SENDING', deadlineAt: { lte: now }, ...(bindingId && { bindingId }) },
    orderBy: [{ deadlineAt: 'asc' }, { id: 'asc' }],
    take: BATCH_SIZE,
    select: { id: true },
  });
  if (expired.length === 0) {
    return;
  }
  await tx.agentSlackDelivery.updateMany({
    where: { id: { in: expired.map(({ id }) => id) }, status: 'SENDING' },
    data: { status: 'UNCERTAIN', deadlineAt: null, reasonCode: 'SLACK_POST_UNCONFIRMED' },
  });
}

function claimThread(input: {
  bindingId: string;
  deliveryKey: string;
  contentDigest: string;
  kind: 'QUESTION' | 'FINDING' | 'FINAL';
  now: Date;
}) {
  const { bindingId, deliveryKey, contentDigest, kind, now } = input;
  return ledgerTransaction(async (tx) => {
    const lane = 'THREAD';
    await expireSending(tx, now, bindingId);
    const previous = await tx.agentSlackDelivery.findUnique({
      where: { bindingId_lane_deliveryKey: { bindingId, lane, deliveryKey } },
    });
    if (previous && (previous.kind !== kind || previous.contentDigest !== contentDigest)) {
      throw new ApplicationError('CONFLICT', 'This Slack reply key belongs to a different reply.');
    }
    if (
      previous &&
      (previous.status !== 'RETRYABLE' || !previous.nextAttemptAt || previous.nextAttemptAt > now)
    ) {
      return { claimed: false, row: previous };
    }
    const blocked = await tx.agentSlackDelivery.findFirst({
      where: {
        bindingId,
        lane,
        OR: [
          { status: { in: ['SENDING', 'UNCERTAIN'] } },
          { status: 'RETRYABLE', nextAttemptAt: { gt: now } },
        ],
      },
      select: { status: true },
    });
    if (blocked) {
      throw new ApplicationError(
        'CONFLICT',
        blocked.status === 'RETRYABLE'
          ? 'Slack rate-limited a recent reply. Wait before sending another.'
          : 'A reply for this run is still sending or needs review in Factory Factory.'
      );
    }
    const row = previous
      ? await tx.agentSlackDelivery.update({ where: { id: previous.id }, data: nextAttempt(now) })
      : await tx.agentSlackDelivery.create({
          data: {
            bindingId,
            lane,
            deliveryKey,
            contentDigest,
            kind,
            status: 'SENDING',
            attemptGeneration: 1,
            deadlineAt: new Date(now.getTime() + SEND_DEADLINE_MS),
          },
        });
    return { claimed: true, row };
  });
}

function prepareDispatch(attempt: Attempt) {
  return ledgerTransaction(async (tx) => {
    const now = new Date();
    const deadlineAt = new Date(now.getTime() + SEND_DEADLINE_MS);
    const reserved = await tx.agentSlackDelivery.updateMany({
      where: {
        id: attempt.id,
        status: 'SENDING',
        attemptGeneration: attempt.attemptGeneration,
        deadlineAt: { gt: now },
      },
      data: { deadlineAt },
    });
    return reserved.count === 1 ? deadlineAt : null;
  });
}

/** A forwarding notice is an independent, once-per-route-revision Slack write. */
function claimFollowupNotice(bindingId: string, deliveryKey: string, now: Date) {
  return ledgerTransaction(async (tx) => {
    const lane = 'FOLLOWUP_NOTICE';
    await expireSending(tx, now, bindingId);
    const where = { bindingId_lane_deliveryKey: { bindingId, lane, deliveryKey } };
    const previous = await tx.agentSlackDelivery.findUnique({ where });
    if (previous) {
      if (
        previous.status !== 'RETRYABLE' ||
        !previous.nextAttemptAt ||
        previous.nextAttemptAt > now
      ) {
        return null;
      }
      return tx.agentSlackDelivery.update({ where, data: nextAttempt(now) });
    }
    return tx.agentSlackDelivery.create({
      data: {
        bindingId,
        lane,
        kind: 'FOLLOWUP_NOTICE',
        deliveryKey,
        status: 'SENDING',
        attemptGeneration: 1,
        deadlineAt: new Date(now.getTime() + SEND_DEADLINE_MS),
      },
    });
  });
}

async function releaseUnsentFollowupNotice(attempt: Attempt) {
  await prisma.agentSlackDelivery.deleteMany({
    where: {
      id: attempt.id,
      attemptGeneration: attempt.attemptGeneration,
      lane: 'FOLLOWUP_NOTICE',
      status: 'SENDING',
    },
  });
  return null;
}

function settle(attempt: Attempt, result: Result, now: Date) {
  const data =
    result.status === 'SENT'
      ? result
      : result.status === 'RETRYABLE'
        ? {
            status: attempt.attemptGeneration < MAX_ATTEMPTS ? 'RETRYABLE' : 'FAILED',
            reasonCode: result.reasonCode,
            nextAttemptAt:
              attempt.attemptGeneration < MAX_ATTEMPTS
                ? new Date(now.getTime() + result.retryAfterMs)
                : null,
          }
        : result;
  return ledgerTransaction(async (tx) => {
    await tx.agentSlackDelivery.updateMany({
      where: {
        id: attempt.id,
        status: 'SENDING',
        attemptGeneration: attempt.attemptGeneration,
      },
      data: { ...data, deadlineAt: null },
    });
    return tx.agentSlackDelivery.findUnique({ where: { id: attempt.id } });
  });
}

const questionMilestones = z.array(
  z.object({ bindingId: z.string(), id: z.string(), milestoneAt: z.coerce.date() })
);

function discoverNotifications(now: Date) {
  const cutoff = new Date(now.getTime() - DELIVERY_WINDOW_MS);
  return ledgerTransaction(async (tx) => {
    const outcomes = await tx.agentSlackThreadBinding.findMany({
      where: {
        notifyOutcome: true,
        // Canceled reservations and operator stops do not need an outcome DM.
        run: {
          status: { in: ['COMPLETED', 'PR_CREATED', 'FAILED'] },
          completedAt: { gte: cutoff },
        },
        deliveries: { none: { lane: 'OUTCOME_DM' } },
      },
      select: { id: true, run: { select: { completedAt: true } } },
      orderBy: [{ run: { completedAt: 'asc' } }, { id: 'asc' }],
      take: BATCH_SIZE,
    });
    const questions = questionMilestones.parse(
      await tx.$queryRaw`
        SELECT q."bindingId", q."id", q."updatedAt" AS "milestoneAt" FROM "AgentSlackDelivery" q
        INNER JOIN "AgentSlackThreadBinding" b ON b."id" = q."bindingId"
        WHERE q."lane" = 'THREAD' AND q."kind" = 'QUESTION' AND q."status" = 'SENT'
          AND q."updatedAt" >= ${cutoff} AND b."notifyQuestion" = 1
          AND NOT EXISTS (
            SELECT 1 FROM "AgentSlackDelivery" dm
            WHERE dm."bindingId" = q."bindingId" AND dm."lane" = 'QUESTION_DM'
              AND dm."deliveryKey" = q."id"
          )
        ORDER BY q."updatedAt", q."id"
        LIMIT ${BATCH_SIZE}`
    );
    const deliveries = [
      ...outcomes.flatMap(({ id, run }) =>
        run.completedAt
          ? [
              {
                bindingId: id,
                lane: 'OUTCOME_DM',
                deliveryKey: 'outcome',
                kind: 'OUTCOME',
                createdAt: run.completedAt,
              },
            ]
          : []
      ),
      ...questions.map(({ bindingId, id, milestoneAt }) => ({
        bindingId,
        lane: 'QUESTION_DM',
        deliveryKey: id,
        kind: 'QUESTION',
        createdAt: milestoneAt,
      })),
    ];
    if (deliveries.length > 0) {
      await tx.agentSlackDelivery.createMany({
        data: deliveries.map((delivery) => ({
          ...delivery,
          status: 'PENDING',
          nextAttemptAt: now,
        })),
      });
    }
  });
}

function dueNotifications(now: Date) {
  return prisma.agentSlackDelivery.findMany({
    where: {
      lane: { in: ['OUTCOME_DM', 'QUESTION_DM'] },
      status: { in: ['PENDING', 'RETRYABLE'] },
      nextAttemptAt: { lte: now },
    },
    include: {
      binding: {
        select: {
          runId: true,
          run: {
            select: {
              status: true,
              completedAt: true,
              agentDefinition: { select: { project: { select: { slug: true } } } },
            },
          },
        },
      },
    },
    orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }],
    take: BATCH_SIZE,
  });
}

function claimNotification(id: string, now: Date) {
  return ledgerTransaction(async (tx) => {
    const claimed = await tx.agentSlackDelivery.updateMany({
      where: {
        id,
        lane: { in: ['OUTCOME_DM', 'QUESTION_DM'] },
        status: { in: ['PENDING', 'RETRYABLE'] },
        nextAttemptAt: { lte: now },
      },
      data: nextAttempt(now),
    });
    return claimed.count === 1 ? tx.agentSlackDelivery.findUnique({ where: { id } }) : null;
  });
}

function markReviewed(input: {
  projectId: string;
  agentId: string;
  runId: string;
  deliveryId: string;
}) {
  return ledgerTransaction(async (tx) => {
    const receipt = await tx.agentSlackDelivery.findFirst({
      where: {
        id: input.deliveryId,
        status: 'UNCERTAIN',
        binding: {
          runId: input.runId,
          run: {
            agentDefinitionId: input.agentId,
            agentDefinition: { projectId: input.projectId, project: { isArchived: false } },
          },
        },
      },
      select: { id: true, lane: true, bindingId: true, deliveryKey: true },
    });
    if (!receipt) {
      throw new ApplicationError('NOT_FOUND', 'The uncertain Slack delivery was not found.');
    }
    if (
      receipt.lane === 'FOLLOWUP_NOTICE' &&
      (await readSlackFollowupNoticeKey(tx, receipt.bindingId)) !== receipt.deliveryKey
    ) {
      throw new ApplicationError('CONFLICT', 'Slack forwarding changed. Check the current notice.');
    }
    const now = new Date();
    await tx.agentSlackDelivery.update({
      where: { id: receipt.id },
      data:
        receipt.lane === 'FOLLOWUP_NOTICE'
          ? {
              status: 'RETRYABLE',
              reviewedAt: now,
              nextAttemptAt: now,
              reasonCode: null,
            }
          : { status: 'REVIEWED', reviewedAt: now },
    });
  });
}

export const slackThreadDeliveryAccessor = {
  claimThread,
  claimFollowupNotice,
  releaseUnsentFollowupNotice,
  prepareDispatch,
  settle,
  expireSending: (now: Date) => ledgerTransaction((tx) => expireSending(tx, now)),
  discoverNotifications,
  dueNotifications,
  claimNotification,
  markReviewed,
  notificationWindowMs: DELIVERY_WINDOW_MS,
};
