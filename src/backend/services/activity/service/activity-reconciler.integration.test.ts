import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';
import type { HistoryMessage } from '@/shared/acp-protocol';
import type { ActivityReconcilerPorts, BackfillWorkspace } from './activity-reconciler';

const warn = vi.hoisted(() => vi.fn());
vi.mock('@/backend/services/logger.service', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() }),
}));

let db: IntegrationDatabase;
let reconcile: typeof import('./activity-reconciler').reconcileActivity;
let ledgerModule: typeof import('./activity-ledger.service');

const NOW = new Date('2026-12-18T00:00:00Z');
const recent = new Date('2026-12-17T00:00:00Z');
const user = (iso: string, content: string): HistoryMessage => ({
  type: 'user',
  content,
  timestamp: iso,
});

function workspace(id: string, overrides: Partial<BackfillWorkspace> = {}): BackfillWorkspace {
  return {
    id,
    projectId: 'p1',
    projectName: 'Example',
    name: id,
    creationSource: 'MANUAL',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: recent,
    worktreePath: null,
    status: 'READY',
    sessions: [
      {
        id: `${id}-s1`,
        provider: 'CLAUDE',
        providerSessionId: `${id}-provider`,
        workflow: 'followup',
        claudeAccountId: null,
        codexAccountId: null,
        createdAt: new Date('2026-12-01T00:00:00Z'),
      },
    ],
    ...overrides,
  };
}

function ports(
  workspaces: BackfillWorkspace[],
  histories: Record<string, HistoryMessage[] | null>
): ActivityReconcilerPorts {
  return {
    listWorkspaces: async ({ since, afterId, take }) =>
      workspaces.filter((w) => w.updatedAt >= since && (!afterId || w.id > afterId)).slice(0, take),
    loadHistory: async (session) => histories[session.id] ?? null,
  };
}

beforeAll(async () => {
  db = await createIntegrationDatabase();
  vi.doMock('@/backend/db', () => ({ prisma: db.prisma }));
  ({ reconcileActivity: reconcile } = await vi.importActual('./activity-reconciler'));
  ledgerModule = await vi.importActual('./activity-ledger.service');
}, 30_000);
afterAll(async () => {
  vi.doUnmock('@/backend/db');
  await destroyIntegrationDatabase(db);
});
beforeEach(async () => {
  warn.mockClear();
  await db.prisma.activityPrompt.deleteMany();
  await db.prisma.activityTurn.deleteMany();
  await db.prisma.workspaceActivity.deleteMany();
});

