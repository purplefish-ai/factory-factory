import { applicationUpdateAdmission } from '@/backend/services/application-update-admission.service';
import { createLogger } from '@/backend/services/logger.service';
import {
  type Submission,
  admit,
  promptTransaction,
  readQueue,
  readSubmission,
} from '@/backend/services/session/resources/human-prompt.accessor';
import type { Prisma } from '@prisma-gen/client';
import type { SessionDomainService } from './session-domain.service';

const logger = createLogger('human-submission');
type Domain = Pick<SessionDomainService, 'projectHumanQueue'>;
type FollowUp = (
  tx: Prisma.TransactionClient,
  workspaceId: string,
  acceptedAt: Date
) => Promise<undefined | (() => Promise<void>)>;

export async function projectQueue(sessionId: string, domain: Domain) {
  const queue = await promptTransaction((tx) => readQueue(tx, sessionId));
  if (queue) {
    domain.projectHumanQueue(
      sessionId,
      queue.revision,
      queue.rows.map((row) => row.message)
    );
  }
  return queue?.rows ?? [];
}

export async function submitHuman(input: Submission, domain: Domain, stage: FollowUp) {
  const { sessionId, message } = input;
  const receipt = await applicationUpdateAdmission.run(() =>
    promptTransaction(async (tx) => {
      const result = await admit(tx, input);
      if (result !== 'inserted' && result !== 'duplicate') {
        return { result } as const;
      }
      const current = await readSubmission(tx, { sessionId, messageId: message.id });
      if (!current) {
        throw new Error('Admission missing inside transaction');
      }
      const publish =
        result === 'inserted'
          ? await stage(
              tx,
              (
                await tx.agentSession.findUniqueOrThrow({
                  where: { id: sessionId },
                  select: { workspaceId: true },
                })
              ).workspaceId,
              new Date(current.message.timestamp)
            )
          : undefined;
      return { result, current, publish } as const;
    })
  );
  if (!receipt.current) {
    return receipt;
  }
  try {
    await receipt.publish?.();
  } catch {
    logger.warn('Follow-up projection deferred', { sessionId });
  }
  try {
    const rows = await projectQueue(sessionId, domain);
    const position = rows.findIndex((row) => row.messageId === message.id);
    return { result: receipt.result, current: receipt.current, position };
  } catch {
    // The write is committed. A subsequent lookup or queue scan repairs this projection.
    logger.warn('Queue projection deferred', { sessionId });
    return { result: receipt.result, current: receipt.current, position: -1 };
  }
}
