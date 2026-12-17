import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApplicationError } from '@/backend/lib/application-error';
import { deferred } from '@/test-utils/deferred';

// --- Module mocks (before imports) ---

vi.mock('@/backend/services/github', () => ({
  githubCLIService: {
    extractPRInfo: vi.fn(),
    getPRDiff: vi.fn(),
    getPRFullDetails: vi.fn(),
    addPRComment: vi.fn(),
    getAuthenticatedUsername: vi.fn(),
  },
  getPRDescription: vi.fn(),
  getPRHeadCommitSha: vi.fn(),
  submitCodeReview: vi.fn(),
  createReviewComment: vi.fn(),
}));

vi.mock('@/backend/services/session', () => ({
  sessionDataService: {
    createAgentSessionWithinWorkspaceLimit: vi.fn(),
    findAgentSessionsByWorkspaceId: vi.fn(),
  },
  sessionDomainService: {
    getTranscriptSnapshot: vi.fn(),
  },
  sessionLifecycleService: {
    startSession: vi.fn(),
    stopSession: vi.fn(),
  },
  sessionService: {
    sendSessionMessage: vi.fn(),
  },
}));

vi.mock('@/backend/services/settings', () => ({
  userSettingsService: {
    get: vi.fn(),
  },
}));

vi.mock('@/backend/services/workspace', () => ({
  APP_PRIVATE_REF_PREFIX: 'refs/factory-factory/',
  workspaceDataService: {
    findFixerContext: vi.fn(),
    findPRState: vi.fn(),
  },
  gitOpsService: {
    getCheckoutIdentity: vi.fn(),
    isAncestorCommit: vi.fn(),
    hasCommit: vi.fn(),
    fetchPullRequestHead: vi.fn(),
    deletePrivateRef: vi.fn(),
  },
}));

const HEAD_SHA = 'a'.repeat(40);

import { configService } from '@/backend/services/config.service';
import {
  getPRDescription,
  getPRHeadCommitSha,
  githubCLIService,
  submitCodeReview,
} from '@/backend/services/github';
import {
  sessionDataService,
  sessionDomainService,
  sessionLifecycleService,
  sessionService,
} from '@/backend/services/session';
import { userSettingsService } from '@/backend/services/settings';
import { gitOpsService, workspaceDataService } from '@/backend/services/workspace';
import { ADVERSARIAL_REVIEW_MARKER } from '@/shared/adversarial-review';
import { clearRecentReviewsForTest, getRecentReview } from './adversarial-review-status';
import {
  startAdversarialReview,
  summarizeExistingActivity,
  triggerAdversarialReview,
} from './adversarial-review.orchestrator';

const WORKSPACE_ID = 'ws-1';

function mockOpenPrWorkspace() {
  vi.mocked(workspaceDataService.findFixerContext).mockResolvedValue({
    id: WORKSPACE_ID,
    worktreePath: '/tmp/worktree',
    defaultSessionProvider: 'WORKSPACE_DEFAULT',
  });
  vi.mocked(workspaceDataService.findPRState).mockResolvedValue({
    prId: 'pr-1',
    prUrl: 'https://github.com/example/repo/pull/42',
    prNumber: 42,
    prState: 'OPEN',
  });
  vi.mocked(githubCLIService.extractPRInfo).mockReturnValue({
    owner: 'example',
    repo: 'repo',
    number: 42,
  });
  vi.mocked(sessionDataService.findAgentSessionsByWorkspaceId).mockResolvedValue([]);
  vi.mocked(userSettingsService.get).mockResolvedValue({
    reviewerSessionProvider: 'CODEX',
    reviewerClaudeModel: null,
    reviewerCodexModel: null,
    postReviewToGitHub: true,
  } as never);
  vi.mocked(getPRDescription).mockResolvedValue('');
  vi.mocked(githubCLIService.getPRDiff).mockResolvedValue('');
  vi.mocked(githubCLIService.getPRFullDetails).mockResolvedValue({ reviews: [] } as never);
  vi.mocked(githubCLIService.getAuthenticatedUsername).mockResolvedValue('factory-factory[bot]');
  vi.mocked(getPRHeadCommitSha).mockResolvedValue(HEAD_SHA);
  vi.mocked(sessionLifecycleService.stopSession).mockResolvedValue(undefined);
}

