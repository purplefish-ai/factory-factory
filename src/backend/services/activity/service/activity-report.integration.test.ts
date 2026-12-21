import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';
import { ACTIVITY_CLEARED_MARKER_ID } from '@/shared/activity-ledger';

const MIN = 60_000;
const T0 = Date.parse('2026-12-10T09:00:00Z');
let db: IntegrationDatabase;
let reports: InstanceType<typeof import('./activity-report.service').ActivityReportService>;
let reportModule: typeof import('./activity-report.service');

let seq = 0;
async function addPrompt(input: {
  workspaceId?: string;
  projectId?: string;
  origin?: string;
  text: string;
  minute: number;
}) {
  seq += 1;
  return await db.prisma.activityPrompt.create({
    data: {
      sessionId: 's1',
      workspaceId: input.workspaceId ?? 'w1',
      projectId: input.projectId ?? 'p1',
      origin: input.origin ?? 'HUMAN',
      sourceRef: `ref-${seq}`,
      text: input.text,
      createdAt: new Date(T0 + input.minute * MIN),
    },
  });
}

beforeAll(async () => {
  db = await createIntegrationDatabase();
  vi.doMock('@/backend/db', () => ({ prisma: db.prisma }));
  reportModule = await vi.importActual('./activity-report.service');
  reports = new reportModule.ActivityReportService();
}, 30_000);
afterAll(async () => {
  vi.doUnmock('@/backend/db');
  await destroyIntegrationDatabase(db);
});
beforeEach(async () => {
  await db.prisma.activityPrompt.deleteMany();
  await db.prisma.activityTurn.deleteMany();
  await db.prisma.workspaceActivity.deleteMany();
});

const noWindow = { start: null, end: null };
const search = (extra: Partial<Parameters<typeof reports.search>[0]> = {}) =>
  reports.search({
    query: 'deploy',
    window: noWindow,
    limit: 2,
    live: [],
    exclude: [],
    timeZone: 'UTC',
    ...extra,
  });

describe('search', () => {
  it('pages through matching prompts and workspace names with a stable keyset cursor', async () => {
    for (let index = 0; index < 5; index += 1) {
      await addPrompt({ text: `Please DEPLOY the thing ${index}`, minute: index });
    }
    await addPrompt({ text: 'unrelated', minute: 10 });
    await addPrompt({ text: 'deploy but from mail', origin: 'MAIL', minute: 11 });
    const live = [
      { workspaceId: 'w9', name: 'Deploy script', projectId: 'p1', createdAt: T0 + 2.5 * MIN },
    ];
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 6; page += 1) {
      const result = await search({ live, cursor });
      seen.push(...result.page.map((item) => `${item.kind}:${item.at}`));
      if (page === 0) {
        // A prompt inserted between pages, newer than the cursor, must not shift later pages.
        await addPrompt({ text: 'deploy late arrival', minute: 50 });
      }
      if (!result.nextCursor) {
        break;
      }
      cursor = result.nextCursor;
    }
    expect(seen).toHaveLength(6);
    expect(new Set(seen).size).toBe(6);
    expect(seen.filter((entry) => entry.startsWith('WORKSPACE_NAME'))).toHaveLength(1);
    // Newest first.
    const times = seen.map((entry) => entry.slice(entry.indexOf(':') + 1));
    expect(times).toEqual([...times].sort().reverse());
  });

  it('is case-insensitive, searches HUMAN prompts only and respects the window and project', async () => {
    await addPrompt({ text: 'Deploy to staging', minute: 0 });
    await addPrompt({ text: 'deploy to prod', minute: 120, projectId: 'p2', workspaceId: 'w2' });
    await addPrompt({ text: 'deploy via automation', origin: 'AUTOMATION', minute: 1 });
    expect((await search({ limit: 10 })).page).toHaveLength(2);
    expect(
      (await search({ limit: 10, window: { start: T0 + 60 * MIN, end: T0 + 180 * MIN } })).page
    ).toHaveLength(1);
    const scoped = await search({ limit: 10, projectId: 'p2' });
    expect(scoped.page.map((item) => item.workspaceId)).toEqual(['w2']);
  });

  it('caps excerpts around the match', async () => {
    await addPrompt({ text: `${'a '.repeat(300)}deploy${' b'.repeat(300)}`, minute: 0 });
    const [item] = (await search({ limit: 10 })).page;
    expect(item?.excerpt.length).toBeLessThanOrEqual(202);
    expect(item?.excerpt.toLowerCase()).toContain('deploy');
  });

  it('pages archived workspace names too and returns their names', async () => {
    for (let index = 0; index < 5; index += 1) {
      await db.prisma.workspaceActivity.create({
        data: {
          workspaceId: `arch${index}`,
          projectId: 'p1',
          projectName: 'One',
          name: `Deploy tool ${index}`,
          creationSource: 'MANUAL',
          createdAt: new Date(T0 + index * MIN),
          archivedAt: new Date(T0 + 99 * MIN),
          prFacts: [],
        },
      });
    }
    const seen: (string | null)[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 6; page += 1) {
      const result = await search({ limit: 2, cursor });
      seen.push(...result.page.map((item) => item.workspaceName));
      if (!result.nextCursor) {
        break;
      }
      cursor = result.nextCursor;
    }
    expect(seen).toEqual([
      'Deploy tool 4',
      'Deploy tool 3',
      'Deploy tool 2',
      'Deploy tool 1',
      'Deploy tool 0',
    ]);
  });

  it('excerpts around a match whose lowercase form changes length', () => {
    // U+0130 lowercases to two code units; the match must still land on the right characters.
    const text = `${'İ'.repeat(100)} the deploy step`;
    const excerpt = reportModule.matchExcerpt(text, 'deploy');
    expect(excerpt).toContain('deploy');
  });

  it('rejects a malformed cursor', async () => {
    await expect(search({ cursor: 'nonsense' })).rejects.toMatchObject({
      name: 'ActivityWindowError',
      message: 'Invalid cursor.',
    });
  });
});

