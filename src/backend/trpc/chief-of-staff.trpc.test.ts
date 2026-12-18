import type { Request } from 'express';
import { describe, expect, it, vi } from 'vitest';
import type { AppContext } from '@/backend/app-context';
import { createChiefOfStaffMcpGrants } from '@/backend/lib/chief-of-staff-mcp-grant';
import { createWorkspacePrMcpGrants } from '@/backend/lib/workspace-pr-mcp-grant';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { chiefOfStaffRouter } from './chief-of-staff.trpc';
import { createContext } from './trpc';

const DAY = 24 * 60 * 60 * 1000;
// Fixed once: rows rebuilt for each page must keep the same sort keys.
const NOW = Date.now();
const iso = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();

function row(id: string, daysIdle: number, overrides: Record<string, unknown> = {}) {
  return {
    workspace: {
      id,
      name: `Workspace ${id}`,
      status: 'READY',
      parentWorkspaceId: null,
      createdAt: new Date(NOW - 100 * DAY),
      prs: [{ url: `https://github.com/o/r/pull/${id.length}`, state: 'MERGED' }],
      ...overrides,
    },
    derivedState: { kanbanColumn: 'DONE', isWorking: false },
    pendingRequestType: null,
    gitStats: { total: 3, additions: 2, deletions: 1, hasUncommitted: false },
    lastActivityAt: iso(daysIdle),
  };
}

const emptyTotals = {
  workspacesCreated: 0,
  workspacesFinished: 0,
  workspacesArchived: 0,
  humanPrompts: 0,
  otherPrompts: {},
  turns: { total: 0, byOutcome: {} },
  prsOnNewWorkspaces: 0,
  prsMerged: 0,
  estimatedActiveMinutes: 0,
};

function fixture() {
  const activityReports = {
    summary: vi.fn(async () => ({
      timeZone: 'America/New_York',
      window: { since: 'a', until: 'b' },
      method: 'm',
      days: [],
      totals: emptyTotals,
      workspaces: [],
      workspacesOmitted: 0,
      truncated: false,
    })),
    search: vi.fn(async (_input: unknown) => ({ page: [], nextCursor: null })),
    patterns: vi.fn(async () => ({
      method: 'm',
      promptsAnalysed: 0,
      turnsAnalysed: 0,
      truncated: false,
      patterns: [],
    })),
    readWorkspace: vi.fn(async (input: { workspaceId: string }) => ({
      workspaceId: input.workspaceId,
      facts: null,
      otherPromptCounts: null,
      items: [],
      nextCursor: null,
    })),
  };
  const registry = createChiefOfStaffMcpGrants();
  const active = vi.fn(() => true);
  const runtime = { sessionId: 's', workspaceId: 'cos-ws', incarnationId: 'i', isActive: active };
  const grant = registry.prepare(runtime);
  const fleetForProject = vi.fn(async (projectId: string) =>
    projectId === 'p1'
      ? [row('a', 30), row('b', 1)]
      : projectId === 'p2'
        ? [row('c', 10), { ...row('d', 0), lastActivityAt: null, gitStats: null }]
        : []
  );
  const list = vi.fn().mockResolvedValue([
    { id: 'p1', name: 'One', kind: 'CODE' },
    { id: 'p2', name: 'Two', kind: 'CODE' },
    { id: 'cos', name: 'Chief of Staff', kind: 'CHIEF_OF_STAFF' },
  ]);
  const appContext = unsafeCoerce<AppContext>({
    services: {
      configService: {
        getCorsConfig: () => ({ allowedOrigins: [], trustedLocalCidrs: [] }),
        getBackendHost: () => 'localhost',
      },
      chiefOfStaffMcpGrants: registry,
      projectManagementService: { list },
      workspaceQueryService: { fleetForProject },
      userSettingsQueryService: { getTimeZone: async () => 'America/New_York' },
      activityLedger: { reports: activityReports },
    },
  });
  const caller = (auth?: string) =>
    chiefOfStaffRouter.createCaller(
      createContext(appContext)({
        req: unsafeCoerce<Request>({
          ip: '127.0.0.1',
          socket: { localPort: 3001 },
          headers: { host: 'localhost:3001', authorization: auth },
        }),
      })
    );
  return {
    active,
    activityReports,
    caller,
    fleetForProject,
    authorization: `Bearer ${grant.token}`,
    grant,
  };
}