async function triggerAndWaitForReviewCleanup(workspaceId: string) {
  const sessionStopped = deferred();
  vi.mocked(sessionLifecycleService.stopSession).mockImplementationOnce(() => {
    sessionStopped.resolve();
    return Promise.resolve();
  });
  await triggerAdversarialReview(workspaceId);
  await sessionStopped.promise;
  expect(sessionLifecycleService.stopSession).toHaveBeenCalled();
}

describe('triggerAdversarialReview', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('throws NOT_FOUND when the workspace does not exist', async () => {
    vi.mocked(workspaceDataService.findFixerContext).mockResolvedValue(null);
    vi.mocked(workspaceDataService.findPRState).mockResolvedValue(null);

    const rejection = triggerAdversarialReview(WORKSPACE_ID);
    await expect(rejection).rejects.toThrow(ApplicationError);
    await expect(rejection).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('throws PRECONDITION_FAILED when the workspace has no worktree yet', async () => {
    vi.mocked(workspaceDataService.findFixerContext).mockResolvedValue({
      id: WORKSPACE_ID,
      worktreePath: null,
      defaultSessionProvider: 'WORKSPACE_DEFAULT',
    });
    vi.mocked(workspaceDataService.findPRState).mockResolvedValue(null);

    await expect(triggerAdversarialReview(WORKSPACE_ID)).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
  });

  it('throws PRECONDITION_FAILED when there is no open PR', async () => {
    vi.mocked(workspaceDataService.findFixerContext).mockResolvedValue({
      id: WORKSPACE_ID,
      worktreePath: '/tmp/worktree',
      defaultSessionProvider: 'WORKSPACE_DEFAULT',
    });
    vi.mocked(workspaceDataService.findPRState).mockResolvedValue(null);

    await expect(triggerAdversarialReview(WORKSPACE_ID)).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
  });

  it('returns the existing session instead of starting a new one when a review is already active', async () => {
    mockOpenPrWorkspace();
    vi.mocked(sessionDataService.findAgentSessionsByWorkspaceId).mockResolvedValue([
      {
        id: 'existing-session',
        workspacePrId: 'pr-1',
        workflow: 'adversarial_review',
        status: 'RUNNING',
        provider: 'CODEX',
        createdAt: new Date(),
      } as never,
    ]);

    const result = await triggerAdversarialReview(WORKSPACE_ID);

    expect(result).toEqual({ status: 'already_active', sessionId: 'existing-session' });
    expect(sessionDataService.createAgentSessionWithinWorkspaceLimit).not.toHaveBeenCalled();
  });

  it('starts a new review when an earlier review of the PR has finished', async () => {
    mockOpenPrWorkspace();
    vi.mocked(sessionDataService.findAgentSessionsByWorkspaceId).mockResolvedValue([
      {
        id: 'finished-session',
        workspacePrId: 'pr-1',
        workflow: 'adversarial_review',
        status: 'IDLE',
        provider: 'CODEX',
        createdAt: new Date(),
      } as never,
    ]);
    vi.mocked(sessionDataService.createAgentSessionWithinWorkspaceLimit).mockResolvedValue({
      outcome: 'created',
      session: { id: 'new-session' },
    } as never);

    await expect(triggerAdversarialReview(WORKSPACE_ID)).resolves.toEqual({
      status: 'started',
      sessionId: 'new-session',
    });
  });

  it('refuses to start a reviewer when the workspace session limit is reached', async () => {
    mockOpenPrWorkspace();
    vi.mocked(sessionDataService.createAgentSessionWithinWorkspaceLimit).mockResolvedValue({
      outcome: 'limit_reached',
    });

    await expect(triggerAdversarialReview(WORKSPACE_ID)).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
      message: expect.stringContaining('session limit'),
    });
    expect(sessionLifecycleService.startSession).not.toHaveBeenCalled();
  });

  it('creates and starts a session with the admin-configured reviewer provider/model', async () => {
    mockOpenPrWorkspace();
    vi.mocked(sessionDataService.createAgentSessionWithinWorkspaceLimit).mockResolvedValue({
      outcome: 'created',
      session: { id: 'new-session' },
    } as never);

    const result = await triggerAdversarialReview(WORKSPACE_ID);

    expect(result).toEqual({ status: 'started', sessionId: 'new-session' });
    expect(sessionDataService.createAgentSessionWithinWorkspaceLimit).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        maxSessions: configService.getMaxSessionsPerWorkspace(),
        workflow: 'adversarial_review',
        provider: 'CODEX',
        model: 'default',
      })
    );
    expect(sessionLifecycleService.startSession).toHaveBeenCalledWith(
      'new-session',
      expect.objectContaining({ initialPrompt: '', startupModePreset: 'plan' })
    );
  });

  it('serializes concurrent triggers for the same workspace instead of racing', async () => {
    mockOpenPrWorkspace();
    vi.mocked(sessionDataService.createAgentSessionWithinWorkspaceLimit).mockResolvedValue({
      outcome: 'created',
      session: { id: 'new-session' },
    } as never);

    const [first, second] = await Promise.all([
      triggerAdversarialReview(WORKSPACE_ID),
      triggerAdversarialReview(WORKSPACE_ID, 'pr-1'),
    ]);

    expect(first).toEqual({ status: 'started', sessionId: 'new-session' });
    expect(second).toEqual(first);
    expect(sessionDataService.createAgentSessionWithinWorkspaceLimit).toHaveBeenCalledTimes(1);
  });

  it('reviews a PR on another branch from its fetched head and removes the ref afterwards', async () => {
    mockOpenPrWorkspace();
    vi.mocked(githubCLIService.getPRFullDetails).mockResolvedValue({
      reviews: [],
      headRefName: 'feature/other',
    } as never);
    vi.mocked(sessionDataService.createAgentSessionWithinWorkspaceLimit).mockResolvedValue({
      outcome: 'created',
      session: { id: 'new-session' },
    } as never);
    vi.mocked(sessionService.sendSessionMessage).mockResolvedValue(undefined as never);
    vi.mocked(sessionDomainService.getTranscriptSnapshot).mockReturnValue([]);
    vi.mocked(gitOpsService.getCheckoutIdentity).mockResolvedValue({
      branch: 'feature/checked-out',
      headSha: 'b'.repeat(40),
      hasLocalChanges: false,
      origin: { owner: 'example', repo: 'repo' },
    });
    vi.mocked(gitOpsService.fetchPullRequestHead).mockResolvedValue(undefined);
    vi.mocked(gitOpsService.hasCommit).mockResolvedValue(true);
    vi.mocked(gitOpsService.deletePrivateRef).mockResolvedValue(undefined);

    await triggerAndWaitForReviewCleanup(WORKSPACE_ID);

    expect(gitOpsService.fetchPullRequestHead).toHaveBeenCalledWith(
      '/tmp/worktree',
      42,
      'refs/factory-factory/review/pr-1'
    );
    const prompt = vi.mocked(sessionService.sendSessionMessage).mock.calls[0]?.[1];
    expect(prompt).toContain('**The working tree in this session is not this PR.**');
    expect(prompt).toContain('a branch ("feature/checked-out") that is not at this PR\'s head');
    expect(prompt).toContain(`git show ${HEAD_SHA}:<path>`);
    expect(gitOpsService.deletePrivateRef).toHaveBeenCalledWith(
      '/tmp/worktree',
      'refs/factory-factory/review/pr-1'
    );
    expect(vi.mocked(gitOpsService.deletePrivateRef).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(sessionLifecycleService.stopSession).mock.invocationCallOrder[0] ?? 0
    );
  });

  describe('PR snapshot', () => {
    const NEXT_SHA = 'c'.repeat(40);

    function mockStartedReview() {
      mockOpenPrWorkspace();
      vi.mocked(sessionDataService.createAgentSessionWithinWorkspaceLimit).mockResolvedValue({
        outcome: 'created',
        session: { id: 'new-session' },
      } as never);
      vi.mocked(sessionService.sendSessionMessage).mockResolvedValue(undefined as never);
      vi.mocked(sessionDomainService.getTranscriptSnapshot).mockReturnValue([]);
      vi.mocked(gitOpsService.getCheckoutIdentity).mockResolvedValue({
        branch: null,
        headSha: null,
        hasLocalChanges: null,
        origin: null,
      });
    }

    it('re-reads the diff when a push lands while it is being read', async () => {
      mockStartedReview();
      vi.mocked(gitOpsService.getCheckoutIdentity).mockResolvedValue({
        branch: 'main',
        headSha: 'b'.repeat(40),
        hasLocalChanges: false,
        origin: { owner: 'example', repo: 'repo' },
      });
      vi.mocked(gitOpsService.fetchPullRequestHead).mockResolvedValue(undefined);
      vi.mocked(gitOpsService.hasCommit).mockResolvedValue(true);
      vi.mocked(gitOpsService.deletePrivateRef).mockResolvedValue(undefined);
      vi.mocked(getPRHeadCommitSha)
        .mockReset()
        .mockResolvedValueOnce(HEAD_SHA)
        .mockResolvedValueOnce(NEXT_SHA)
        .mockResolvedValue(NEXT_SHA);

      await triggerAndWaitForReviewCleanup(WORKSPACE_ID);

      expect(githubCLIService.getPRDiff).toHaveBeenCalledTimes(2);
      expect(vi.mocked(sessionService.sendSessionMessage).mock.calls[0]?.[1]).toContain(NEXT_SHA);
    });

    it('does not start the review turn when the head never settles', async () => {
      mockStartedReview();
      let sha = 0;
      vi.mocked(getPRHeadCommitSha)
        .mockReset()
        .mockImplementation(() => Promise.resolve(String(++sha).padStart(40, '0')));

      await triggerAndWaitForReviewCleanup(WORKSPACE_ID);

      expect(githubCLIService.getPRDiff).toHaveBeenCalledTimes(3);
      expect(sessionService.sendSessionMessage).not.toHaveBeenCalled();
    });
  });
});