describe('readWorkspace', () => {
  it('pages prompts and turns in time order and reports facts on the first page only', async () => {
    for (let index = 0; index < 4; index += 1) {
      await addPrompt({ text: `prompt ${index}`, minute: index * 10 });
      await db.prisma.activityTurn.create({
        data: {
          sessionId: 's1',
          workspaceId: 'w1',
          projectId: 'p1',
          promptIds: [],
          startedAt: new Date(T0 + (index * 10 + 1) * MIN),
          endedAt: new Date(T0 + (index * 10 + 3) * MIN),
          outcome: 'COMPLETED',
          interventions: [{ kind: 'APPROVAL', sig: 'git push' }],
          commandSigs: ['git status', 'git push'],
          touchedDirs: [],
          extractorVersion: 1,
        },
      });
    }
    await addPrompt({ text: 'from mail', origin: 'MAIL', minute: 5 });
    await addPrompt({ text: 'other workspace', workspaceId: 'w2', minute: 5 });
    await db.prisma.workspaceActivity.create({
      data: {
        workspaceId: 'w1',
        projectId: 'p1',
        projectName: 'One',
        name: 'First',
        creationSource: 'MANUAL',
        createdAt: new Date(T0),
        prFacts: [{ url: 'https://example.test/pr/1', state: 'MERGED' }],
      },
    });

    const types: string[] = [];
    let cursor: string | undefined;
    let first = true;
    for (let page = 0; page < 10; page += 1) {
      const result = await reports.readWorkspace({
        workspaceId: 'w1',
        cursor,
        limit: 3,
        exclude: [],
      });
      expect(result.items.length).toBeLessThanOrEqual(3);
      expect(result.facts === null).toBe(!first);
      expect(result.otherPromptCounts === null).toBe(!first);
      if (first) {
        expect(result.facts).toMatchObject({ name: 'First', projectName: 'One' });
        expect(result.otherPromptCounts).toEqual({ MAIL: 1 });
      }
      first = false;
      types.push(...result.items.map((item) => item.type));
      if (!result.nextCursor) {
        break;
      }
      cursor = result.nextCursor;
    }
    expect(types).toEqual(['PROMPT', 'TURN', 'PROMPT', 'TURN', 'PROMPT', 'TURN', 'PROMPT', 'TURN']);
  });

  it('returns prompt text as stored, turns with signatures, and null facts for a live workspace', async () => {
    await addPrompt({ text: 'x'.repeat(5000), minute: 0 });
    await db.prisma.activityTurn.create({
      data: {
        sessionId: 's1',
        workspaceId: 'w1',
        projectId: 'p1',
        promptIds: [],
        startedAt: new Date(T0 + MIN),
        endedAt: new Date(T0 + 4 * MIN),
        outcome: 'INTERRUPTED',
        interventions: [{ kind: 'QUESTION', sig: 'AskUserQuestion' }],
        commandSigs: ['git status', 'pnpm check'],
        touchedDirs: [],
        extractorVersion: 1,
      },
    });
    const result = await reports.readWorkspace({ workspaceId: 'w1', limit: 5, exclude: [] });
    expect(result.facts).toBeNull();
    expect(result.items[0]).toMatchObject({ type: 'PROMPT', text: 'x'.repeat(5000) });
    expect(result.items[1]).toEqual({
      type: 'TURN',
      at: new Date(T0 + MIN).toISOString(),
      endedAt: new Date(T0 + 4 * MIN).toISOString(),
      outcome: 'INTERRUPTED',
      promptIds: [],
      commandSignatures: ['git status', 'pnpm check'],
      interventions: [{ kind: 'QUESTION', sig: 'AskUserQuestion' }],
    });
  });
});

