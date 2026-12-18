import { prisma } from '@/backend/db';
import { ACTIVITY_CLEARED_MARKER_ID } from '@/shared/activity-ledger';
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
  endedAt: Date | null;
  prFacts: Prisma.InputJsonValue;
  finalizedAt: Date | null;
}

type Client = Prisma.TransactionClient | typeof prisma;

/** Rows of the projects to leave out, such as the Chief of Staff's own. */
const notIn = (exclude: string[] | undefined) =>
  exclude && exclude.length > 0 ? { projectId: { notIn: exclude } } : {};
/** One `projectId` condition, so a named project and the exclusions both apply. */
const projectScope = (projectId: string | undefined, exclude: string[] | undefined) => {
  if (projectId === undefined) {
    return notIn(exclude);
  }
  return exclude && exclude.length > 0
    ? { projectId: { equals: projectId, notIn: exclude } }
    : { projectId };
};
/** The reserved cleared-marker row is not a workspace. */
const realWorkspaces = { workspaceId: { not: ACTIVITY_CLEARED_MARKER_ID } };

export const activityLedgerAccessor = {
  /** Idempotent on (sessionId, origin, sourceRef): the first row wins. Says whether this call inserted it. */
  async recordPrompt(
    row: PromptRow,
    client: Client = prisma
  ): Promise<{ id: string; inserted: boolean }> {
    const where = {
      sessionId_origin_sourceRef: {
        sessionId: row.sessionId,
        origin: row.origin,
        sourceRef: row.sourceRef,
      },
    };
    const existing = await client.activityPrompt.findUnique({ where, select: { id: true } });
    if (existing) {
      return { id: existing.id, inserted: false };
    }
    try {
      const created = await client.activityPrompt.create({
        data: { ...row, reconstructed: row.reconstructed ?? false },
        select: { id: true },
      });
      return { id: created.id, inserted: true };
    } catch (error) {
      // A concurrent attempt inserted the same prompt first; use its row, which is not ours.
      const winner = await client.activityPrompt.findUnique({ where, select: { id: true } });
      if (!winner) {
        throw error;
      }
      return { id: winner.id, inserted: false };
    }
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
    await this.writeUnfinalized(row, client);
  },

  /** After the archive committed. Idempotent: the first finalization wins. */
  async finalizeWorkspace(row: WorkspaceActivityRow, client: Client = prisma): Promise<boolean> {
    return await this.writeUnfinalized(row, client);
  },

  /**
   * Writes the row unless one is already finalized, in a single conditional update so concurrent
   * callers cannot both win. Returns whether this call wrote it.
   */
  async writeUnfinalized(row: WorkspaceActivityRow, client: Client): Promise<boolean> {
    const { workspaceId, createdAt: _createdAt, ...mutable } = row;
    const updated = await client.workspaceActivity.updateMany({
      where: { workspaceId, finalizedAt: null },
      data: mutable,
    });
    if (updated.count > 0) {
      return true;
    }
    const existing = await client.workspaceActivity.findUnique({
      where: { workspaceId },
      select: { workspaceId: true },
    });
    if (existing) {
      return false;
    }
    try {
      await client.workspaceActivity.create({ data: row });
      return true;
    } catch {
      // Another writer created it between the check and the insert; it holds the row.
      return false;
    }
  },

  async pruneOlderThan(
    cutoff: Date
  ): Promise<{ prompts: number; turns: number; workspaces: number }> {
    const [prompts, turns, workspaces] = await prisma.$transaction([
      prisma.activityPrompt.deleteMany({ where: { createdAt: { lt: cutoff } } }),
      prisma.activityTurn.deleteMany({ where: { startedAt: { lt: cutoff } } }),
      prisma.workspaceActivity.deleteMany({
        where: {
          // Retention counts from when the workspace ended; live ones from when they began.
          OR: [{ endedAt: { lt: cutoff } }, { endedAt: null, createdAt: { lt: cutoff } }],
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
  /** Prompt facts without text, newest first, for counting and active-time estimates. */
  promptMetaInWindow(where: {
    since: Date;
    until: Date;
    projectId?: string;
    exclude?: string[];
    limit: number;
  }) {
    return prisma.activityPrompt.findMany({
      where: {
        createdAt: { gte: where.since, lt: where.until },
        ...projectScope(where.projectId, where.exclude),
      },
      select: { id: true, workspaceId: true, projectId: true, origin: true, createdAt: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: where.limit,
    });
  },

  /** The newest HUMAN prompts in the window, with text, for clustering. */
  humanPromptsInWindow(where: {
    since: Date;
    until: Date;
    projectId?: string;
    exclude?: string[];
    limit: number;
  }) {
    return prisma.activityPrompt.findMany({
      where: {
        origin: 'HUMAN',
        createdAt: { gte: where.since, lt: where.until },
        ...projectScope(where.projectId, where.exclude),
      },
      select: { id: true, workspaceId: true, projectId: true, createdAt: true, text: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: where.limit,
    });
  },

  turnsInWindow(where: {
    since: Date;
    until: Date;
    projectId?: string;
    exclude?: string[];
    limit: number;
  }) {
    return prisma.activityTurn.findMany({
      where: {
        startedAt: { gte: where.since, lt: where.until },
        ...projectScope(where.projectId, where.exclude),
      },
      select: {
        id: true,
        workspaceId: true,
        projectId: true,
        startedAt: true,
        endedAt: true,
        outcome: true,
        promptIds: true,
        commandSigs: true,
        interventions: true,
      },
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      take: where.limit,
    });
  },

  /** Turn facts the summary counts; leaves out the JSON columns. */
  turnOutcomesInWindow(where: {
    since: Date;
    until: Date;
    projectId?: string;
    exclude?: string[];
    limit: number;
  }) {
    return prisma.activityTurn.findMany({
      where: {
        startedAt: { gte: where.since, lt: where.until },
        ...projectScope(where.projectId, where.exclude),
      },
      select: { projectId: true, startedAt: true, outcome: true },
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      take: where.limit,
    });
  },

  /** The earliest HUMAN prompt of each workspace, whenever it was sent. */
  async firstHumanPrompts(workspaceIds: string[]): Promise<Map<string, string>> {
    const first = new Map<string, string>();
    await Promise.all(
      workspaceIds.map(async (workspaceId) => {
        const row = await prisma.activityPrompt.findFirst({
          where: { workspaceId, origin: 'HUMAN' },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { text: true },
        });
        if (row) {
          first.set(workspaceId, row.text);
        }
      })
    );
    return first;
  },

  /** Snapshots of workspaces created or archived in the window. */
  workspaceActivityInWindow(where: {
    since: Date;
    until: Date;
    projectId?: string;
    exclude?: string[];
    limit: number;
  }) {
    return prisma.workspaceActivity.findMany({
      where: {
        OR: [
          { createdAt: { gte: where.since, lt: where.until } },
          { archivedAt: { gte: where.since, lt: where.until } },
        ],
        ...realWorkspaces,
        ...projectScope(where.projectId, where.exclude),
      },
      orderBy: { workspaceId: 'asc' },
      take: where.limit,
    });
  },

  workspaceActivityByIds(workspaceIds: string[]) {
    return prisma.workspaceActivity.findMany({
      where: {
        workspaceId: { in: workspaceIds.filter((id) => id !== ACTIVITY_CLEARED_MARKER_ID) },
      },
    });
  },

  /** Snapshots whose name contains the text, newest first, strictly after the keyset cursor. */
  workspaceActivityNameMatches(where: {
    text: string;
    since?: Date;
    until?: Date;
    projectId?: string;
    exclude?: string[];
    before?: { at: Date; id: string };
    limit: number;
  }) {
    return prisma.workspaceActivity.findMany({
      where: {
        name: { contains: where.text },
        ...realWorkspaces,
        ...projectScope(where.projectId, where.exclude),
        ...(where.since || where.until ? { createdAt: { gte: where.since, lt: where.until } } : {}),
        ...(where.before
          ? {
              OR: [
                { createdAt: { lt: where.before.at } },
                { createdAt: where.before.at, workspaceId: { lt: where.before.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { workspaceId: 'desc' }],
      take: where.limit,
    });
  },

  /** HUMAN prompts containing the text, newest first, strictly after the keyset cursor. */
  searchHumanPrompts(where: {
    text: string;
    since?: Date;
    until?: Date;
    projectId?: string;
    exclude?: string[];
    before?: { at: Date; id: string };
    limit: number;
  }) {
    const range = { gte: where.since, lt: where.until };
    return prisma.activityPrompt.findMany({
      where: {
        origin: 'HUMAN',
        text: { contains: where.text },
        ...projectScope(where.projectId, where.exclude),
        ...(where.since || where.until ? { createdAt: range } : {}),
        ...(where.before
          ? {
              OR: [
                { createdAt: { lt: where.before.at } },
                { createdAt: where.before.at, id: { lt: where.before.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: where.limit,
    });
  },

  /** One workspace's HUMAN prompts after the keyset cursor, oldest first. */
  workspaceHumanPromptsAfter(
    workspaceId: string,
    after: { at: Date; id: string } | null,
    limit: number,
    exclude?: string[]
  ) {
    return prisma.activityPrompt.findMany({
      where: {
        workspaceId,
        origin: 'HUMAN',
        ...notIn(exclude),
        ...(after
          ? {
              OR: [{ createdAt: { gt: after.at } }, { createdAt: after.at, id: { gt: after.id } }],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
  },

  workspaceTurnsAfter(
    workspaceId: string,
    after: { at: Date; id: string } | null,
    limit: number,
    exclude?: string[]
  ) {
    return prisma.activityTurn.findMany({
      where: {
        workspaceId,
        ...notIn(exclude),
        ...(after
          ? {
              OR: [{ startedAt: { gt: after.at } }, { startedAt: after.at, id: { gt: after.id } }],
            }
          : {}),
      },
      orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
  },

  async otherPromptCounts(
    workspaceId: string,
    exclude?: string[]
  ): Promise<Record<string, number>> {
    const groups = await prisma.activityPrompt.groupBy({
      by: ['origin'],
      where: { workspaceId, origin: { not: 'HUMAN' }, ...notIn(exclude) },
      _count: { _all: true },
    });
    return Object.fromEntries(groups.map((group) => [group.origin, group._count._all]));
  },
};
