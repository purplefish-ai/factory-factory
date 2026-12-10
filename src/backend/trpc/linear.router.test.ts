import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toPublicProject } from '@/backend/orchestration/project-query-projection';

const mockFindProjectById = vi.hoisted(() => vi.fn());
const mockFindWorkspacesByProjectId = vi.hoisted(() => vi.fn());
const mockFindLinkedLinearIssueContext = vi.hoisted(() => vi.fn());
const mockValidateKeyAndListTeams = vi.hoisted(() => vi.fn());
const mockListMyIssues = vi.hoisted(() => vi.fn());
const mockGetIssue = vi.hoisted(() => vi.fn());
const mockDecrypt = vi.hoisted(() => vi.fn());

import { linearRouter } from './linear.trpc';

function createCaller() {
  return linearRouter.createCaller({
    appContext: {
      services: {
        cryptoService: { decrypt: (...args: unknown[]) => mockDecrypt(...args) },
        linearClientService: {
          validateKeyAndListTeams: (...args: unknown[]) => mockValidateKeyAndListTeams(...args),
          listMyIssues: (...args: unknown[]) => mockListMyIssues(...args),
          getIssue: (...args: unknown[]) => mockGetIssue(...args),
        },
        projectManagementService: {
          findById: (...args: unknown[]) => mockFindProjectById(...args),
        },
        workspaceDataService: {
          findIssueLinksByProjectId: (...args: unknown[]) => mockFindWorkspacesByProjectId(...args),
          findLinkedLinearIssueContext: (...args: unknown[]) =>
            mockFindLinkedLinearIssueContext(...args),
        },
      },
    },
  } as never);
}