describe('Chief of Staff tools transport', () => {
  it('lists workspaces across projects, least recently active first, without its own project', async () => {
    const f = fixture();
    const result = await f.caller(f.authorization).listWorkspaces({});
    // d has never been active: it sorts by its creation, 100 days ago.
    expect(result.items.map((item) => item.workspaceId)).toEqual(['d', 'a', 'c', 'b']);
    expect(result.items[0]).toMatchObject({ lastActivityAt: null, gitStats: null });
    expect(result.items[1]).toMatchObject({
      projectId: 'p1',
      projectName: 'One',
      boardColumn: 'DONE',
      needsUser: false,
      pullRequests: [{ state: 'MERGED' }],
      gitStats: { additions: 2, deletions: 1, hasUncommitted: false },
    });
    expect(result.nextCursor).toBeNull();
    expect(f.fleetForProject).not.toHaveBeenCalledWith('cos');
  });

  it('filters by idle days and project, and pages with a cursor', async () => {
    const f = fixture();
    const caller = f.caller(f.authorization);
    const idle = await caller.listWorkspaces({ idleForDays: 7 });
    expect(idle.items.map((item) => item.workspaceId)).toEqual(['d', 'a', 'c']);

    const first = await caller.listWorkspaces({ limit: 2 });
    expect(first.items.map((item) => item.workspaceId)).toEqual(['d', 'a']);
    const second = await caller.listWorkspaces({ limit: 2, cursor: first.nextCursor ?? '' });
    expect(second).toMatchObject({ items: [{ workspaceId: 'c' }, { workspaceId: 'b' }] });
    expect(second.nextCursor).toBeNull();

    const project = await caller.listWorkspaces({ projectId: 'p2' });
    expect(project.items.map((item) => item.workspaceId)).toEqual(['d', 'c']);
  });

  it('does not skip a row when another row becomes active between pages', async () => {
    const f = fixture();
    const caller = f.caller(f.authorization);
    const first = await caller.listWorkspaces({ limit: 1 });
    expect(first.items.map((item) => item.workspaceId)).toEqual(['d']);
    // d becomes active and moves to the end; an offset of 1 would now skip a.
    f.fleetForProject.mockImplementation(async (projectId: string) =>
      projectId === 'p1'
        ? [row('a', 30), row('b', 1)]
        : projectId === 'p2'
          ? [row('c', 10), row('d', 0)]
          : []
    );
    const rest = await caller.listWorkspaces({ cursor: first.nextCursor ?? '' });
    // Every row after the cursor key, including d again at its new place.
    expect(rest.items.map((item) => item.workspaceId)).toEqual(['a', 'c', 'b', 'd']);
  });

  it('rejects a missing token, a token from another grant and a stopped runtime', async () => {
    const f = fixture();
    await expect(f.caller().listWorkspaces({})).rejects.toMatchObject({ code: 'UNAUTHORIZED' });

    const prOnly = createWorkspacePrMcpGrants().prepare({
      sessionId: 'x',
      workspaceId: 'y',
      incarnationId: 'z',
      isActive: () => true,
    });
    await expect(f.caller(`Bearer ${prOnly.token}`).listWorkspaces({})).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });

    f.active.mockReturnValue(false);
    await expect(f.caller(f.authorization).listWorkspaces({})).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    expect(f.fleetForProject).not.toHaveBeenCalled();
  });

  it('rejects a revoked grant and an invalid cursor', async () => {
    const f = fixture();
    await expect(
      f.caller(f.authorization).listWorkspaces({ cursor: 'nope' })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    f.grant.revoke();
    await expect(f.caller(f.authorization).listWorkspaces({})).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  });
});

type Caller = ReturnType<ReturnType<typeof fixture>['caller']>;