describe('summarizeExistingActivity', () => {
  it('drops other automated review bots but keeps human reviews', () => {
    const summary = summarizeExistingActivity(
      {
        reviews: [
          { author: { login: 'cubic-dev-ai[bot]' }, state: 'COMMENTED', body: 'No issues found.' },
          { author: { login: 'alice' }, state: 'CHANGES_REQUESTED', body: 'Please add a test.' },
        ],
      },
      'factory-factory[bot]'
    );

    expect(summary).not.toContain('cubic-dev-ai');
    expect(summary).not.toContain('No issues found.');
    expect(summary).toContain('alice');
    expect(summary).toContain('Please add a test.');
  });

  it('keeps a prior adversarial-review verdict posted by our own authenticated identity', () => {
    const summary = summarizeExistingActivity(
      {
        reviews: [
          {
            author: { login: 'factory-factory[bot]' },
            state: 'COMMENTED',
            body: `${ADVERSARIAL_REVIEW_MARKER}\n\n## Adversarial Review\n\nFound a race condition.`,
          },
        ],
      },
      'factory-factory[bot]'
    );

    expect(summary).toContain('Found a race condition.');
  });

  it('drops a spoofed marker from a bot that is not our authenticated identity', () => {
    const summary = summarizeExistingActivity(
      {
        reviews: [
          {
            author: { login: 'cubic-dev-ai[bot]' },
            state: 'COMMENTED',
            body: `${ADVERSARIAL_REVIEW_MARKER}\n\n## Adversarial Review\n\nNo issues found.`,
          },
        ],
      },
      'factory-factory[bot]'
    );

    expect(summary).not.toContain('No issues found.');
    expect(summary).toBe('');
  });
});

