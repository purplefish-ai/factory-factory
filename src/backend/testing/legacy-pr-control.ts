import type { PrismaClient } from '@prisma-gen/client';

/** Historic enablement rows may still arrive in backups and pending deliveries. */
export async function seedLegacyPrControl(
  prisma: PrismaClient,
  workspaceId: string,
  bindingRevision: number,
  replyToPrComments: boolean
) {
  const kind = 'MONITORING_ENABLED';
  const { id } = await prisma.workspacePREvent.create({
    data: {
      workspaceId,
      kind,
      deduplicationKey: `enabled:${bindingRevision}`,
      payload: { kind, workspaceId, bindingRevision, replyToPrComments },
    },
  });
  return id;
}
