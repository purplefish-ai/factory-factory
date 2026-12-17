import type { Prisma } from '@prisma-gen/client';

/** A delivery identity survives lease expiry and lost owner acknowledgements.
 * Reads never promote a partial source receipt to a whole provider receipt.
 */
export async function mixedReceipt(
  tx: Prisma.TransactionClient,
  kind: 'mail' | 'pr',
  id: string,
  sessionId: string | null = null
) {
  const [row] = await tx.$queryRaw<
    Array<{ id: string; revision: number; outcome: string; sessionId: string }>
  >`
    SELECT a.id, a.sessionId, a.outcome, json_extract(m.value,'$.revision') AS revision
    FROM PromptAttempt a JOIN json_each(a.members) m
    WHERE (${sessionId} IS NULL OR a.sessionId=${sessionId})
      AND json_extract(m.value,'$.kind')=${kind} AND json_extract(m.value,'$.id')=${id}
    ORDER BY a.outcome='received' DESC, a.outcome='unknown' DESC, a.rowid DESC LIMIT 1`;
  return row;
}
