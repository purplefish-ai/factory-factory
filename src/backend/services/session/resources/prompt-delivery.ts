import type { QueuedMessage } from '@/shared/acp-protocol';
import { DeliveryFailureSchema } from '@/shared/acp-protocol/protocol/chat-server-message-schema';
import { Prisma } from '@prisma-gen/client';

type Failure = ReturnType<typeof DeliveryFailureSchema.parse>;

export function isDeliveryHold(hold: string | null) {
  return hold === 'missing' || hold === 'delivery' || hold === 'startup';
}

export function nextFailure(
  priorValue: Prisma.JsonValue,
  messageId: string,
  code: Failure['code']
) {
  const prior = DeliveryFailureSchema.safeParse(priorValue).data;
  const previous = prior?.messageId === messageId && prior.state === 'retrying' ? prior : undefined;
  const count = (previous?.count ?? 0) + 1;
  const consecutive = (previous?.consecutive ?? 0) + 1;
  const now = new Date().toISOString();
  const paused = code === 'missing' || consecutive >= 3;
  const failure: Failure = {
    messageId,
    code,
    count,
    consecutive,
    firstAt: previous?.firstAt ?? now,
    lastAt: now,
    state: paused ? 'paused' : 'retrying',
  };
  return { failure, delay: paused ? null : 1000 * 2 ** (consecutive - 1) };
}

export function retryFailure(value: Prisma.JsonValue) {
  const failure = DeliveryFailureSchema.safeParse(value).data;
  return failure ? { ...failure, state: 'retrying', consecutive: 0 } : Prisma.DbNull;
}

export function settledFailure(value: Prisma.JsonValue, members: Prisma.JsonValue) {
  const failure = DeliveryFailureSchema.safeParse(value).data;
  if (!failure || failure.state === 'recovered') {
    return Prisma.DbNull;
  }
  return Array.isArray(members) &&
    members.some(
      (m) => m && typeof m === 'object' && !Array.isArray(m) && m.id === failure.messageId
    )
    ? { ...failure, state: 'recovered' }
    : undefined;
}

export function cancelledFailure(value: Prisma.JsonValue, messageId: string) {
  return DeliveryFailureSchema.safeParse(value).data?.messageId === messageId;
}

/** Check the oldest queued submission, even when a later row matches the dispatch. */
export async function readDeliveryHead(
  tx: Prisma.TransactionClient,
  sessionId: string,
  message: QueuedMessage
) {
  const { durable } = message;
  if (!durable) {
    return;
  }
  const authority = await tx.promptAuthority.findUnique({
    where: {
      sessionId,
      generation: durable.generation,
      hold: null,
      attempts: { none: { outcome: 'unknown', decision: null } },
    },
    select: {
      deliveryFailure: true,
      submissions: {
        where: { disposition: 'queued' },
        orderBy: [{ position: 'asc' }, { sequence: 'asc' }],
        take: 1,
        select: { sequence: true, messageId: true, revision: true, generation: true },
      },
    },
  });
  const head = authority?.submissions[0];
  if (
    !authority ||
    !head ||
    head.messageId !== message.id ||
    head.generation !== durable.generation ||
    head.revision !== durable.revision
  ) {
    return;
  }
  return { head, prior: authority.deliveryFailure };
}
