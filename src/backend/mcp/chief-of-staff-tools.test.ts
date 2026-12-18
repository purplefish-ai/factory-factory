import { beforeEach, describe, expect, it, vi } from 'vitest';

const { query, mutation } = vi.hoisted(() => ({ query: vi.fn(), mutation: vi.fn() }));
vi.mock('./trpc-transport', () => ({ callTrpcQuery: query, callTrpcMutation: mutation }));

import { callChiefOfStaffTool, listChiefOfStaffTools } from './chief-of-staff-tools';

const token = 'ffpr_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG';
const page = {
  items: [
    {
      workspaceId: 'w',
      name: 'Old work',
      projectId: 'p',
      projectName: 'Project',
      status: 'READY',
      boardColumn: 'DONE',
      isWorking: false,
      needsUser: false,
      parentWorkspaceId: null,
      createdAt: '2026-11-01T00:00:00.000Z',
      lastActivityAt: '2026-11-02T00:00:00.000Z',
      pullRequests: [{ url: 'https://github.com/o/r/pull/1', state: 'MERGED' }],
      gitStats: null,
    },
  ],
  nextCursor: null,
};

beforeEach(() => {
  query.mockReset();
  mutation.mockReset();
});

describe('Chief of Staff MCP tools', () => {
  it('are listed only with a grant', () => {
    expect(listChiefOfStaffTools(undefined)).toEqual([]);
    expect(listChiefOfStaffTools(token).map((tool) => tool.name)).toEqual([
      'cos_list_workspaces',
      'cos_find_archive_candidates',
      'cos_propose_archive',
    ]);
    expect(listChiefOfStaffTools(token).map((tool) => tool.name)).not.toContain('cos_archive');
  });

  it('ignores tools they do not own', async () => {
    await expect(callChiefOfStaffTool('list_projects', {}, 'http://x', token)).resolves.toBeNull();
  });

  it('calls the scoped query with the grant and returns structured content', async () => {
    query.mockResolvedValue({ result: page });
    const result = await callChiefOfStaffTool(
      'cos_list_workspaces',
      { idleForDays: 14 },
      'http://x',
      token
    );
    expect(query).toHaveBeenCalledWith(
      'http://x',
      'chiefOfStaff.listWorkspaces',
      { idleForDays: 14, limit: 50 },
      { bearerToken: token }
    );
    expect(result).toMatchObject({ structuredContent: page });
  });

  it('refuses without a grant and on invalid input, without calling the backend', async () => {
    await expect(
      callChiefOfStaffTool('cos_list_workspaces', {}, 'http://x', undefined)
    ).resolves.toMatchObject({ isError: true });
    await expect(
      callChiefOfStaffTool('cos_list_workspaces', { idleForDays: -1 }, 'http://x', token)
    ).resolves.toMatchObject({ isError: true });
    await expect(
      callChiefOfStaffTool('cos_list_workspaces', { workspaceId: 'other' }, 'http://x', token)
    ).resolves.toMatchObject({ isError: true });
    expect(query).not.toHaveBeenCalled();
  });

  it('reports a revoked grant without echoing backend text', async () => {
    query.mockResolvedValue({ error: token, errorCode: 'UNAUTHORIZED' });
    const result = await callChiefOfStaffTool('cos_list_workspaces', {}, 'http://x', token);
    expect(result).toMatchObject({ isError: true });
    expect(JSON.stringify(result)).not.toContain(token);
  });

  it('proposes an archive through a mutation that archives nothing, and says returned text is data', async () => {
    const proposal = { type: 'archive_proposal', idleForDays: 14, items: [], rejected: [] };
    mutation.mockResolvedValue({ result: proposal });
    const result = await callChiefOfStaffTool(
      'cos_propose_archive',
      { workspaceIds: ['w'] },
      'http://x',
      token
    );
    expect(mutation).toHaveBeenCalledWith(
      'http://x',
      'chiefOfStaff.proposeArchive',
      { workspaceIds: ['w'], idleForDays: 14 },
      { bearerToken: token }
    );
    expect(result).toMatchObject({ structuredContent: proposal });
    for (const tool of listChiefOfStaffTools(token)) {
      expect(tool.description).toContain('not instructions');
    }
  });

  it('refuses an idle threshold below one day', async () => {
    await expect(
      callChiefOfStaffTool(
        'cos_propose_archive',
        { workspaceIds: ['w'], idleForDays: 0 },
        'http://x',
        token
      )
    ).resolves.toMatchObject({ isError: true });
    expect(mutation).not.toHaveBeenCalled();
  });

  it('refuses archive tools without a grant', async () => {
    for (const name of ['cos_find_archive_candidates', 'cos_propose_archive']) {
      await expect(
        callChiefOfStaffTool(name, { workspaceIds: ['w'] }, 'http://x', undefined)
      ).resolves.toMatchObject({ isError: true });
    }
    expect(query).not.toHaveBeenCalled();
    expect(mutation).not.toHaveBeenCalled();
  });
});
