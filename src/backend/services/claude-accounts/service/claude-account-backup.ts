import {
  exportClaudeAccountMetadata as exportMetadata,
  restoreClaudeAccountMetadata as restoreMetadata,
} from '@/backend/services/claude-accounts/resources/claude-account-backup.accessor';
import type { ClaudeAccountMetadata } from '@/shared/claude-account-backup';
import type { Prisma } from '@prisma-gen/client';

export const exportClaudeAccountMetadata = (tx: Prisma.TransactionClient) => exportMetadata(tx);

export const restoreClaudeAccountMetadata = (
  tx: Prisma.TransactionClient,
  accounts: ClaudeAccountMetadata[]
) => restoreMetadata(tx, accounts);

export function resolveRestoredClaudeAccountId(
  id: string,
  accounts: ReadonlyMap<string, string>
): string {
  const accountId = accounts.get(id);
  if (!accountId) {
    throw new Error(`Saved Claude account metadata is required for account ${id}`);
  }
  return accountId;
}
