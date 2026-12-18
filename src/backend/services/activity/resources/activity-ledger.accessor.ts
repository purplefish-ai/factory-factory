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
  endedAt: Date | null;
  prFacts: Prisma.InputJsonValue;
  finalizedAt: Date | null;
}

type Client = Prisma.TransactionClient | typeof prisma;

/** The id of the row that records the last clear. It is not a workspace. */
export const CLEARED_MARKER_ID = 'activity-ledger:cleared';

function markerRow(now: Date) {
  return {
    workspaceId: CLEARED_MARKER_ID,
    projectId: '',
    projectName: '',
    name: 'history cleared',
    creationSource: 'MANUAL',
    createdAt: now,
    prFacts: [],
  };
}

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
          OR: [
            { endedAt: { lt: cutoff } },
            {
              endedAt: null,
              createdAt: { lt: cutoff },
              // A workspace read recently keeps its scanned marker, or it would be read every run.
              OR: [{ reconstructedAt: null }, { reconstructedAt: { lt: cutoff } }],
            },
          ],
        },
      }),
    ]);
    return { prompts: prompts.count, turns: turns.count, workspaces: workspaces.count };
  },

  /**
   * Deletes every row, then leaves one marker saying when. The reconciler reads it so history from
   * before the clear is never rebuilt.
   */
  async clearAll(
    now = new Date()
  ): Promise<{ prompts: number; turns: number; workspaces: number }> {
    const [prompts, turns, workspaces] = await prisma.$transaction([
      prisma.activityPrompt.deleteMany({}),
      prisma.activityTurn.deleteMany({}),
      prisma.workspaceActivity.deleteMany({ where: { workspaceId: { not: CLEARED_MARKER_ID } } }),
      prisma.workspaceActivity.upsert({
        where: { workspaceId: CLEARED_MARKER_ID },
        create: markerRow(now),
        update: { createdAt: now },
      }),
    ]);
    return { prompts: prompts.count, turns: turns.count, workspaces: workspaces.count };
  },

  /** When the history was last cleared, or null if it never was. */
  async clearedAt(): Promise<Date | null> {
    const marker = await prisma.workspaceActivity.findUnique({
      where: { workspaceId: CLEARED_MARKER_ID },
      select: { createdAt: true },
    });
    return marker?.createdAt ?? null;
  },

  /** Which of these workspaces have had their provider history read. */
  async scannedWorkspaces(workspaceIds: string[]): Promise<Set<string>> {
    const rows = await prisma.workspaceActivity.findMany({
      where: { workspaceId: { in: workspaceIds }, reconstructedAt: { not: null } },
      select: { workspaceId: true },
    });
    return new Set(rows.map((row) => row.workspaceId));
  },

  /** Which of these workspaces have rows recorded at the source. */
  async workspacesWithLiveRows(workspaceIds: string[]): Promise<Set<string>> {
    const rows = await prisma.activityPrompt.findMany({
      where: { workspaceId: { in: workspaceIds }, reconstructed: false },
      select: { workspaceId: true },
      distinct: ['workspaceId'],
    });
    return new Set(rows.map((row) => row.workspaceId));
  },

  /**
   * Saves one small batch of rebuilt rows in its own short transaction. Inside it, history from
   * before the last clear is dropped, and so is anything at or after a session's first row recorded
   * at the source, so a rebuild can neither undo a clear nor duplicate a live row. The unique keys
   * make a repeated or partial write safe.
   */
  async saveReconstructedBatch(input: {
    prompts: PromptRow[];
    turns: Array<{
      promptRefs: Array<{ origin: string; sourceRef: string }>;
      row: Omit<TurnRow, 'promptIds'>;
    }>;
    /** When the run began; a clear after this means the run is working from stale permission. */
    runStartedAt: Date;
  }): Promise<{ saved: boolean }> {
    return await prisma.$transaction(async (tx) => {
      const marker = await tx.workspaceActivity.findUnique({
        where: { workspaceId: CLEARED_MARKER_ID },
        select: { createdAt: true },
      });
      if (marker && marker.createdAt > input.runStartedAt) {
        return { saved: false };
      }
      const sessionIds = [...new Set(input.prompts.map((prompt) => prompt.sessionId))];
      const live = await tx.activityPrompt.groupBy({
        by: ['sessionId'],
        where: { sessionId: { in: sessionIds }, reconstructed: false },
        _min: { createdAt: true },
      });
      const liveFrom = new Map(live.map((row) => [row.sessionId, row._min.createdAt]));
      const keep = (sessionId: string, at: Date) => {
        const from = liveFrom.get(sessionId);
        return !(from && at >= from);
      };
      const ids = new Map<string, string>();
      for (const prompt of input.prompts) {
        if (keep(prompt.sessionId, prompt.createdAt)) {
          ids.set(
            `${prompt.origin}\u0000${prompt.sourceRef}`,
            (await this.recordPrompt(prompt, tx)).id
          );
        }
      }
      for (const turn of input.turns) {
        const promptIds = turn.promptRefs.flatMap((ref) => {
          const id = ids.get(`${ref.origin}\u0000${ref.sourceRef}`);
          return id ? [id] : [];
        });
        if (promptIds.length > 0) {
          await this.openTurn({ ...turn.row, promptIds }, tx);
        }
      }
      return { saved: true };
    });
  },

  /**
   * Records that provider history was read for this workspace, last, after its rows are saved. An
   * existing snapshot keeps its identity and PR facts.
   */
  async markScanned(row: WorkspaceActivityRow, at: Date): Promise<void> {
    const updated = await prisma.workspaceActivity.updateMany({
      where: { workspaceId: row.workspaceId },
      data: { reconstructedAt: at },
    });
    if (updated.count === 0) {
      try {
        await prisma.workspaceActivity.create({ data: { ...row, reconstructedAt: at } });
      } catch (error) {
        // Another writer created the row between the update and the insert; it holds the marker's place.
        const code = (error as { code?: string }).code;
        if (code !== 'P2002') {
          throw error;
        }
        await prisma.workspaceActivity.updateMany({
          where: { workspaceId: row.workspaceId },
          data: { reconstructedAt: at },
        });
      }
    }
  },

  /** The earliest prompt each of these sessions recorded at the source. */
  async firstLivePromptBySession(sessionIds: string[]): Promise<Map<string, Date>> {
    const rows = await prisma.activityPrompt.groupBy({
      by: ['sessionId'],
      where: { sessionId: { in: sessionIds }, reconstructed: false },
      _min: { createdAt: true },
    });
    return new Map(
      rows.flatMap((row) =>
        row._min.createdAt ? [[row.sessionId, row._min.createdAt] as const] : []
      )
    );
  },

  /** Marks an existing snapshot archived without touching its identity or PR facts. */
  async finalizeExisting(workspaceId: string, archivedAt: Date): Promise<boolean> {
    const updated = await prisma.workspaceActivity.updateMany({
      where: { workspaceId, finalizedAt: null },
      data: { archivedAt, endedAt: archivedAt, finalizedAt: archivedAt },
    });
    return updated.count > 0;
  },

  /** Snapshots that were taken but never finalized, among these workspaces. */
  async unfinalizedSnapshots(workspaceIds: string[]): Promise<Set<string>> {
    const rows = await prisma.workspaceActivity.findMany({
      where: { workspaceId: { in: workspaceIds }, finalizedAt: null },
      select: { workspaceId: true },
    });
    return new Set(rows.map((row) => row.workspaceId));
  },

  /** Human prompts recorded at the source for a workspace since a time, for drift checks. */
  async countRecordedHumanPrompts(workspaceId: string, since: Date): Promise<number> {
    return await prisma.activityPrompt.count({
      where: { workspaceId, origin: 'HUMAN', reconstructed: false, createdAt: { gte: since } },
    });
  },

  async firstRecordedPromptAt(workspaceId: string): Promise<Date | null> {
    const first = await prisma.activityPrompt.findFirst({
      where: { workspaceId, reconstructed: false },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    });
    return first?.createdAt ?? null;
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

  /** A workspace's snapshot. The reserved cleared marker is not a workspace and reads as absent. */
  findWorkspaceActivity(workspaceId: string) {
    if (workspaceId === CLEARED_MARKER_ID) {
      return Promise.resolve(null);
    }
    return prisma.workspaceActivity.findUnique({ where: { workspaceId } });
  },
};
