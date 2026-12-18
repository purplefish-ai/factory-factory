import { prisma } from '@/backend/db';
import type { Prisma } from '@prisma-gen/client';

/**
 * The only writer of the activity ledger tables. The tables have no foreign keys, so
 * rows survive deletion of the workspace and session they describe.
 */

export interface PromptRow {
  sessionId: string;
  workspaceId: string;
  projectId: string;
  origin: string;
  sourceRef: string;
  text: string;
  reconstructed?: boolean;
  createdAt: Date;
}

export interface TurnRow {
  sessionId: string;
  workspaceId: string;
  projectId: string;
  promptIds: string[];
  startedAt: Date;
  endedAt: Date | null;
  outcome: string | null;
  interventions: Prisma.InputJsonValue;
  commandSigs: Prisma.InputJsonValue;
  touchedDirs: Prisma.InputJsonValue;
  extractorVersion: number;
  reconstructed?: boolean;
}

export interface WorkspaceActivityRow {
  workspaceId: string;
  projectId: string;
  projectName: string;
  name: string;
  creationSource: string;
  createdAt: Date;
  archivedAt: Date | null;
  prFacts: Prisma.InputJsonValue;
  finalizedAt: Date | null;
}

type Client = Prisma.TransactionClient | typeof prisma;

export const activityLedgerAccessor = {
  /** Idempotent on (origin, sourceRef): the first row wins. Returns the row's id. */
  async recordPrompt(row: PromptRow, client: Client = prisma): Promise<string> {
    const saved = await client.activityPrompt.upsert({
      where: { origin_sourceRef: { origin: row.origin, sourceRef: row.sourceRef } },
      create: { ...row, reconstructed: row.reconstructed ?? false },
      update: {},
      select: { id: true },
    });
    return saved.id;
  },

  /** Opens a turn unless it already exists, so a repeated start never reopens a closed turn. */
  async openTurn(row: TurnRow, client: Client = prisma): Promise<void> {
    await client.activityTurn.upsert({
      where: { sessionId_startedAt: { sessionId: row.sessionId, startedAt: row.startedAt } },
      create: { ...row, reconstructed: row.reconstructed ?? false },
      update: {},
    });
  },

  /** Idempotent on (sessionId, startedAt). Later writes replace the turn's mutable facts. */
  async saveTurn(row: TurnRow, client: Client = prisma): Promise<void> {
    const data = { ...row, reconstructed: row.reconstructed ?? false };
    await client.activityTurn.upsert({
      where: { sessionId_startedAt: { sessionId: row.sessionId, startedAt: row.startedAt } },
      create: data,
      update: {
        promptIds: data.promptIds,
        endedAt: data.endedAt,
        outcome: data.outcome,
        interventions: data.interventions,
        commandSigs: data.commandSigs,
        touchedDirs: data.touchedDirs,
        extractorVersion: data.extractorVersion,
      },
    });
  },

  /** Removes a turn whose prompt was never sent, so a retry can record it again. */
  async abandonTurn(input: {
    sessionId: string;
    startedAt: Date;
    prompts: Array<{ origin: string; sourceRef: string }>;
  }): Promise<void> {
    await prisma.$transaction([
      prisma.activityTurn.deleteMany({
        where: { sessionId: input.sessionId, startedAt: input.startedAt },
      }),
      ...input.prompts.map((prompt) =>
        prisma.activityPrompt.deleteMany({
          where: { origin: prompt.origin, sourceRef: prompt.sourceRef, reconstructed: false },
        })
      ),
    ]);
  },

  /** Idempotent: the first finalization wins; later calls change nothing. */
  async finalizeWorkspace(row: WorkspaceActivityRow, client: Client = prisma): Promise<boolean> {
    const existing = await client.workspaceActivity.findUnique({
      where: { workspaceId: row.workspaceId },
      select: { finalizedAt: true },
    });
    if (existing?.finalizedAt) {
      return false;
    }
    await client.workspaceActivity.upsert({
      where: { workspaceId: row.workspaceId },
      create: row,
      update: { ...row, createdAt: undefined },
    });
    return true;
  },

  async pruneOlderThan(
    cutoff: Date
  ): Promise<{ prompts: number; turns: number; workspaces: number }> {
    const [prompts, turns, workspaces] = await prisma.$transaction([
      prisma.activityPrompt.deleteMany({ where: { createdAt: { lt: cutoff } } }),
      prisma.activityTurn.deleteMany({ where: { startedAt: { lt: cutoff } } }),
      prisma.workspaceActivity.deleteMany({
        where: {
          OR: [{ archivedAt: { lt: cutoff } }, { archivedAt: null, createdAt: { lt: cutoff } }],
        },
      }),
    ]);
    return { prompts: prompts.count, turns: turns.count, workspaces: workspaces.count };
  },

  async clearAll(): Promise<{ prompts: number; turns: number; workspaces: number }> {
    const [prompts, turns, workspaces] = await prisma.$transaction([
      prisma.activityPrompt.deleteMany({}),
      prisma.activityTurn.deleteMany({}),
      prisma.workspaceActivity.deleteMany({}),
    ]);
    return { prompts: prompts.count, turns: turns.count, workspaces: workspaces.count };
  },

  listPrompts(where: { workspaceId?: string; since?: Date; limit?: number }) {
    return prisma.activityPrompt.findMany({
      where: {
        ...(where.workspaceId ? { workspaceId: where.workspaceId } : {}),
        ...(where.since ? { createdAt: { gte: where.since } } : {}),
      },
      orderBy: { createdAt: 'asc' },
      take: where.limit ?? 500,
    });
  },

  listTurns(where: { workspaceId?: string; since?: Date; limit?: number }) {
    return prisma.activityTurn.findMany({
      where: {
        ...(where.workspaceId ? { workspaceId: where.workspaceId } : {}),
        ...(where.since ? { startedAt: { gte: where.since } } : {}),
      },
      orderBy: { startedAt: 'asc' },
      take: where.limit ?? 500,
    });
  },

  findWorkspaceActivity(workspaceId: string) {
    return prisma.workspaceActivity.findUnique({ where: { workspaceId } });
  },
};
