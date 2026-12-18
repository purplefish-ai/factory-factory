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
  /** Idempotent on (origin, sourceRef): the first row wins. Says whether this call inserted it. */
  async recordPrompt(
    row: PromptRow,
    client: Client = prisma
  ): Promise<{ id: string; inserted: boolean }> {
    const where = { origin_sourceRef: { origin: row.origin, sourceRef: row.sourceRef } };
    const existing = await client.activityPrompt.findUnique({ where, select: { id: true } });
    if (existing) {
      return { id: existing.id, inserted: false };
    }
    const created = await client.activityPrompt.create({
      data: { ...row, reconstructed: row.reconstructed ?? false },
      select: { id: true },
    });
    return { id: created.id, inserted: true };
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
    /** Only rows the abandoned attempt inserted; an earlier attempt's rows stay. */
    promptIds: string[];
  }): Promise<void> {
    await prisma.$transaction([
      prisma.activityTurn.deleteMany({
        where: { sessionId: input.sessionId, startedAt: input.startedAt },
      }),
      prisma.activityPrompt.deleteMany({ where: { id: { in: input.promptIds } } }),
    ]);
  },

  /** Before removal: identity and PR facts, refreshed until the workspace is finalized. */
  async snapshotWorkspace(row: WorkspaceActivityRow, client: Client = prisma): Promise<void> {
    const existing = await client.workspaceActivity.findUnique({
      where: { workspaceId: row.workspaceId },
      select: { finalizedAt: true },
    });
    if (existing?.finalizedAt) {
      return;
    }
    await client.workspaceActivity.upsert({
      where: { workspaceId: row.workspaceId },
      create: row,
      update: { ...row, createdAt: undefined },
    });
  },

  /** After the archive committed. Idempotent: the first finalization wins. */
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