describe('reconcileActivity', () => {
  it('backfills a workspace with no rows from history, marked reconstructed, then leaves it alone', async () => {
    const w = workspace('w1');
    const history = {
      'w1-s1': [user('2026-12-16T10:00:00Z', 'please help'), user('2026-12-16T11:00:00Z', 'again')],
    };
    const first = await reconcile(ports([w], history), new AbortController().signal, NOW);
    expect(first).toMatchObject({ backfilled: 1, promptsWritten: 2 });
    const rows = await db.prisma.activityPrompt.findMany({ orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => [r.origin, r.text, r.reconstructed])).toEqual([
      ['HUMAN', 'please help', true],
      ['HUMAN', 'again', true],
    ]);
    expect(await db.prisma.activityTurn.count({ where: { reconstructed: true } })).toBe(2);

    const second = await reconcile(ports([w], history), new AbortController().signal, NOW);
    expect(second.backfilled).toBe(0);
    expect(await db.prisma.activityPrompt.count()).toBe(2);
  });

  it('marks a workspace scanned even when its history is gone, so it is not retried', async () => {
    const w = workspace('w2');
    const result = await reconcile(ports([w], {}), new AbortController().signal, NOW);
    expect(result).toMatchObject({ backfilled: 1, historyMissing: 1, promptsWritten: 0 });
    expect(await db.prisma.workspaceActivity.count({ where: { workspaceId: 'w2' } })).toBe(1);
    expect((await reconcile(ports([w], {}), new AbortController().signal, NOW)).backfilled).toBe(0);
  });

  it("rebuilds only the history before a session's first live row, without duplicating it", async () => {
    await db.prisma.activityPrompt.create({
      data: {
        sessionId: 'w3-s1',
        workspaceId: 'w3',
        projectId: 'p1',
        origin: 'HUMAN',
        sourceRef: 'm',
        text: 'live',
        createdAt: new Date('2026-12-17T00:00:00Z'),
      },
    });
    const history = {
      'w3-s1': [
        user('2026-12-15T10:00:00Z', 'from before the ledger'),
        user('2026-12-17T00:00:00Z', 'live'),
        user('2026-12-17T01:00:00Z', 'after the first live row'),
      ],
    };
    const result = await reconcile(
      ports([workspace('w3')], history),
      new AbortController().signal,
      NOW
    );
    expect(result.backfilled).toBe(1);
    const rows = await db.prisma.activityPrompt.findMany({ orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => [r.text, r.reconstructed])).toEqual([
      ['from before the ledger', true],
      ['live', false],
    ]);
  });

  it('leaves a workspace unscanned when a read fails transiently, and retries it', async () => {
    let fail = true;
    const flaky: ActivityReconcilerPorts = {
      listWorkspaces: async () => [workspace('w9')],
      loadHistory: async () => {
        if (fail) {
          throw new Error('EMFILE: too many open files');
        }
        return [user('2026-12-16T10:00:00Z', 'finally')];
      },
    };
    const first = await reconcile(flaky, new AbortController().signal, NOW);
    expect(first).toMatchObject({ deferred: 1, backfilled: 0 });
    expect(await db.prisma.workspaceActivity.count({ where: { workspaceId: 'w9' } })).toBe(0);
    fail = false;
    const second = await reconcile(flaky, new AbortController().signal, NOW);
    expect(second).toMatchObject({ backfilled: 1, deferred: 0 });
    expect(await db.prisma.activityPrompt.count({ where: { workspaceId: 'w9' } })).toBe(1);
  });

  it('skips automated sessions and keeps no text for prompts it cannot attribute', async () => {
    const w = workspace('w10', {
      creationSource: 'EVENT_AGENT',
      sessions: [
        { ...workspace('w10').sessions[0]!, id: 'w10-first' },
        {
          ...workspace('w10').sessions[0]!,
          id: 'w10-review',
          workflow: 'adversarial-review',
          createdAt: new Date('2026-12-02T00:00:00Z'),
        },
        {
          ...workspace('w10').sessions[0]!,
          id: 'w10-chat',
          createdAt: new Date('2026-12-03T00:00:00Z'),
        },
      ],
    });
    const history = {
      'w10-first': [user('2026-12-16T10:00:00Z', 'Run the audit')],
      'w10-review': [user('2026-12-16T11:00:00Z', 'REVIEW PROMPT TEXT')],
      'w10-chat': [user('2026-12-16T12:00:00Z', 'SOMEONE ELSES TEXT')],
    };
    await reconcile(ports([w], history), new AbortController().signal, NOW);
    const rows = await db.prisma.activityPrompt.findMany({ orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => [r.sessionId, r.origin, r.text])).toEqual([
      ['w10-first', 'AUTOMATION', 'automation'],
      ['w10-chat', 'SYSTEM', 'unattributed prompt'],
    ]);
  });

  it('does not roll back unrelated writes when a backfill batch fails', async () => {
    const { activityLedgerAccessor } = await vi.importActual<
      typeof import('@/backend/services/activity/resources/activity-ledger.accessor')
    >('@/backend/services/activity/resources/activity-ledger.accessor');
    const bad = {
      prompts: [
        {
          sessionId: 's',
          workspaceId: 'wx',
          projectId: 'p1',
          origin: 'HUMAN',
          sourceRef: 'bad',
          text: 'x',
          createdAt: new Date('2026-12-16T00:00:00Z'),
        },
      ],
      turns: [
        {
          promptRefs: [{ origin: 'HUMAN', sourceRef: 'bad' }],
          row: {
            sessionId: 's',
            workspaceId: 'wx',
            projectId: 'p1',
            startedAt: new Date('invalid'),
            endedAt: null,
            outcome: null,
            interventions: [],
            commandSigs: [],
            touchedDirs: [],
            extractorVersion: 1,
          },
        },
      ],
      runStartedAt: NOW,
    };
    const [failed, unrelated] = await Promise.allSettled([
      activityLedgerAccessor.saveReconstructedBatch(bad),
      db.prisma.activityPrompt.create({
        data: {
          sessionId: 'live',
          workspaceId: 'wl',
          projectId: 'p1',
          origin: 'HUMAN',
          sourceRef: 'unrelated',
          text: 'kept',
          createdAt: NOW,
        },
      }),
    ]);
    expect(failed.status).toBe('rejected');
    expect(unrelated.status).toBe('fulfilled');
    expect(await db.prisma.activityPrompt.count({ where: { sourceRef: 'unrelated' } })).toBe(1);
    expect(await db.prisma.activityPrompt.count({ where: { sourceRef: 'bad' } })).toBe(0);
  });

  it('writes nothing for a run that started before the history was cleared', async () => {
    const { activityLedgerAccessor } = await vi.importActual<
      typeof import('@/backend/services/activity/resources/activity-ledger.accessor')
    >('@/backend/services/activity/resources/activity-ledger.accessor');
    await activityLedgerAccessor.clearAll(new Date('2026-12-18T00:30:00Z'));
    const saved = await activityLedgerAccessor.saveReconstructedBatch({
      prompts: [
        {
          sessionId: 's',
          workspaceId: 'wc',
          projectId: 'p1',
          origin: 'HUMAN',
          sourceRef: 'old',
          text: 'x',
          createdAt: new Date('2026-12-16T00:00:00Z'),
        },
      ],
      turns: [],
      runStartedAt: NOW,
    });
    expect(saved).toEqual({ saved: false });
    expect(await db.prisma.activityPrompt.count()).toBe(0);
  });

  it('finalizes an archived workspace whose snapshot never got its archive time', async () => {
    await db.prisma.workspaceActivity.create({
      data: {
        workspaceId: 'w4',
        projectId: 'p1',
        projectName: 'Example',
        name: 'kept name',
        creationSource: 'MANUAL',
        createdAt: recent,
        prFacts: [{ url: 'https://example.test/pr/4', state: 'MERGED' }],
      },
    });
    const w = workspace('w4', { status: 'ARCHIVED' });
    const result = await reconcile(ports([w], {}), new AbortController().signal, NOW);
    expect(result.finalized).toBe(1);
    const row = await db.prisma.workspaceActivity.findUniqueOrThrow({
      where: { workspaceId: 'w4' },
    });
    expect(row.finalizedAt).not.toBeNull();
    expect(row.endedAt?.getTime()).toBe(recent.getTime());
    expect(row.name).toBe('kept name');
    expect(row.prFacts).toEqual([{ url: 'https://example.test/pr/4', state: 'MERGED' }]);
  });

  it('logs drift when history has more user prompts than were recorded, with counts only', async () => {
    const ledger = new ledgerModule.ActivityLedgerService();
    ledger.configure({
      readWorkspace: async () => ({
        projectId: 'p1',
        projectName: 'Example',
        name: 'w5',
        creationSource: 'MANUAL',
        createdAt: recent,
        prFacts: [],
      }),
      readShellInputs: () => [],
    });
    const handle = ledger.beginTurn({
      sessionId: 'w5-s1',
      workspaceId: 'w5',
      provenance: [{ origin: 'HUMAN', sourceRef: 'm1', text: 'recorded' }],
      now: new Date('2026-12-16T10:00:00Z'),
    });
    await ledger.drain();
    expect(handle).not.toBeNull();
    const history = {
      'w5-s1': [
        user('2026-12-16T10:00:00Z', 'recorded'),
        user('2026-12-16T12:00:00Z', 'a prompt no writer recorded SECRET'),
      ],
    };
    const run = () =>
      reconcile(ports([workspace('w5')], history), new AbortController().signal, NOW);
    // The first run scans the workspace; drift is checked once it has been scanned.
    await run();
    const result = await run();
    expect(result.drifted).toBe(1);
    const [message, data] = warn.mock.calls[0] ?? [];
    expect(message).toContain('drift');
    expect(data).toMatchObject({ workspaceId: 'w5', inHistory: 2, recorded: 1 });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('SECRET');
  });

  it('stops when aborted and caps the work per run', async () => {
    const many = Array.from({ length: 30 }, (_, i) => workspace(`m${String(i).padStart(2, '0')}`));
    const result = await reconcile(ports(many, {}), new AbortController().signal, NOW);
    expect(result.backfilled).toBe(20);
    const controller = new AbortController();
    controller.abort();
    expect((await reconcile(ports(many, {}), controller.signal, NOW)).backfilled).toBe(0);
  });

  it('leaves workspaces older than the retention window alone', async () => {
    const stale = workspace('stale', { updatedAt: new Date('2025-01-01T00:00:00Z') });
    const result = await reconcile(ports([stale], {}), new AbortController().signal, NOW);
    expect(result.scanned).toBe(0);
  });

  it('never rebuilds history from before the last clear', async () => {
    const { activityLedgerAccessor } = await vi.importActual<
      typeof import('@/backend/services/activity/resources/activity-ledger.accessor')
    >('@/backend/services/activity/resources/activity-ledger.accessor');
    await activityLedgerAccessor.clearAll(new Date('2026-12-16T12:00:00Z'));
    const history = {
      'w6-s1': [
        user('2026-12-16T10:00:00Z', 'before the clear'),
        user('2026-12-17T10:00:00Z', 'after'),
      ],
    };
    await reconcile(ports([workspace('w6')], history), new AbortController().signal, NOW);
    expect((await db.prisma.activityPrompt.findMany()).map((r) => r.text)).toEqual(['after']);
  });

  it('does not count an automated workspace instruction as a missed user prompt', async () => {
    const ledger = new ledgerModule.ActivityLedgerService();
    ledger.configure({
      readWorkspace: async () => ({
        projectId: 'p1',
        projectName: 'Example',
        name: 'w7',
        creationSource: 'PERIODIC_TASK',
        createdAt: recent,
        prFacts: [],
      }),
      readShellInputs: () => [],
    });
    ledger.beginTurn({
      sessionId: 'w7-s1',
      workspaceId: 'w7',
      provenance: [
        { origin: 'INITIAL_INSTRUCTION', sourceRef: 'initial-workspace-w7', text: 'Run the audit' },
      ],
      now: new Date('2026-12-16T10:00:00Z'),
    });
    await ledger.drain();
    const history = { 'w7-s1': [user('2026-12-16T10:00:00Z', 'Run the audit')] };
    const result = await reconcile(
      ports([workspace('w7', { creationSource: 'PERIODIC_TASK' })], history),
      new AbortController().signal,
      NOW
    );
    expect(result.drifted).toBe(0);
  });

  it('does not wait on a provider read that outlives the run', async () => {
    const controller = new AbortController();
    const hanging: ActivityReconcilerPorts = {
      listWorkspaces: async () => [workspace('w8')],
      loadHistory: () => new Promise(() => undefined),
    };
    const run = reconcile(hanging, controller.signal, NOW);
    setTimeout(() => controller.abort(), 20);
    await expect(run).resolves.toMatchObject({ backfilled: 0, historyMissing: 0 });
    // Cut short mid-read, so the workspace is left unscanned for the next run.
    expect(await db.prisma.workspaceActivity.count({ where: { workspaceId: 'w8' } })).toBe(0);
  });
});
