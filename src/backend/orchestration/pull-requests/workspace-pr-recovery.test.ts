import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyWorkspacePRRecovery, previewWorkspacePRRecovery } from './workspace-pr-recovery';

const scope = {
  workspaceIds: ['workspace-1'],
  from: '2026-12-10T00:00:00Z',
  to: '2026-12-10T02:00:00Z',
  candidateLimit: 20,
};
const native = 'agent-recovery';
const cwd = '/repo/project/.claude/worktrees/agent-recovery';
const repo = { owner: 'Acme', repo: 'Project' };
const url = 'https://github.com/Acme/Project/pull/42';
const otherUrl = 'https://github.com/Acme/Project/pull/43';
const olderUrl = 'https://github.com/Acme/Project/pull/40';
const createCommand = 'gh pr create --base main --head feat/recovery --title "Fix retry"';
const createNotice = 'See `gh event listen --help` for other event types.';
const startedAt = new Date('2026-12-10T01:10:38.409Z');
const completedAt = new Date('2026-12-10T01:10:41.787Z');

function createTool(content: string, command = createCommand) {
  return {
    id: 'create',
    name: 'Bash',
    input: { command },
    workingDir: cwd,
    startedAt,
    completedAt,
    sequence: 1,
    content,
    isError: false,
  };
}

function lookupTool(content: string, branch = 'feat/recovery') {
  return {
    id: 'lookup',
    name: 'Bash',
    input: { command: `gh pr view ${branch} --json number,url,isDraft,state` },
    workingDir: cwd,
    startedAt: new Date('2026-12-10T01:10:43.332Z'),
    completedAt: new Date('2026-12-10T01:10:44.258Z'),
    sequence: 2,
    content,
    isError: false,
  };
}

const workspace = {
  worktreePath: '/workspaces/workspace-1',
  status: 'READY',
  project: { repoPath: '/repo/project', githubOwner: 'Acme', githubRepo: 'Project' },
};
const services = {
  sessionDataService: {
    findAgentSessionsByWorkspaceId: vi.fn(),
    findClosedSessionsByWorkspaceId: vi.fn(),
    readClosedSessionProviderIdentity: vi.fn(),
    readClaudeToolHistory: vi.fn(),
  },
  workspaceDataService: { findPRRecoveryContext: vi.fn() },
  workspacePrSnapshotService: { findPRAssociationsByUrl: vi.fn() },
  githubCLIService: { getPRCreationDetails: vi.fn(), findRecentlyCreatedPR: vi.fn() },
  prSnapshotService: { attachToolDiscoveredPRAndRefresh: vi.fn() },
};

function history(
  tools: ReturnType<typeof createTool>[],
  references = [{ url: olderUrl, at: completedAt }]
) {
  services.sessionDataService.readClaudeToolHistory.mockResolvedValue({
    complete: true,
    transcripts: [{ subagentId: native, tools, references }],
  });
}

function selection(preview: Awaited<ReturnType<typeof previewWorkspacePRRecovery>>) {
  const candidate = preview.candidates.find(({ status }) => status === 'eligible');
  if (!candidate) {
    throw new Error('Expected an eligible PR');
  }
  return {
    evidenceId: candidate.evidenceId,
    workspaceId: candidate.workspaceId,
    repo: candidate.repo,
    number: candidate.number,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  services.workspaceDataService.findPRRecoveryContext.mockResolvedValue(workspace);
  services.workspacePrSnapshotService.findPRAssociationsByUrl.mockResolvedValue(new Map());
  services.sessionDataService.findAgentSessionsByWorkspaceId.mockResolvedValue([
    {
      id: 'session-1',
      provider: 'CLAUDE',
      providerSessionId: 'provider-1',
      providerProjectPath: workspace.worktreePath,
      createdAt: startedAt,
    },
  ]);
  services.sessionDataService.findClosedSessionsByWorkspaceId.mockResolvedValue([]);
  services.githubCLIService.getPRCreationDetails.mockResolvedValue({
    url,
    createdAt: '2026-12-10T01:10:40Z',
    headRefName: 'feat/recovery',
    baseRefName: 'main',
  });
  services.githubCLIService.findRecentlyCreatedPR.mockResolvedValue(url);
  services.prSnapshotService.attachToolDiscoveredPRAndRefresh.mockResolvedValue({
    outcome: 'attached',
    prId: 'pr-42',
    syncStatus: 'pending',
  });
});