describe('Chief of Staff activity routes', () => {
  const window = { since: '2026-12-01', until: '2026-12-08' };
  const calls = {
    activitySummary: (c: Caller) => c.activitySummary(window),
    searchActivity: (c: Caller) => c.searchActivity({ query: 'deploy' }),
    findPatterns: (c: Caller) => c.findPatterns(window),
    readWorkspaceActivity: (c: Caller) => c.readWorkspaceActivity({ workspaceId: 'w1' }),
  } as const;

  it.each(Object.keys(calls) as (keyof typeof calls)[])(
    '%s needs a live Chief of Staff grant',
    async (name) => {
      const f = fixture();
      await expect(calls[name](f.caller())).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
      const prOnly = createWorkspacePrMcpGrants().prepare({
        sessionId: 'x',
        workspaceId: 'y',
        incarnationId: 'z',
        isActive: () => true,
      });
      await expect(calls[name](f.caller(`Bearer ${prOnly.token}`))).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
      });
      f.active.mockReturnValue(false);
      await expect(calls[name](f.caller(f.authorization))).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
      });
      f.grant.revoke();
      f.active.mockReturnValue(true);
      await expect(calls[name](f.caller(f.authorization))).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
      });
      for (const fn of Object.values(f.activityReports)) {
        expect(fn).not.toHaveBeenCalled();
      }
    }
  );

  it('resolves the window in the user time zone and gives the summary live workspaces', async () => {
    const f = fixture();
    await f.caller(f.authorization).activitySummary(window);
    const [call] = f.activityReports.summary.mock.calls[0] as unknown as [
      { window: { start: number; end: number }; timeZone: string; live: { workspaceId: string }[] },
    ];
    expect(call.timeZone).toBe('America/New_York');
    expect(new Date(call.window.start).toISOString()).toBe('2026-12-01T05:00:00.000Z');
    expect(new Date(call.window.end).toISOString()).toBe('2026-12-08T05:00:00.000Z');
    expect(call.live.map((workspace) => workspace.workspaceId).sort()).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
  });

  it('rejects an inverted or oversized window', async () => {
    const f = fixture();
    const caller = f.caller(f.authorization);
    await expect(
      caller.activitySummary({ since: '2026-12-08', until: '2026-12-01' })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(
      caller.findPatterns({ since: '2026-01-01', until: '2026-12-01' })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('rejects an invalid search window and bounds the page size', async () => {
    const f = fixture();
    const caller = f.caller(f.authorization);
    await expect(
      caller.searchActivity({ query: 'deploy', since: '2026-12-08', until: '2026-12-01' })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(caller.searchActivity({ query: 'deploy', limit: 500 })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    await expect(
      caller.readWorkspaceActivity({ workspaceId: 'w', limit: 500 })
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });

  it('searches only the last 92 days when no start is given, and says so', async () => {
    const f = fixture();
    const result = await f.caller(f.authorization).searchActivity({ query: 'deploy' });
    const [call] = f.activityReports.search.mock.calls[0] as unknown as [
      { window: { start: number; end: number | null } },
    ];
    expect(Date.now() - call.window.start).toBeGreaterThan(91 * DAY);
    expect(Date.now() - call.window.start).toBeLessThan(93 * DAY);
    expect(result.searchedSince).toBe(new Date(call.window.start).toISOString());
    expect(result.note).toMatch(/92 days before now/);

    await f.caller(f.authorization).searchActivity({ query: 'deploy', since: '2026-01-01' });
    const [second] = f.activityReports.search.mock.calls[1] as unknown as [
      { window: { start: number } },
    ];
    expect(second.window.start).toBe(Date.parse('2026-01-01T05:00:00Z'));
  });

  it('leaves the Chief of Staff project out of every ledger read', async () => {
    const f = fixture();
    const caller = f.caller(f.authorization);
    await caller.activitySummary(window);
    await caller.searchActivity({ query: 'deploy' });
    await caller.findPatterns(window);
    await caller.readWorkspaceActivity({ workspaceId: 'w1' });
    for (const fn of [
      f.activityReports.summary,
      f.activityReports.search,
      f.activityReports.patterns,
      f.activityReports.readWorkspace,
    ]) {
      expect(fn).toHaveBeenCalledWith(expect.objectContaining({ exclude: ['cos'] }));
    }
  });

  it('does not offer the Chief of Staff project as work', async () => {
    const f = fixture();
    await f.caller(f.authorization).searchActivity({ query: 'deploy' });
    expect(f.fleetForProject).not.toHaveBeenCalledWith('cos');
  });
});
