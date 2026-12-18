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
      worktreePath: `/tmp/${id}`,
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
  const getUnsavedWork = vi.fn(async (path: string) => ({
    hasUncommitted: path.includes('dirty'),
    hasUnpushedCommits: false,
  }));
  const mergedPrHeadShas = vi.fn(async (_id: string) => [] as string[]);
  const archiveWorkspace = vi.fn(async () => undefined);
  const fleetForProject = vi.fn(async (projectId: string) =>
    projectId === 'p1'
      ? [row('a', 30), row('b', 1)]
      : projectId === 'p2'
        ? [row('c', 10), { ...row('d', 0), lastActivityAt: null, gitStats: null }]
        : []
  );
  // The database row of whichever project's fleet currently holds the workspace.
  const findByIdWithProject = vi.fn(async (id: string) => {
    for (const projectId of ['p1', 'p2']) {
      if ((await fleetForProject(projectId)).some((entry) => entry.workspace.id === id)) {
        return { id, projectId, project: { id: projectId, kind: 'CODE' } };
      }
    }
    return null;
  });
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
      workspaceQueryService: { fleetForProject, mergedPrHeadShas },
      gitOpsService: { getUnsavedWork },
      workspaceDataService: { findByIdWithProject },
      archiveWorkspace,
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
    caller,
    fleetForProject,
    getUnsavedWork,
    mergedPrHeadShas,
    archiveWorkspace,
    findByIdWithProject,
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

  describe('archive housekeeping', () => {
    it('finds only workspaces that meet the whole rule, least recently active first', async () => {
      const f = fixture();
      const result = await f.caller(f.authorization).findArchiveCandidates({
        idleForDays: 14,
        limit: 50,
      });
      // d (no activity, created 100 days ago) and a (30 days) qualify; c (10) and b (1) are too recent.
      expect(result.items.map((item) => item.workspaceId)).toEqual(['d', 'a']);
      expect(result.items[0]?.checks.every((check) => check.met)).toBe(true);
      expect(result.nextCursor).toBeNull();
    });

    it('gives the git check the merged pull request heads recorded for the workspace', async () => {
      const f = fixture();
      f.mergedPrHeadShas.mockResolvedValue(['d'.repeat(40)]);
      await f.caller(f.authorization).findArchiveCandidates({ idleForDays: 14, limit: 50 });
      expect(f.mergedPrHeadShas).toHaveBeenCalledWith('a');
      expect(f.getUnsavedWork).toHaveBeenCalledWith('/tmp/a', ['d'.repeat(40)]);
    });

    it('pages with a keyset cursor, skipping workspaces with unsaved work', async () => {
      const f = fixture();
      f.fleetForProject.mockImplementation(async (projectId: string) =>
        projectId === 'p1' ? [row('dirty1', 40), row('ok1', 30), row('ok2', 20)] : []
      );
      const caller = f.caller(f.authorization);
      const first = await caller.findArchiveCandidates({ idleForDays: 14, limit: 1 });
      expect(first.items.map((item) => item.workspaceId)).toEqual(['ok1']);
      expect(first.nextCursor).toMatch(/:ok1$/);
      const second = await caller.findArchiveCandidates({
        idleForDays: 14,
        limit: 1,
        cursor: first.nextCursor ?? undefined,
      });
      expect(second.items.map((item) => item.workspaceId)).toEqual(['ok2']);
      expect(second.nextCursor).toBeNull();
    });

    it('does not skip a candidate when a workspace becomes active between pages', async () => {
      const f = fixture();
      let rows = [row('a1', 50), row('a2', 40), row('a3', 30), row('a4', 20)];
      f.fleetForProject.mockImplementation(async (projectId: string) =>
        projectId === 'p1' ? rows : []
      );
      const caller = f.caller(f.authorization);
      const first = await caller.findArchiveCandidates({ idleForDays: 14, limit: 2 });
      expect(first.items.map((item) => item.workspaceId)).toEqual(['a1', 'a2']);
      // a1, already returned, becomes active and leaves the candidates.
      rows = [row('a1', 0), row('a2', 40), row('a3', 30), row('a4', 20)];
      const second = await caller.findArchiveCandidates({
        idleForDays: 14,
        limit: 2,
        cursor: first.nextCursor ?? undefined,
      });
      expect(second.items.map((item) => item.workspaceId)).toEqual(['a3', 'a4']);
    });

    it('rejects an invalid candidates cursor', async () => {
      const f = fixture();
      await expect(
        f.caller(f.authorization).findArchiveCandidates({ idleForDays: 14, limit: 5, cursor: '3' })
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    });

    it('proposes qualifying workspaces, rejects the rest with a reason, and archives nothing', async () => {
      const f = fixture();
      const proposal = await f
        .caller(f.authorization)
        .proposeArchive({ workspaceIds: ['a', 'b', 'missing'], idleForDays: 14 });
      expect(proposal.type).toBe('archive_proposal');
      expect(proposal.items.map((item) => item.workspaceId)).toEqual(['a']);
      expect(proposal.rejected.map((item) => item.workspaceId).sort()).toEqual(['b', 'missing']);
      expect(f.archiveWorkspace).not.toHaveBeenCalled();
    });

    it('rejects a missing, foreign or revoked grant on the model-facing procedures', async () => {
      const f = fixture();
      const prOnly = createWorkspacePrMcpGrants().prepare({
        sessionId: 'x',
        workspaceId: 'y',
        incarnationId: 'z',
        isActive: () => true,
      });
      const calls = (auth?: string) => [
        () => f.caller(auth).findArchiveCandidates({ idleForDays: 14, limit: 50 }),
        () => f.caller(auth).proposeArchive({ workspaceIds: ['a'], idleForDays: 14 }),
      ];
      for (const auth of [undefined, `Bearer ${prOnly.token}`]) {
        for (const call of calls(auth)) {
          await expect(call()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
        }
      }
      f.grant.revoke();
      for (const call of calls(f.authorization)) {
        await expect(call()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
      }
      expect(f.fleetForProject).not.toHaveBeenCalled();
      expect(f.archiveWorkspace).not.toHaveBeenCalled();
    });

    it('re-checks each workspace at click time and archives only those that still qualify', async () => {
      const f = fixture();
      f.fleetForProject.mockImplementation(async (projectId: string) =>
        projectId === 'p1'
          ? [
              row('a', 30),
              row('dirty2', 30),
              // Working now, though it was idle when proposed.
              {
                ...row('busy', 30),
                derivedState: { kanbanColumn: 'WORKING', isWorking: true },
              },
            ]
          : projectId === 'p2'
            ? [row('c', 30)]
            : []
      );
      const result = await f.caller().confirmArchive({
        workspaceIds: ['a', 'dirty2', 'busy', 'c', 'gone'],
        idleForDays: 14,
      });
      const outcomes = Object.fromEntries(result.results.map((r) => [r.workspaceId, r.outcome]));
      expect(outcomes).toEqual({
        a: 'archived',
        c: 'archived',
        dirty2: 'skipped',
        busy: 'skipped',
        gone: 'skipped',
      });
      expect(result.results.find((r) => r.workspaceId === 'dirty2')).toMatchObject({
        reason: expect.stringContaining('uncommitted'),
      });
      expect(f.archiveWorkspace).toHaveBeenCalledTimes(2);
    });

    it('skips a workspace that qualifies but no longer exists when archiving starts', async () => {
      const f = fixture();
      f.fleetForProject.mockImplementation(async (projectId: string) =>
        projectId === 'p1' ? [row('a', 30)] : []
      );
      f.findByIdWithProject.mockResolvedValueOnce(null as never);
      const result = await f.caller().confirmArchive({ workspaceIds: ['a'], idleForDays: 14 });
      expect(result.results).toEqual([
        { workspaceId: 'a', outcome: 'skipped', reason: 'Workspace not found.' },
      ]);
      expect(f.archiveWorkspace).not.toHaveBeenCalled();
    });

    it('reports a failed archive per ID without stopping the others', async () => {
      const f = fixture();
      f.fleetForProject.mockImplementation(async (projectId: string) =>
        projectId === 'p1' ? [row('a', 30), row('b', 30)] : []
      );
      f.archiveWorkspace.mockImplementationOnce(async () => {
        throw new Error('worktree locked');
      });
      const result = await f.caller().confirmArchive({ workspaceIds: ['a', 'b'], idleForDays: 14 });
      expect(result.results.map((r) => r.outcome).sort()).toEqual(['archived', 'failed']);
      expect(result.results.find((r) => r.outcome === 'failed')).toMatchObject({
        error: 'worktree locked',
      });
    });

    it('checks each workspace in its own slot, just before archiving it', async () => {
      const f = fixture();
      const busy = new Set<string>();
      f.fleetForProject.mockImplementation(async (projectId: string) =>
        projectId === 'p1'
          ? ['w1', 'w2', 'w3', 'w4'].map((id) =>
              busy.has(id)
                ? { ...row(id, 30), derivedState: { kanbanColumn: 'WORKING', isWorking: true } }
                : row(id, 30)
            )
          : []
      );
      // Three archives run at once, so w4 is checked only after one finishes.
      // It becomes busy after the first archive, which a single up-front check
      // of all four IDs would not see.
      f.archiveWorkspace.mockImplementation(async () => {
        busy.add('w4');
      });
      const result = await f.caller().confirmArchive({
        workspaceIds: ['w1', 'w2', 'w3', 'w4'],
        idleForDays: 14,
      });
      expect(result.results.find((r) => r.workspaceId === 'w4')).toMatchObject({
        outcome: 'skipped',
        reason: 'An agent session is running.',
      });
      expect(f.archiveWorkspace).toHaveBeenCalledTimes(3);
    });

    it('refuses an idle threshold below one day and caps the IDs per click', async () => {
      const f = fixture();
      const ids = Array.from({ length: 101 }, (_, i) => `w${i}`);
      await expect(
        f.caller().confirmArchive({ workspaceIds: ids, idleForDays: 14 })
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(
        f.caller().confirmArchive({ workspaceIds: ['a'], idleForDays: 0 })
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(
        f.caller(f.authorization).proposeArchive({ workspaceIds: ['a'], idleForDays: 0 })
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    });

    it('describes the IDs a card names from the server, not from tool text', async () => {
      const f = fixture();
      const described = await f.caller().describeArchive({
        workspaceIds: ['a', 'b', 'unknown'],
        idleForDays: 14,
      });
      expect(described.items).toMatchObject([
        { workspaceId: 'a', name: 'Workspace a', projectName: 'One' },
      ]);
      expect(described.rejected.map((item) => item.workspaceId).sort()).toEqual(['b', 'unknown']);
      expect(f.archiveWorkspace).not.toHaveBeenCalled();
    });

    it('never archives a Chief of Staff workspace named by ID', async () => {
      const f = fixture();
      f.findByIdWithProject.mockResolvedValueOnce({
        id: 'a',
        projectId: 'cos',
        project: { id: 'cos', kind: 'CHIEF_OF_STAFF' },
      } as never);
      const result = await f.caller().confirmArchive({ workspaceIds: ['a'], idleForDays: 14 });
      expect(result.results[0]).toMatchObject({ outcome: 'skipped' });
      expect(f.archiveWorkspace).not.toHaveBeenCalled();
    });

    it('never loads the Chief of Staff project', async () => {
      const f = fixture();
      await f.caller().confirmArchive({ workspaceIds: ['a'], idleForDays: 14 });
      expect(f.fleetForProject).not.toHaveBeenCalledWith('cos');
    });
  });
});
