import type { Prisma } from '@prisma-gen/client';

/**
 * A FAILED row that a setup retry may restart: under the retry budget and
 * before removal, so an archive that marks it first wins the race.
 */
export function retryableFailedWorkspace(
  id: string,
  maxRetries: number
): Prisma.WorkspaceWhereInput {
  return {
    id,
    status: 'FAILED',
    initRetryCount: { lt: maxRetries },
    archiveIncomplete: false,
  };
}
