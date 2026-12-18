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
