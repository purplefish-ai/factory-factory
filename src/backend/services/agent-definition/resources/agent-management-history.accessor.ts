import { z } from 'zod';
import { prisma } from '@/backend/db';
import { ApplicationError } from '@/backend/lib/application-error';
import type { AgentRunOwner } from '@/shared/agent-management';
import type { Prisma } from '@prisma-gen/client';
import { ownedAgent, pageAfter, type ManagementCursor } from './agent-management.accessor';

export const evaluationHistorySelect = {
  id: true,
  eventId: true,
  triggerId: true,
  runId: true,
  coalescedRunId: true,
  createdAt: true,
  status: true,
  reasonCode: true,
  explanation: true,
  definitionRevision: true,
  triggerRevision: true,
  activationGeneration: true,
  attemptCount: true,
  nextAttemptAt: true,
  expiresAt: true,
} satisfies Prisma.AgentEvaluationSelect;

const runSelect = {
  contextExpiredAt: true,
  id: true,
  agentDefinitionId: true,
  triggerId: true,
  eventId: true,
  createdAt: true,
  startedAt: true,
  completedAt: true,
  status: true,
  launchPhase: true,
  reasonCode: true,
  attemptCount: true,
  attemptGeneration: true,
  nextAttemptAt: true,
  expiresAt: true,
  launchPreparation: true,
  effectiveExecution: true,
  result: true,
  reservedWorkspaceId: true,
  reservedSessionId: true,
  workspaceId: true,
  slackThreadBinding: {
    select: {
      channelId: true,
      messageTs: true,
      threadRootTs: true,
      deliveries: {
        where: { status: { not: 'PENDING' } },
        select: {
          id: true,
          lane: true,
          kind: true,
          status: true,
          permalink: true,
          reasonCode: true,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 100,
      },
    },
  },
  initialDelivery: {
    select: { state: true, sendingAt: true, acceptedAt: true, finishedAt: true, evidence: true },
  },
} satisfies Prisma.AgentRunSelect;
function ownedRun({ projectId, agentId, runId }: AgentRunOwner) {
  return { id: runId, agentDefinitionId: agentId, agentDefinition: { projectId } };
}

export const agentManagementHistoryAccessor = {
  runDetail(input: AgentRunOwner) {
    return prisma.agentRun.findFirst({ where: ownedRun(input), select: runSelect });
  },
  /** Read only: membership and current delivery identity share one transaction. */
  recoveryTarget(input: AgentRunOwner) {
    return prisma
      .$transaction((tx) =>
        tx.agentRun.findFirst({
          where: ownedRun(input),
          select: {
            id: true,
            status: true,
            launchPhase: true,
            workerGeneration: true,
            attemptGeneration: true,
            reservedWorkspaceId: true,
            reservedSessionId: true,
            initialMessageId: true,
            launchPreparation: true,
            initialDelivery: {
              select: {
                runId: true,
                state: true,
                attemptGeneration: true,
                messageId: true,
                sendAttemptId: true,
                evidence: true,
              },
            },
          },
        })
      )
      .catch(() => {
        throw new ApplicationError('PRECONDITION_FAILED', 'Event recovery target is unavailable.');
      });
  },
  runs(input: { projectId: string; agentId: string; limit: number }, cursor?: ManagementCursor) {
    return prisma.$transaction(async (tx) => {
      await ownedAgent(tx, input.projectId, input.agentId);
      return tx.agentRun.findMany({
        where: { agentDefinitionId: input.agentId, ...pageAfter(cursor) },
        select: runSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: input.limit + 1,
      });
    });
  },
  evaluations(
    input: { projectId: string; agentId: string; limit: number },
    cursor?: ManagementCursor
  ) {
    return prisma.$transaction(async (tx) => {
      await ownedAgent(tx, input.projectId, input.agentId);
      return tx.agentEvaluation.findMany({
        where: { agentDefinitionId: input.agentId, ...pageAfter(cursor) },
        select: evaluationHistorySelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: input.limit + 1,
      });
    });
  },
  async navigationSummary(projectId: string) {
    if (!(await prisma.project.findUnique({ where: { id: projectId }, select: { id: true } }))) {
      throw new ApplicationError('NOT_FOUND', 'Project not found.');
    }
    // The subquery's predicate and ORDER BY must match the partial expression
    // index AgentRun_latest_terminal_idx exactly, or SQLite sorts every run.
    const rows = await prisma.$queryRaw`
      SELECT COUNT(*) AS totalCount, COALESCE(SUM(CASE WHEN (
        SELECT r.status FROM AgentRun r WHERE r.agentDefinitionId = d.id AND r.triggerId IS NOT NULL
          AND r.status IN ('COMPLETED', 'PR_CREATED', 'FAILED', 'CANCELLED')
        ORDER BY COALESCE(r.completedAt, r.createdAt) DESC, r.id DESC LIMIT 1
      ) = 'FAILED' THEN 1 ELSE 0 END), 0) AS failedCount
      FROM AgentDefinition d WHERE d.projectId = ${projectId}`;
    const count = z.union([z.number(), z.bigint()]).transform(Number);
    return z.tuple([z.object({ totalCount: count, failedCount: count })]).parse(rows)[0];
  },
  async originRun(input: { projectId: string; workspaceId: string; runId: string }) {
    const run = await prisma.agentRun.findFirst({
      where: { id: input.runId, agentDefinition: { projectId: input.projectId } },
      select: runSelect,
    });
    if (!run) {
      return null;
    }
    if (
      run.reservedWorkspaceId !== input.workspaceId ||
      (run.workspaceId !== null && run.workspaceId !== input.workspaceId)
    ) {
      throw new ApplicationError('NOT_FOUND', 'Event origin does not match this workspace.');
    }
    return run;
  },
};
