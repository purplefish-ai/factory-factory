import { createHash } from 'node:crypto';
import {
  claudeAccountMetadataSchema,
  type ClaudeAccountMetadata,
} from '@/shared/claude-account-backup';
import type { Prisma } from '@prisma-gen/client';

export async function exportClaudeAccountMetadata(
  tx: Prisma.TransactionClient
): Promise<ClaudeAccountMetadata[]> {
  return claudeAccountMetadataSchema.array().parse(
    await tx.claudeAccount.findMany({
      orderBy: { id: 'asc' },
      select: { id: true, label: true, enabled: true, identityKey: true },
    })
  );
}

export async function restoreClaudeAccountMetadata(
  tx: Prisma.TransactionClient,
  rows: ClaudeAccountMetadata[]
): Promise<ReadonlyMap<string, string>> {
  const ids = new Map<string, string>();
  for (const row of rows) {
    const existing = await tx.claudeAccount.findUnique({ where: { identityKey: row.identityKey } });
    if (existing) {
      ids.set(row.id, existing.id);
      continue;
    }
    const collision = await tx.claudeAccount.findUnique({
      where: { id: row.id },
      select: { id: true },
    });
    const id = collision
      ? `imported-claude-${createHash('sha256').update(row.identityKey).digest('hex')}`
      : row.id;
    await tx.claudeAccount.create({ data: { ...row, id, configDir: null } });
    ids.set(row.id, id);
  }
  return ids;
}