describe('patterns and summary bounds', () => {
  it('loads at most 2000 prompts, newest first, and says when it truncated', async () => {
    await db.prisma.activityPrompt.createMany({
      data: Array.from({ length: reportModule.PATTERN_PROMPT_LIMIT + 5 }, (_, index) => ({
        sessionId: 's1',
        workspaceId: 'w1',
        projectId: 'p1',
        origin: 'HUMAN',
        sourceRef: `bulk-${index}`,
        text: 'run the checks and fix whatever fails',
        createdAt: new Date(T0 + index * 1000),
      })),
    });
    const result = await reports.patterns({
      window: { start: T0 - MIN, end: T0 + 7 * 86_400_000 },
      minOccurrences: 3,
      limit: 5,
      exclude: [],
    });
    expect(result.promptsAnalysed).toBe(reportModule.PATTERN_PROMPT_LIMIT);
    expect(result.truncated).toBe(true);
    expect(result.patterns[0]?.cost.occurrences).toBe(reportModule.PATTERN_PROMPT_LIMIT);
    expect(result.patterns[0]?.examples).toHaveLength(5);
    // The five oldest rows were cut; the examples start at the sixth.
    const oldest = await db.prisma.activityPrompt.findMany({
      orderBy: { createdAt: 'asc' },
      take: 5,
      select: { id: true },
    });
    const exampleIds = result.patterns[0]?.examples.map((example) => example.promptId) ?? [];
    expect(exampleIds.filter((id) => oldest.some((row) => row.id === id))).toEqual([]);
    expect(result.patterns[0]?.examples[0]?.at).toBe(T0 + 5 * 1000);
  });

  it('summarises a window from the ledger rows', async () => {
    await addPrompt({ text: 'first prompt of the workspace', minute: 0 });
    await addPrompt({ text: 'second prompt', minute: 3 });
    await addPrompt({ text: 'mail', origin: 'MAIL', minute: 4 });
    await db.prisma.activityTurn.create({
      data: {
        sessionId: 's1',
        workspaceId: 'w1',
        projectId: 'p1',
        promptIds: [],
        startedAt: new Date(T0),
        outcome: 'COMPLETED',
        interventions: [],
        commandSigs: [],
        touchedDirs: [],
        extractorVersion: 1,
      },
    });
    const result = await reports.summary({
      window: { start: T0 - 60 * MIN, end: T0 + 24 * 60 * MIN },
      timeZone: 'UTC',
      exclude: [],
      live: [],
      projectNames: new Map([['p1', 'One']]),
    });
    expect(result.totals).toMatchObject({
      humanPrompts: 2,
      otherPrompts: { MAIL: 1 },
      estimatedActiveMinutes: 8,
      turns: { total: 1, byOutcome: { COMPLETED: 1 } },
    });
    expect(result.workspaces).toEqual([
      expect.objectContaining({
        workspaceId: 'w1',
        humanPromptsInWindow: 2,
        firstHumanPromptExcerpt: 'first prompt of the workspace',
      }),
    ]);
    expect(result.truncated).toBe(false);
  });
});

