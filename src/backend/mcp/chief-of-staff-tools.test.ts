import { beforeEach, describe, expect, it, vi } from 'vitest';

const { query, mutate } = vi.hoisted(() => ({ query: vi.fn(), mutate: vi.fn() }));
vi.mock('./trpc-transport', () => ({ callTrpcQuery: query, callTrpcMutation: mutate }));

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
  mutate.mockReset();
});

describe('Chief of Staff MCP tools', () => {
  it('are listed only with a grant', () => {
    expect(listChiefOfStaffTools(undefined)).toEqual([]);
    expect(listChiefOfStaffTools(token).map((tool) => tool.name)).toEqual([
      'cos_list_workspaces',
      'cos_archive_workspaces',
    ]);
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
});

describe('cos_archive_workspaces', () => {
  it('forwards the IDs with the grant and refuses without one', async () => {
    mutate.mockResolvedValue({ result: { results: [{ workspaceId: 'a', archived: true }] } });
    const result = await callChiefOfStaffTool(
      'cos_archive_workspaces',
      { workspaceIds: ['a'] },
      'http://x',
      token
    );
    expect(mutate).toHaveBeenCalledWith(
      'http://x',
      'chiefOfStaff.archiveWorkspaces',
      { workspaceIds: ['a'] },
      { bearerToken: token }
    );
    expect(result).toMatchObject({
      structuredContent: { results: [{ workspaceId: 'a', archived: true }] },
    });
    mutate.mockClear();
    await expect(
      callChiefOfStaffTool('cos_archive_workspaces', { workspaceIds: ['a'] }, 'http://x', undefined)
    ).resolves.toMatchObject({ isError: true });
    await expect(
      callChiefOfStaffTool('cos_archive_workspaces', { workspaceIds: [] }, 'http://x', token)
    ).resolves.toMatchObject({ isError: true });
    expect(mutate).not.toHaveBeenCalled();
  });
});
