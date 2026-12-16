import { agentEvaluationInputSchema, type AgentEvaluationInput } from '@/shared/agent-runtime';
import {
  batchInclude,
  cancelBatches,
  deadlineClosure,
  validateOrCancelBatch,
  leasedBatch,
} from './agent-batch.accessor';
import { type EvaluationAttempt, writeEvaluation } from './agent-evaluation.accessor';
import { ledgerTransaction } from './agent-ledger-transaction';
import { agentRunAccessor } from './agent-run.accessor';
import { sameRevisions, triggerRevisions } from './agent-runtime-guards';

// Covers bounded Slack pagination and a classifier attempt. A dead owner needs no timer.
const LEASE_MS = 3 * 60_000;

export type BatchClaim = NonNullable<Awaited<ReturnType<typeof claimDueBatch>>>;

/** A size closure may precede readyAt. STARTING catch-up can still append earlier receipts. */
export async function claimDueBatch(now?: Date) {
  // Cancel invalid rows in separate transactions so the ledger lock stays short.
  for (let skipped = 0; skipped < 5; skipped++) {
    const claim = await claimNext(now);
    if (claim !== undefined) {
      return claim;
    }
  }
  return null;
}

function claimNext(now?: Date) {
  return ledgerTransaction(async (tx) => {
    const at = now ?? new Date();
    const batch = await tx.agentBatch.findFirst({
      where: {
        trigger: { activationState: { not: 'STARTING' } },
        OR: [
          { status: 'COLLECTING', readyAt: { lte: at } },
          {
            status: 'SEALED',
            OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: at } }],
            AND: {
              OR: [
                { evaluationId: null },
                { evaluation: { status: 'MATCHED', runId: null } },
                { evaluation: { status: 'ERROR', nextAttemptAt: { lte: at } } },
              ],
            },
          },
        ],
      },
      orderBy: [{ readyAt: 'asc' }, { id: 'asc' }],
      include: batchInclude,
    });
    if (!batch) {
      return null;
    }
    const members = await validateOrCancelBatch(tx, batch, at);
    const opening = batch.members[0];
    if (!members || !opening) {
      return undefined;
    }
    const lease = await tx.agentBatch.update({
      where: { id: batch.id },
      data: {
        ...(batch.status === 'COLLECTING' ? deadlineClosure(batch) : {}),
        leaseGeneration: { increment: 1 },
        leaseExpiresAt: new Date(at.getTime() + LEASE_MS),
      },
      select: { leaseGeneration: true },
    });
    return {
      batchId: batch.id,
      ...lease,
      ...triggerRevisions(batch.trigger),
      eventIds: members.map(({ id }) => id),
      members,
      event: opening.event,
      trigger: batch.trigger,
      evaluation: batch.evaluation,
    };
  });
}

export async function admitBatch(claim: BatchClaim, evaluationId: string) {
  await agentRunAccessor.admitRun({
    evaluationId,
    ...triggerRevisions(claim.trigger),
    batch: { id: claim.batchId, leaseGeneration: claim.leaseGeneration },
  });
}

export async function settleBatch(
  claim: BatchClaim,
  decision: AgentEvaluationInput,
  attempt: EvaluationAttempt = {}
): Promise<void> {
  const input = agentEvaluationInputSchema.parse(decision);
  const matched = await ledgerTransaction(async (tx) => {
    const now = attempt.now ?? new Date();
    const batch = await leasedBatch(
      tx,
      { id: claim.batchId, leaseGeneration: claim.leaseGeneration },
      now
    );
    const event = batch?.members[0]?.event;
    if (
      !batch ||
      !event ||
      !sameRevisions(batch, claim) ||
      !sameRevisions(batch, input) ||
      batch.triggerId !== input.triggerId ||
      input.eventId !== batch.openingEventId ||
      batch.agentDefinitionId !== input.agentDefinitionId ||
      batch.evaluationId !== (claim.evaluation?.id ?? null) ||
      batch.members.length !== claim.eventIds.length ||
      batch.members.some(({ eventId }, index) => eventId !== claim.eventIds[index])
    ) {
      return null;
    }
    const result = await writeEvaluation(
      tx,
      input,
      { event, trigger: batch.trigger, batch },
      { ...attempt, now, expectedAttemptCount: claim.evaluation?.attemptCount }
    );
    if (result.status !== 'RECORDED') {
      if (result.status === 'REJECTED') {
        await cancelBatches(tx, { id: batch.id }, result.reason);
      }
      return null;
    }
    const pendingAdmission = input.status === 'MATCHED';
    await tx.agentBatch.update({
      where: { id: batch.id },
      data: {
        evaluationId: result.evaluationId,
        status: pendingAdmission || result.nextAttemptAt ? 'SEALED' : 'SETTLED',
        leaseExpiresAt: pendingAdmission ? batch.leaseExpiresAt : null,
      },
    });
    return pendingAdmission ? result.evaluationId : null;
  });
  // A crash between commits leaves a frozen MATCHED decision for the next lease owner.
  if (matched) {
    await admitBatch(claim, matched);
  }
}