describe('rows that are not the user work', () => {
  const windowAround = { start: T0 - MIN, end: T0 + 60 * MIN };

  async function seedChiefOfStaffRows() {
    await addPrompt({ text: 'deploy the app', minute: 0 });
    await addPrompt({
      text: 'deploy summarize my week',
      projectId: 'cos',
      workspaceId: 'cosw',
      minute: 1,
    });
    await db.prisma.activityTurn.createMany({
      data: ['p1', 'cos'].map((projectId, index) => ({
        sessionId: `s${index}`,
        workspaceId: projectId === 'cos' ? 'cosw' : 'w1',
        projectId,
        promptIds: [],
        startedAt: new Date(T0),
        outcome: 'COMPLETED',
        interventions: [],
        commandSigs: [],
        touchedDirs: [],
        extractorVersion: 1,
      })),
    });
    for (const [workspaceId, projectId] of [
      ['arch-real', 'p1'],
      ['arch-cos', 'cos'],
      [ACTIVITY_CLEARED_MARKER_ID, 'p1'],
    ] as const) {
      await db.prisma.workspaceActivity.create({
        data: {
          workspaceId,
          projectId,
          projectName: 'Name',
          name: `Deploy ${workspaceId}`,
          creationSource: 'MANUAL',
          createdAt: new Date(T0),
          archivedAt: new Date(T0 + MIN),
          prFacts: [],
        },
      });
    }
  }

  it('leaves the Chief of Staff project out of the summary, patterns, search and drill-down', async () => {
    await seedChiefOfStaffRows();
    const summary = await reports.summary({
      window: windowAround,
      timeZone: 'UTC',
      exclude: ['cos'],
      live: [],
      projectNames: new Map(),
    });
    expect(summary.totals.humanPrompts).toBe(1);
    expect(summary.totals.turns.total).toBe(1);
    expect(summary.workspaces.map((workspace) => workspace.workspaceId)).toEqual(['w1']);

    const found = await search({ limit: 10, exclude: ['cos'] });
    expect(found.page.map((item) => item.workspaceId).sort()).toEqual(['arch-real', 'w1']);

    const read = await reports.readWorkspace({ workspaceId: 'cosw', limit: 10, exclude: ['cos'] });
    expect(read.items).toEqual([]);

    const patterns = await reports.patterns({
      window: windowAround,
      minOccurrences: 2,
      limit: 5,
      exclude: ['cos'],
    });
    expect(patterns.promptsAnalysed).toBe(1);
    expect(patterns.turnsAnalysed).toBe(1);
  });

  it('applies a named project and the exclusions together', async () => {
    await seedChiefOfStaffRows();
    await addPrompt({ text: 'deploy other', projectId: 'p2', workspaceId: 'w2', minute: 2 });
    const scoped = await search({ limit: 10, projectId: 'p1', exclude: ['cos'] });
    expect(scoped.page.map((item) => item.projectId)).toEqual(['p1', 'p1']);
    // Naming an excluded project yields nothing rather than its rows.
    expect((await search({ limit: 10, projectId: 'cos', exclude: ['cos'] })).page).toEqual([]);
    const summary = await reports.summary({
      window: windowAround,
      timeZone: 'UTC',
      projectId: 'cos',
      exclude: ['cos'],
      live: [],
      projectNames: new Map(),
    });
    expect(summary.totals.humanPrompts).toBe(0);
    expect(summary.totals.turns.total).toBe(0);
  });

  it('does not count other-origin prompts of an excluded workspace', async () => {
    await addPrompt({
      text: 'mail',
      origin: 'MAIL',
      projectId: 'cos',
      workspaceId: 'cosw',
      minute: 0,
    });
    const read = await reports.readWorkspace({ workspaceId: 'cosw', limit: 5, exclude: ['cos'] });
    expect(read.otherPromptCounts).toEqual({});
  });

  it('never treats the cleared marker row as a workspace', async () => {
    await seedChiefOfStaffRows();
    const summary = await reports.summary({
      window: windowAround,
      timeZone: 'UTC',
      exclude: ['cos'],
      live: [],
      projectNames: new Map(),
    });
    expect(summary.totals.workspacesCreated).toBe(1);
    expect(summary.totals.workspacesArchived).toBe(1);

    const names = (await search({ limit: 10, exclude: ['cos'] })).page.map(
      (item) => item.workspaceId
    );
    expect(names).not.toContain(ACTIVITY_CLEARED_MARKER_ID);

    const read = await reports.readWorkspace({
      workspaceId: ACTIVITY_CLEARED_MARKER_ID,
      limit: 5,
      exclude: [],
    });
    expect(read.facts).toBeNull();
  });
});
