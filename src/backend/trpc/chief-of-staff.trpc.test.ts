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

function fixture() {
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
  const workspaces: Record<string, { projectId: string; project: { kind: string } }> = {
    a: { projectId: 'p1', project: { kind: 'CODE' } },
    c: { projectId: 'p2', project: { kind: 'CODE' } },
    'cos-ws': { projectId: 'cos', project: { kind: 'CHIEF_OF_STAFF' } },
    broken: { projectId: 'p1', project: { kind: 'CODE' } },
    leased: { projectId: 'p1', project: { kind: 'CODE' } },
    a2: { projectId: 'p1', project: { kind: 'CODE' } },
  };
  const archiveWorkspace = vi.fn(async (workspace: { id: string }) => {
    if (workspace.id === 'broken') {
      throw new Error('Worktree is busy.');
    }
    return { status: workspace.id === 'leased' ? 'ARCHIVING' : 'ARCHIVED' };
  });
  const appContext = unsafeCoerce<AppContext>({
    services: {
      archiveWorkspace,
      createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
      workspaceDataService: {
        findByIdWithProject: async (id: string) =>
          workspaces[id] ? { id, ...workspaces[id] } : null,
      },
      configService: {
        getCorsConfig: () => ({ allowedOrigins: [], trustedLocalCidrs: [] }),
        getBackendHost: () => 'localhost',
      },
      chiefOfStaffMcpGrants: registry,
      projectManagementService: { list },
      workspaceQueryService: { fleetForProject },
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
    archiveWorkspace,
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

describe('Chief of Staff archive', () => {
  it('archives workspaces in any project and reports each result', async () => {
    const f = fixture();
    const result = await f
      .caller(f.authorization)
      .archiveWorkspaces({ workspaceIds: ['a', 'c', 'a', 'broken', 'missing', 'cos-ws'] });
    expect(Object.fromEntries(result.results.map((r) => [r.workspaceId, r.archived]))).toEqual({
      a: true,
      c: true,
      broken: false,
      missing: false,
      'cos-ws': false,
    });
    expect(result.results.find((r) => r.workspaceId === 'broken')?.error).toBe('Worktree is busy.');
    expect(f.archiveWorkspace.mock.calls.map(([workspace]) => workspace.id).sort()).toEqual([
      'a',
      'broken',
      'c',
    ]);
  });

  it('reports an archive another process still holds as not archived', async () => {
    const f = fixture();
    const result = await f.caller(f.authorization).archiveWorkspaces({ workspaceIds: ['leased'] });
    expect(result.results).toEqual([
      { workspaceId: 'leased', archived: false, error: expect.stringContaining('in progress') },
    ]);
  });

  it('refuses without a grant, with a foreign grant and once revoked', async () => {
    const f = fixture();
    const input = { workspaceIds: ['a'] };
    const foreign = createChiefOfStaffMcpGrants().prepare({
      sessionId: 's2',
      workspaceId: 'cos-ws',
      incarnationId: 'i2',
      isActive: () => true,
    });
    await expect(f.caller(undefined).archiveWorkspaces(input)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    await expect(
      f.caller(`Bearer ${foreign.token}`).archiveWorkspaces(input)
    ).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    f.grant.revoke();
    await expect(f.caller(f.authorization).archiveWorkspaces(input)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    expect(f.archiveWorkspace).not.toHaveBeenCalled();
  });

  it('archives nothing more once the runtime stops mid-call', async () => {
    const f = fixture();
    const releases: (() => void)[] = [];
    const blocked = () =>
      new Promise<{ status: string }>((resolve) => {
        releases.push(() => resolve({ status: 'ARCHIVED' }));
      });
    f.archiveWorkspace.mockImplementationOnce(blocked);
    f.archiveWorkspace.mockImplementationOnce(blocked);
    f.archiveWorkspace.mockImplementationOnce(blocked);
    // Concurrency is 3: the first three start, the rest wait behind them.
    const call = f
      .caller(f.authorization)
      .archiveWorkspaces({ workspaceIds: ['a', 'c', 'a2', 'broken', 'leased'] });
    await vi.waitFor(() => expect(f.archiveWorkspace).toHaveBeenCalledTimes(3));
    f.active.mockReturnValue(false);
    for (const release of releases) {
      release();
    }
    await expect(call).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(f.archiveWorkspace).toHaveBeenCalledTimes(3);
  });
});