describe('workspace PR recovery preview', () => {
  it.each([
    url,
    `hint: use the following command:\n    gh event listen --resource ${url} --event com.github.pull_request.closed`,
  ])('validates paired creation output without writing associations', async (result) => {
    history([createTool(result)]);
    const preview = await previewWorkspacePRRecovery(services, scope);
    expect(preview).toMatchObject({
      truncated: false,
      candidates: [
        {
          workspaceId: 'workspace-1',
          source: 'native_claude_subagent',
          evidence: 'paired_creation',
          url,
          status: 'eligible',
        },
        { evidence: 'provider_reference', url: olderUrl, status: 'ambiguous' },
      ],
    });
    expect(services.githubCLIService.getPRCreationDetails).toHaveBeenCalledExactlyOnceWith(
      'Acme/Project',
      42,
      expect.any(AbortSignal)
    );
    expect(services.prSnapshotService.attachToolDiscoveredPRAndRefresh).not.toHaveBeenCalled();
  });

  it('matches the configured GitHub repository regardless of owner and repository casing', async () => {
    const caseVariant = 'https://github.com/aCmE/pRoJeCt/pull/42';
    history([createTool(caseVariant)], []);
    await expect(previewWorkspacePRRecovery(services, scope)).resolves.toMatchObject({
      candidates: [{ url: caseVariant, status: 'eligible', evidence: 'paired_creation' }],
    });
  });

  it.each([
    {
      source: 'a shell create with an explicit repository',
      makeTool: (target: string) =>
        createTool(target, `${createCommand} --repo github.com/Acme/Foreign`),
    },
    {
      source: 'a shell create with an implicit repository',
      makeTool: (target: string) => createTool(target),
    },
    {
      source: 'an MCP create',
      makeTool: (target: string) => ({
        ...createTool(JSON.stringify({ html_url: target })),
        name: 'mcp__github__create_pull_request',
      }),
    },
  ])('keeps a foreign PR from $source review-only', async ({ makeTool }) => {
    const foreign = 'https://github.com/Acme/Foreign/pull/77';
    services.githubCLIService.getPRCreationDetails.mockResolvedValue({
      url: foreign,
      createdAt: '2026-12-10T01:10:40Z',
      headRefName: 'feat/recovery',
      baseRefName: 'main',
    });
    history([makeTool(foreign)], []);
    const preview = await previewWorkspacePRRecovery(services, scope);
    expect(preview.candidates).toMatchObject([
      { url: foreign, status: 'ambiguous', evidence: 'provider_reference' },
    ]);
    const [candidate] = preview.candidates;
    expect(candidate).toBeDefined();
    const selected = {
      evidenceId: candidate!.evidenceId,
      workspaceId: 'workspace-1',
      repo: 'Acme/Foreign',
      number: 77,
    };
    await expect(
      applyWorkspacePRRecovery(services, { ...scope, selected: [selected] })
    ).resolves.toEqual([{ ...selected, outcome: 'evidence_unavailable' }]);
    expect(services.githubCLIService.getPRCreationDetails).not.toHaveBeenCalled();
    expect(services.prSnapshotService.attachToolDiscoveredPRAndRefresh).not.toHaveBeenCalled();
  });

  it('corroborates a URL-less create with the next exact-head lookup and narrow GitHub interval', async () => {
    history([
      createTool(createNotice, `${createCommand} 2>&1 | tail -2`),
      lookupTool(
        `hint: use GitHub CLI to watch\n{"number":42,"url":"${url}","isDraft":false,"state":"OPEN"}`
      ),
    ]);
    const preview = await previewWorkspacePRRecovery(services, scope);
    expect(preview.candidates).toMatchObject([
      { evidence: 'exact_head_lookup', url, status: 'eligible' },
      { evidence: 'provider_reference', url: olderUrl, status: 'ambiguous' },
    ]);
    expect(services.githubCLIService.findRecentlyCreatedPR).toHaveBeenCalledExactlyOnceWith({
      repository: repo,
      headBranch: 'feat/recovery',
      baseBranch: 'main',
      startedAt,
      completedAt,
      signal: expect.any(AbortSignal),
    });
    expect(services.githubCLIService.getPRCreationDetails).not.toHaveBeenCalled();
  });

  it('keeps an unrelated head and an older referenced PR review-only', async () => {
    services.githubCLIService.getPRCreationDetails.mockResolvedValue({
      url,
      createdAt: '2026-12-10T00:04:25Z',
      headRefName: 'feat/recovery',
      baseRefName: 'main',
    });
    history([createTool(url), lookupTool(`{"number":43,"url":"${otherUrl}"}`, 'different-head')]);
    const preview = await previewWorkspacePRRecovery(services, scope);
    expect(preview.candidates).toMatchObject([
      { url, status: 'ambiguous' },
      { url: olderUrl, status: 'ambiguous' },
    ]);
    expect(services.githubCLIService.findRecentlyCreatedPR).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'a hidden creation failure',
      content: `GraphQL: No commits between main and feat/recovery (createPullRequest)\n${createNotice}`,
      time: startedAt,
    },
    { name: 'missing creation notice', content: 'No URL', time: startedAt },
    {
      name: 'a long-running creation attempt',
      content: createNotice,
      time: new Date('2026-12-10T01:09:00Z'),
    },
  ])('does not corroborate $name', async ({ content, time }) => {
    history([
      {
        ...createTool(content, `${createCommand} 2>&1 | tail -2`),
        startedAt: time,
      },
      lookupTool(`{"number":42,"url":"${url}"}`),
    ]);
    await expect(previewWorkspacePRRecovery(services, scope)).resolves.toMatchObject({
      candidates: [{ url: olderUrl, status: 'ambiguous' }],
    });
    expect(services.githubCLIService.findRecentlyCreatedPR).not.toHaveBeenCalled();
  });

  it('does not corroborate a cross-repository or ambiguous lookup', async () => {
    history([
      createTool(createNotice),
      lookupTool('{"number":43,"url":"https://github.com/Acme/Other/pull/43"}'),
    ]);
    const preview = await previewWorkspacePRRecovery(services, scope);
    expect(preview.candidates).toMatchObject([{ url: olderUrl, status: 'ambiguous' }]);
    expect(services.githubCLIService.findRecentlyCreatedPR).not.toHaveBeenCalled();

    history([createTool(createNotice), lookupTool(`{"number":42,"url":"${url}"}`)]);
    services.githubCLIService.findRecentlyCreatedPR.mockResolvedValue(null);
    await expect(previewWorkspacePRRecovery(services, scope)).resolves.toMatchObject({
      candidates: [
        { url, status: 'ambiguous' },
        { url: olderUrl, status: 'ambiguous' },
      ],
    });
  });

  it('shows local detach status even if GitHub is unavailable', async () => {
    history([createTool(url)]);
    services.workspacePrSnapshotService.findPRAssociationsByUrl.mockResolvedValue(
      new Map([[url, { id: 'pr-42', detachedAt: completedAt }]])
    );
    const preview = await previewWorkspacePRRecovery(services, scope);
    expect(preview.candidates).toEqual(
      expect.arrayContaining([expect.objectContaining({ url, status: 'detached' })])
    );
    expect(services.githubCLIService.getPRCreationDetails).not.toHaveBeenCalled();
  });

  it('attributes MCP creates to the paired result', async () => {
    history(
      [
        {
          ...createTool(JSON.stringify({ html_url: url })),
          name: 'mcp__github__create_pull_request',
        },
      ],
      []
    );
    await expect(previewWorkspacePRRecovery(services, scope)).resolves.toMatchObject({
      candidates: [{ url, status: 'eligible', evidence: 'paired_creation' }],
    });
  });

  it('disregards unrelated commands and apparent outputs in a call input', async () => {
    const input = { command: createCommand, rawOutput: otherUrl };
    history(
      [
        createTool(url, `${createCommand} || gh pr view different-head --json url --jq .url`),
        { ...createTool('no URL'), input },
      ],
      []
    );
    await expect(previewWorkspacePRRecovery(services, scope)).resolves.toMatchObject({
      candidates: [],
    });
    expect(services.githubCLIService.getPRCreationDetails).not.toHaveBeenCalled();
  });

  it('checks the recorded head and base against GitHub even when the creation time matches', async () => {
    history([createTool(url)], []);
    services.githubCLIService.getPRCreationDetails.mockResolvedValue({
      url,
      createdAt: '2026-12-10T01:10:40Z',
      headRefName: 'different-head',
      baseRefName: 'main',
    });
    await expect(previewWorkspacePRRecovery(services, scope)).resolves.toMatchObject({
      candidates: [{ url, status: 'ambiguous' }],
    });
  });

  it.each([
    {
      reason: 'an explicit creation failure',
      command: `${createCommand} 2>&1 | tail -2`,
      result: `GraphQL: A pull request already exists (createPullRequest)\n${url}`,
    },
    {
      reason: 'an unverified fork owner',
      command: createCommand.replace('feat/recovery', 'other-owner:feat/recovery'),
      result: url,
    },
  ])('does not accept paired output with $reason', async ({ command, result }) => {
    history([createTool(result, command)]);
    await expect(previewWorkspacePRRecovery(services, scope)).resolves.toMatchObject({
      candidates: [{ url: olderUrl, status: 'ambiguous' }],
    });
    expect(services.githubCLIService.getPRCreationDetails).not.toHaveBeenCalled();
  });

  it('checks a corroborated exact-head result when another result mentions the same older PR', async () => {
    const later = new Date('2026-12-10T01:11:38.409Z');
    history(
      [
        createTool(createNotice),
        lookupTool(`{"number":42,"url":"${url}"}`),
        { ...createTool(url), startedAt: later, completedAt: later, sequence: 3 },
      ],
      []
    );
    await expect(previewWorkspacePRRecovery(services, scope)).resolves.toMatchObject({
      candidates: [{ url, status: 'eligible', evidence: 'exact_head_lookup' }],
    });
  });

  it.each([
    `cd ~/worktrees/fixture && URL=$(${createCommand} 2>&1 | tail -1); echo $URL; export CLAIM=$(cat .tmp/claim); pnpm issue:claim renew 123 --work "$URL"`,
    `cd ~/worktrees/fixture && URL=$(${createCommand}) && echo $URL && N=\${URL##*/} && gh pr close 123 --comment "Superseded by #$N" && echo closed`,
    `url=$(${createCommand} 2>&1 | tail -1); echo "$url"; n=\${url##*/}; gh pr update-branch "$n" 2>&1 | tail -1; sleep 8; gh pr view "$n" --json files,headRefOid --jq '{head: .headRefOid[0:10], files: [.files[].path]}'`,
  ])('reads the echoed result of a captured create', async (command) => {
    history([createTool(`${url}\nSubsequent command output`, command)], []);
    await expect(previewWorkspacePRRecovery(services, scope)).resolves.toMatchObject({
      candidates: [{ url, status: 'eligible', evidence: 'paired_creation' }],
    });
  });

  it('does not mistake a subsequent head lookup for captured creation output', async () => {
    history(
      [
        createTool(
          url,
          `url=$(${createCommand}); echo "$url"; gh pr view other --json url --jq .url`
        ),
      ],
      []
    );
    await expect(previewWorkspacePRRecovery(services, scope)).resolves.toMatchObject({
      candidates: [],
    });
  });
});