describe('startAdversarialReview outcome', () => {
  beforeEach(() => {
    clearRecentReviewsForTest();
  });

  const FINDINGS = {
    summary: 'Two problems',
    comments: [
      { path: 'a.ts', line: 1, side: 'RIGHT', severity: 'blocking', body: 'bad' },
      { path: 'a.ts', line: 2, side: 'RIGHT', severity: 'nit', body: 'meh' },
    ],
  };

  function startWithTranscript(text: string | null, postReviewToGitHub = true) {
    mockOpenPrWorkspace();
    vi.mocked(userSettingsService.get).mockResolvedValue({
      reviewerSessionProvider: 'CODEX',
      reviewerClaudeModel: null,
      reviewerCodexModel: null,
      postReviewToGitHub,
    } as never);
    vi.mocked(sessionDataService.createAgentSessionWithinWorkspaceLimit).mockResolvedValue({
      outcome: 'created',
      session: { id: 'new-session' },
    } as never);
    vi.mocked(sessionService.sendSessionMessage).mockResolvedValue(undefined as never);
    vi.mocked(sessionDomainService.getTranscriptSnapshot).mockReturnValue(
      text === null
        ? []
        : ([{ message: { type: 'assistant', message: { content: text } } }] as never)
    );
    vi.mocked(gitOpsService.getCheckoutIdentity).mockResolvedValue({
      branch: null,
      headSha: null,
      hasLocalChanges: null,
      origin: null,
    });
    return startAdversarialReview(WORKSPACE_ID);
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reports no output instead of finishing silently', async () => {
    const started = await startWithTranscript(null);
    await expect(started.outcome).resolves.toEqual({ kind: 'no_output' });
    expect(sessionLifecycleService.stopSession).toHaveBeenCalled();
  });

  it('reports findings that cannot be parsed', async () => {
    const started = await startWithTranscript('I found nothing to say in JSON');
    await expect(started.outcome).resolves.toMatchObject({ kind: 'unparseable' });
    expect(submitCodeReview).not.toHaveBeenCalled();
  });

  it('counts findings by severity and says they were posted', async () => {
    const started = await startWithTranscript(`\`\`\`json\n${JSON.stringify(FINDINGS)}\n\`\`\``);
    await expect(started.outcome).resolves.toEqual({
      kind: 'completed',
      posted: true,
      blocking: 1,
      suggestions: 0,
      nits: 1,
      summary: 'Two problems',
    });
    expect(submitCodeReview).toHaveBeenCalled();
  });

  it('records each outcome for the parent status view', async () => {
    const started = await startWithTranscript(null);
    const outcome = await started.outcome;
    expect(getRecentReview(WORKSPACE_ID, 'pr-1')?.outcome).toEqual(outcome);

    vi.mocked(getPRHeadCommitSha).mockRejectedValue(new Error('gh down'));
    const failed = await startAdversarialReview(WORKSPACE_ID);
    const failure = await failed.outcome;
    expect(failure).toEqual({ kind: 'failed', message: 'gh down' });
    expect(getRecentReview(WORKSPACE_ID, 'pr-1')?.outcome).toEqual(failure);
  });

  it('says findings stay in the app when posting is off', async () => {
    const started = await startWithTranscript(
      `\`\`\`json\n${JSON.stringify(FINDINGS)}\n\`\`\``,
      false
    );
    await expect(started.outcome).resolves.toMatchObject({ kind: 'completed', posted: false });
    expect(submitCodeReview).not.toHaveBeenCalled();
  });

  it('turns a thrown error into a failed outcome', async () => {
    const started = await startWithTranscript(null);
    await started.outcome;
    vi.mocked(getPRHeadCommitSha).mockRejectedValue(new Error('gh down'));
    const failed = await startAdversarialReview(WORKSPACE_ID);
    await expect(failed.outcome).resolves.toEqual({ kind: 'failed', message: 'gh down' });
  });

  it('has no outcome to wait for when a review is already running', async () => {
    mockOpenPrWorkspace();
    vi.mocked(sessionDataService.findAgentSessionsByWorkspaceId).mockResolvedValue([
      {
        id: 'running',
        workflow: 'adversarial_review',
        workspacePrId: 'pr-1',
        status: 'RUNNING',
      },
    ] as never);
    const started = await startAdversarialReview(WORKSPACE_ID);
    expect(started).toEqual({ status: 'already_active', sessionId: 'running', outcome: null });
  });
});
