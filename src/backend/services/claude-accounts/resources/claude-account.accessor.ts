import { prisma } from '@/backend/db';
import { ApplicationError } from '@/backend/lib/application-error';
import { Prisma } from '@prisma-gen/client';

function isUniqueConflict(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

export const claudeAccountAccessor = {
  list() {
    return prisma.claudeAccount.findMany({ orderBy: { createdAt: 'asc' } });
  },
  get(id: string) {
    return prisma.claudeAccount.findUnique({ where: { id } });
  },
  async register(input: { label: string; configDir: string; identityKey: string }) {
    try {
      return await prisma.$transaction(async (tx) => {
        const existing = await tx.claudeAccount.findUnique({
          where: { identityKey: input.identityKey },
        });
        if (!existing) {
          return tx.claudeAccount.create({ data: input });
        }
        if (existing.configDir !== null) {
          throw new ApplicationError('CONFLICT', 'This Claude account is already registered.');
        }
        return tx.claudeAccount.update({
          where: { id: existing.id, AND: { configDir: null } },
          data: { configDir: input.configDir, label: input.label },
        });
      });
    } catch (error) {
      if (isUniqueConflict(error)) {
        throw new ApplicationError('CONFLICT', 'This Claude profile is already registered.');
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new ApplicationError('CONFLICT', 'This Claude account is already registered.');
      }
      throw error;
    }
  },
  update(id: string, data: { label?: string; enabled?: boolean }) {
    return prisma.claudeAccount.update({ where: { id }, data });
  },
};