describe('linearRouter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindWorkspacesByProjectId.mockResolvedValue([]);
  });

  it('validates API key and lists teams', async () => {
    mockValidateKeyAndListTeams.mockResolvedValue([{ id: 'team-1', name: 'Core' }]);
    const caller = createCaller();

    await expect(caller.validateKeyAndListTeams({ apiKey: 'lin_api' })).resolves.toEqual([
      { id: 'team-1', name: 'Core' },
    ]);
  });

  it('returns project/config errors for listIssuesForProject', async () => {
    const caller = createCaller();

    mockFindProjectById.mockResolvedValueOnce(null);
    await expect(caller.listIssuesForProject({ projectId: 'p1' })).resolves.toEqual({
      issues: [],
      error: 'Project not found',
    });

    mockFindProjectById.mockResolvedValueOnce({ issueTrackerConfig: {} });
    await expect(caller.listIssuesForProject({ projectId: 'p1' })).resolves.toEqual({
      issues: [],
      error: 'Linear not configured for this project',
    });
  });

  it('lists issues and handles fetch errors', async () => {
    mockFindProjectById.mockResolvedValue({
      issueTrackerConfig: {
        linear: {
          apiKey: 'encrypted-key',
          teamId: 'team-1',
          teamName: 'Core',
          viewerName: 'Alice',
        },
      },
    });
    mockDecrypt.mockReturnValue('lin_api_decrypted');

    mockListMyIssues.mockResolvedValueOnce([{ id: 'FF-1' }]);

    const caller = createCaller();
    await expect(caller.listIssuesForProject({ projectId: 'p1' })).resolves.toEqual({
      issues: [{ id: 'FF-1' }],
      error: null,
    });

    mockListMyIssues.mockRejectedValueOnce(new Error('linear down'));
    await expect(caller.listIssuesForProject({ projectId: 'p1' })).resolves.toEqual({
      issues: [],
      error: 'linear down',
    });
  });

  it('decrypts raw service credentials after public projection of the same project', async () => {
    const raw = {
      issueTrackerConfig: {
        linear: {
          apiKey: 'encrypted-key',
          teamId: 'team-1',
          teamName: 'Core',
          viewerName: 'Alice',
        },
      },
    };
    const publicProject = toPublicProject(raw);
    expect(publicProject.issueTrackerConfig?.linear).not.toHaveProperty('apiKey');
    mockFindProjectById.mockResolvedValue(raw);
    mockDecrypt.mockReturnValue('decrypted-key');
    mockListMyIssues.mockResolvedValue([]);
    mockGetIssue.mockResolvedValue({ id: 'issue-1' });
    const caller = createCaller();
    await expect(caller.listIssuesForProject({ projectId: 'p1' })).resolves.toEqual({
      issues: [],
      error: null,
    });
    await expect(caller.getIssue({ projectId: 'p1', issueId: 'issue-1' })).resolves.toEqual({
      issue: { id: 'issue-1' },
      error: null,
    });
    expect(mockDecrypt).toHaveBeenNthCalledWith(1, 'encrypted-key');
    expect(mockDecrypt).toHaveBeenNthCalledWith(2, 'encrypted-key');
    expect(mockListMyIssues).toHaveBeenCalledWith('decrypted-key', 'team-1');
    expect(mockGetIssue).toHaveBeenCalledWith('decrypted-key', 'issue-1');
  });

  it('filters issues that already have active workspaces', async () => {
    mockFindProjectById.mockResolvedValue({
      issueTrackerConfig: {
        linear: {
          apiKey: 'encrypted-key',
          teamId: 'team-1',
          teamName: 'Core',
          viewerName: 'Alice',
        },
      },
    });
    mockDecrypt.mockReturnValue('lin_api_decrypted');
    mockListMyIssues.mockResolvedValueOnce([
      { id: 'issue-1', identifier: 'FF-1' },
      { id: 'issue-2', identifier: 'FF-2' },
      { id: 'issue-3', identifier: 'FF-3' },
      { id: 'issue-4', identifier: 'FF-4' },
    ]);
    mockFindWorkspacesByProjectId.mockResolvedValue([
      { linearIssueId: 'issue-1', status: 'READY' },
      { linearIssueId: 'issue-3', status: 'ARCHIVED' },
      { linearIssueId: 'issue-4', status: 'ARCHIVING' },
    ]);

    const caller = createCaller();
    await expect(caller.listIssuesForProject({ projectId: 'p1' })).resolves.toEqual({
      issues: [
        { id: 'issue-2', identifier: 'FF-2' },
        { id: 'issue-3', identifier: 'FF-3' },
        { id: 'issue-4', identifier: 'FF-4' },
      ],
      error: null,
    });
  });

  it('gets issue details and handles errors', async () => {
    mockFindProjectById.mockResolvedValue({
      issueTrackerConfig: {
        linear: {
          apiKey: 'encrypted-key',
          teamId: 'team-1',
          teamName: 'Core',
          viewerName: 'Alice',
        },
      },
    });
    mockDecrypt.mockReturnValue('lin_api_decrypted');

    const caller = createCaller();

    mockGetIssue.mockResolvedValueOnce({ id: 'FF-1', title: 'Fix tests' });
    await expect(caller.getIssue({ projectId: 'p1', issueId: 'FF-1' })).resolves.toEqual({
      issue: { id: 'FF-1', title: 'Fix tests' },
      error: null,
    });

    mockGetIssue.mockRejectedValueOnce(new Error('not reachable'));
    await expect(caller.getIssue({ projectId: 'p1', issueId: 'FF-2' })).resolves.toEqual({
      issue: null,
      error: 'not reachable',
    });
  });

  describe('getLinkedIssue', () => {
    const issue = {
      id: 'issue-1',
      identifier: 'FF-1',
      title: 'Fix tests',
      description: 'Issue details',
      url: 'https://linear.app/acme/issue/FF-1',
      state: 'Todo',
    };
    const project = {
      issueTrackerConfig: {
        linear: {
          apiKey: 'encrypted-key',
          teamId: 'team-1',
          teamName: 'Core',
          viewerName: 'Alice',
        },
      },
    };
    const input = { workspaceId: 'workspace-1' };

    beforeEach(() => {
      mockFindLinkedLinearIssueContext.mockResolvedValue({ linearIssueId: 'issue-1', project });
      mockDecrypt.mockReturnValue('decrypted-key');
    });

    it('returns only the issue fields the agent needs using the owning project’s key', async () => {
      mockGetIssue.mockResolvedValueOnce({
        ...issue,
        createdAt: '2026-12-10',
        creatorName: 'Alice',
      });

      await expect(createCaller().getLinkedIssue(input)).resolves.toEqual({
        status: 'found',
        issue,
      });
      expect(mockFindLinkedLinearIssueContext).toHaveBeenCalledExactlyOnceWith('workspace-1');
      expect(mockFindProjectById).not.toHaveBeenCalled();
      expect(mockDecrypt).toHaveBeenCalledExactlyOnceWith('encrypted-key');
      expect(mockGetIssue).toHaveBeenCalledExactlyOnceWith('decrypted-key', 'issue-1');
    });

    it('rejects issue and project overrides', async () => {
      const overriddenInput = { ...input, projectId: 'other-project', issueId: 'other-issue' };
      await expect(createCaller().getLinkedIssue(overriddenInput)).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
      expect(mockFindLinkedLinearIssueContext).not.toHaveBeenCalled();
    });

    it.each([
      [null, 'workspace_not_found'],
      [{ linearIssueId: null, project }, 'not_linked'],
      [{ linearIssueId: 'issue-1', project: { issueTrackerConfig: {} } }, 'integration_error'],
    ])('reports %s without calling Linear', async (context, status) => {
      mockFindLinkedLinearIssueContext.mockResolvedValueOnce(context);

      await expect(createCaller().getLinkedIssue(input)).resolves.toEqual({ status });
      expect(mockGetIssue).not.toHaveBeenCalled();
    });

    it('reports that the integration could not read the linked issue', async () => {
      mockGetIssue.mockResolvedValueOnce(null);
      await expect(createCaller().getLinkedIssue(input)).resolves.toEqual({
        status: 'integration_error',
      });
    });

    it('reports credential failures without returning secrets', async () => {
      mockDecrypt.mockImplementationOnce(() => {
        throw new Error('credential details');
      });
      await expect(createCaller().getLinkedIssue(input)).resolves.toEqual({
        status: 'issue_unavailable',
      });
      expect(mockGetIssue).not.toHaveBeenCalled();
    });

    it('refuses a Linear issue with a different id', async () => {
      mockGetIssue.mockResolvedValueOnce({ ...issue, id: 'issue-2' });
      await expect(createCaller().getLinkedIssue(input)).resolves.toEqual({
        status: 'issue_mismatch',
      });
    });
  });
});