describe('workspace PR recovery apply', () => {
  it('rechecks selected evidence before invoking the canonical attachment operation', async () => {
    history([createTool(url)]);
    const selected = selection(await previewWorkspacePRRecovery(services, scope));
    const applied = await applyWorkspacePRRecovery(services, { ...scope, selected: [selected] });
    expect(applied).toEqual([
      { ...selected, outcome: 'attached', prId: 'pr-42', syncStatus: 'pending' },
    ]);
    expect(services.sessionDataService.readClaudeToolHistory).toHaveBeenCalledTimes(2);
    expect(
      services.prSnapshotService.attachToolDiscoveredPRAndRefresh
    ).toHaveBeenCalledExactlyOnceWith(
      'workspace-1',
      workspace.worktreePath,
      url,
      expect.any(Function)
    );
  });

  it('rejects changed or missing evidence and honors detach between preview and apply', async () => {
    history([createTool(url)]);
    const selected = selection(await previewWorkspacePRRecovery(services, scope));
    history([], [{ url, at: completedAt }]);
    await expect(
      applyWorkspacePRRecovery(services, { ...scope, selected: [selected] })
    ).resolves.toEqual([{ ...selected, outcome: 'evidence_unavailable' }]);
    history([createTool(url)]);
    services.workspacePrSnapshotService.findPRAssociationsByUrl.mockResolvedValue(
      new Map([[url, { id: 'pr-42', detachedAt: completedAt }]])
    );
    await expect(
      applyWorkspacePRRecovery(services, { ...scope, selected: [selected] })
    ).resolves.toEqual([{ ...selected, outcome: 'detached', prId: 'pr-42' }]);
    expect(services.prSnapshotService.attachToolDiscoveredPRAndRefresh).not.toHaveBeenCalled();
  });

  it('reports an existing association on retry without starting another attachment', async () => {
    history([createTool(url)]);
    const selected = selection(await previewWorkspacePRRecovery(services, scope));
    const input = { ...scope, selected: [selected] };
    await applyWorkspacePRRecovery(services, input);
    services.workspacePrSnapshotService.findPRAssociationsByUrl.mockResolvedValue(
      new Map([[url, { id: 'pr-42', detachedAt: null, syncedAt: completedAt }]])
    );
    await expect(applyWorkspacePRRecovery(services, input)).resolves.toEqual([
      { ...selected, outcome: 'already_linked', prId: 'pr-42', syncStatus: 'synced' },
    ]);
    expect(services.prSnapshotService.attachToolDiscoveredPRAndRefresh).toHaveBeenCalledOnce();
  });
});
