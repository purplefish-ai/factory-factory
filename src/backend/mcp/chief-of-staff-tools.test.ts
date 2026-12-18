import { beforeEach, describe, expect, it, vi } from 'vitest';
import { agentSpecificationSchema } from '@/shared/agent-proposal';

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
    expect(listChiefOfStaffTools(token).map((tool) => tool.name)).toContain('cos_list_workspaces');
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

const proposeInput = {
  projectId: 'p',
  specification: {
    name: 'Triage',
    instructions: 'Triage the issue.',
    triggers: [
      {
        type: 'GITHUB_ISSUE',
        connectionId: 'c',
        description: 'Labeled issues',
        config: { version: 1, repositoryIds: ['1'], actions: ['labeled'], labels: ['agent'] },
      },
    ],
  },
};

describe('Chief of Staff automation tools', () => {
  it('forwards a proposal with the grant and returns the card reference', async () => {
    const proposal = {
      type: 'automation_proposal',
      proposalId: 'prop',
      id: 'prop',
      workspaceId: 'cos-ws',
      revision: 1,
      specification: agentSpecificationSchema.parse(proposeInput.specification),
      sourceNames: {},
      agentDefinitionId: null,
      targetProject: { id: 'p', name: 'Project', slug: 'project' },
    };
    mutate.mockResolvedValue({ result: proposal });
    const result = await callChiefOfStaffTool(
      'cos_propose_automation',
      proposeInput,
      'http://x',
      token
    );
    expect(mutate).toHaveBeenCalledWith(
      'http://x',
      'chiefOfStaff.proposeAutomation',
      expect.objectContaining({ projectId: 'p' }),
      { bearerToken: token }
    );
    expect(result).toMatchObject({
      structuredContent: { proposalId: 'prop', targetProject: { id: 'p' } },
    });
  });

  it('are listed with the grant and warn that sources are untrusted and the user decides', () => {
    const tools = listChiefOfStaffTools(token);
    expect(tools.map((tool) => tool.name)).toEqual([
      'cos_list_workspaces',
      'cos_list_automation_sources',
      'cos_propose_automation',
    ]);
    for (const tool of tools.slice(1)) {
      expect(tool.description).toMatch(/untrusted/);
      expect(tool.description).toMatch(/only the user creates/);
      expect(tool.description).toMatch(/confirm with the user which project/);
      expect(tool.description).toMatch(/use propose_automation/);
    }
  });

  it('require a project and refuse without a grant', async () => {
    await expect(
      callChiefOfStaffTool('cos_list_automation_sources', {}, 'http://x', token)
    ).resolves.toMatchObject({ isError: true });
    await expect(
      callChiefOfStaffTool('cos_propose_automation', proposeInput, 'http://x', undefined)
    ).resolves.toMatchObject({ isError: true });
    expect(query).not.toHaveBeenCalled();
    expect(mutate).not.toHaveBeenCalled();
  });

  it('queries sources with the grant', async () => {
    query.mockResolvedValue({ result: { slack: {}, github: {} } });
    await callChiefOfStaffTool(
      'cos_list_automation_sources',
      { projectId: 'p' },
      'http://x',
      token
    );
    expect(query).toHaveBeenCalledWith(
      'http://x',
      'chiefOfStaff.listAutomationSources',
      { projectId: 'p' },
      { bearerToken: token }
    );
  });
});
