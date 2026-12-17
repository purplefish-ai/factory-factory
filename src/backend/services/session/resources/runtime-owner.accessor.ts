import { prisma } from '@/backend/db';
import { SessionStatus } from '@/shared/core';
import type { Prisma } from '@prisma-gen/client';

const runtimeSelect = {
  providerProcessPid: true,
  runtimeOwnerId: true,
  runtimeIncarnationId: true,
  runtimeGroupId: true,
  runtimeStartedAt: true,
  runtimeBlockReason: true,
} satisfies Prisma.AgentSessionSelect;

type RuntimeRecord = Prisma.AgentSessionGetPayload<{ select: typeof runtimeSelect }>;
const vacant: RuntimeRecord = {
  providerProcessPid: null,
  runtimeOwnerId: null,
  runtimeIncarnationId: null,
  runtimeGroupId: null,
  runtimeStartedAt: null,
  runtimeBlockReason: null,
};

/** Every transition is conditional, including an exit arriving after a replacement. */
export const runtimeOwnerAccessor = {
  list() {
    return prisma.agentSession.findMany({
      where: {
        OR: [
          { providerProcessPid: { not: null } },
          { runtimeOwnerId: { not: null } },
          { runtimeIncarnationId: { not: null } },
          { runtimeGroupId: { not: null } },
          { runtimeStartedAt: { not: null } },
          { runtimeBlockReason: { not: null } },
        ],
      },
      select: { id: true },
    });
  },
  read(id: string) {
    return prisma.agentSession.findUniqueOrThrow({ where: { id }, select: runtimeSelect });
  },
  async reserve(id: string, runtimeOwnerId: string, runtimeIncarnationId: string) {
    const change = await prisma.agentSession.updateMany({
      where: { id, ...vacant },
      data: { runtimeOwnerId, runtimeIncarnationId },
    });
    return change.count === 1;
  },
  async register(
    id: string,
    runtimeOwnerId: string,
    runtimeIncarnationId: string,
    runtimeGroupId: number | null,
    runtimeStartedAt: string | null
  ) {
    const change = await prisma.agentSession.updateMany({
      where: { id, ...vacant, runtimeOwnerId, runtimeIncarnationId },
      data: { runtimeGroupId, runtimeStartedAt },
    });
    return change.count === 1;
  },
  async release(id: string, runtimeOwnerId: string, runtimeIncarnationId: string) {
    const change = await prisma.agentSession.updateMany({
      where: { id, runtimeOwnerId, runtimeIncarnationId },
      data: vacant,
    });
    return change.count === 1;
  },
  async block(id: string, expected: RuntimeRecord, reason: string) {
    await prisma.agentSession.updateMany({
      where: { id, ...expected },
      data: { runtimeBlockReason: reason, status: SessionStatus.FAILED },
    });
  },
};
