import { createLogger } from '@/backend/services/logger.service';
import type { AgentIssueEventRequest } from '@/shared/agent-source';
import { githubIssuePreviewSchema } from '@/shared/github-issue-preview';
import { githubPRPreviewSchema } from '@/shared/github-pr-preview';
import type { GitHubReview, PRWithFullDetails, ReviewAction } from '@/shared/github-types';
import { getAgentRepositoryIdentity, listAgentIssueEvents } from './github-cli/agent-issue-events';
import { getAgentRepository } from './github-cli/agent-sources';
import { GH_MAX_BUFFER_BYTES, GH_TIMEOUT_MS } from './github-cli/constants';
import {
  classifyError,
  getGitHubCLIDiagnostic,
  throwIfGitHubConnectivityError,
  wrapGitHubCLIError,
} from './github-cli/errors';
import { GitHubCLIExecutor } from './github-cli/executor';
import { searchIssues } from './github-cli/issue-search';
import {
  getPRCreationDetails,
  getPRDiff,
  getPRFullDetails,
  getPRObservationDetails,
  getPRReviews,
  getPRStatusDetails,
} from './github-cli/pr-details';
import { findRecentlyCreatedPR, type RecentPullRequestLookup } from './github-cli/recent-pr';
import type { RepositoryAvailability } from './github-cli/repository';
import {
  collectResolvedReviewCommentIds,
  type TruncatedResolvedThread,
} from './github-cli/resolved-review-comments';
import { ReviewRequestCache } from './github-cli/review-request-cache';
import { listReviewRequests } from './github-cli/review-requests';
import {
  ISSUE_LIST_FIELDS,
  issueListItemSchema,
  issueSchema,
  openPullRequestsGraphQLSchema,
  type ResolvedReviewThreadsPage,
  type ReviewThreadCommentsConnection,
  resolvedReviewThreadsGraphQLSchema,
  reviewCommentSchema,
  reviewThreadCommentsGraphQLSchema,
} from './github-cli/schemas';
import type {
  GitHubCLIErrorType,
  GitHubCLIHealthStatus,
  GitHubIssue,
  GitHubIssueListItem,
  GitHubIssueSearchResult,
  OpenPullRequest,
  PRInfo,
  PRObservationDetails,
  PRStatusDetails,
  ReviewRequestedPR,
} from './github-cli/types';
import { parseGhJson } from './github-cli/utils';

const logger = createLogger('github-cli');

type ExecResult = { stdout: string; stderr: string };
type ReadExecOptions = { timeout?: number; maxBuffer?: number; signal?: AbortSignal };

/**
 * Service for interacting with GitHub via the `gh` CLI.
 * Uses the locally authenticated gh CLI instead of API tokens.
 *
 * All process spawning is gated through a shared concurrency limiter
 * and read-only calls benefit from in-flight deduplication (singleflight).
 */
class GitHubCLIService {
  getAgentRepositoryIdentity(repository: string, signal?: AbortSignal) {
    return getAgentRepositoryIdentity(repository, (args) =>
      this.exec(args, { signal, maxBuffer: GH_MAX_BUFFER_BYTES.agentSources })
    );
  }
  listAgentIssueEvents(input: AgentIssueEventRequest, signal?: AbortSignal) {
    return listAgentIssueEvents(input, (args) =>
      this.exec(args, { signal, maxBuffer: GH_MAX_BUFFER_BYTES.agentSources })
    );
  }
  getAgentRepository(repository: string) {
    return getAgentRepository(repository, (args) =>
      this.exec(args, { maxBuffer: GH_MAX_BUFFER_BYTES.agentSources })
    );
  }
  private readonly executor = new GitHubCLIExecutor();

  private cachedHealth: { result: GitHubCLIHealthStatus; fetchedAt: number } | null = null;
  private healthRefreshInFlight: Promise<GitHubCLIHealthStatus> | null = null;
  /** A healthy gh rarely changes; failed reads below mark it stale sooner. */
  private readonly HEALTHY_CACHE_TTL_MS = 5 * 60_000;
  /** Keep recovery after `gh auth login` or an install prompt. */
  private readonly UNHEALTHY_CACHE_TTL_MS = 30_000;

  private readonly issueCache = new Map<
    string,
    { issues: GitHubIssueListItem[]; fetchedAt: number }
  >();
  private readonly issueRefreshInFlight = new Set<string>();
  private readonly ISSUE_CACHE_TTL_MS = 60_000;

  private readonly reviewRequests = new ReviewRequestCache();

  clearCaches(): void {
    this.cachedHealth = null;
    this.healthRefreshInFlight = null;
    this.issueCache.clear();
    this.issueRefreshInFlight.clear();
    this.reviewRequests.clear();
    this.executor.clearBackoff();
  }

  private exec(args: string[], options?: ReadExecOptions): Promise<ExecResult> {
    return this.executor.read(args, options).catch((error: unknown) => {
      this.markHealthStaleAfterFailure(error);
      throw error;
    });
  }

  private execMutating(
    args: string[],
    options?: { timeout?: number; maxBuffer?: number }
  ): Promise<ExecResult> {
    return this.executor.mutate(args, options).catch((error: unknown) => {
      this.markHealthStaleAfterFailure(error);
      throw error;
    });
  }

  /**
   * A logged-out or missing gh makes the next health read wait for a new check,
   * and drops review requests that may belong to the previous account.
   */
  private markHealthStaleAfterFailure(error: unknown): void {
    if (!this.cachedHealth?.result.isAuthenticated) {
      return;
    }
    const missingCli =
      typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
    if (missingCli || classifyError(error) === 'auth_required') {
      this.cachedHealth = null;
      this.reviewRequests.invalidate();
    }
  }

  /**
   * Whether `owner/name` is free on GitHub. It goes through the shared read path
   * (process budget, singleflight, rate-limit and connectivity fast-fail), so
   * repeated checks while offline or rate limited do not spawn a process each.
   * Anything but a clear "not found" is `unknown`, which never blocks creation.
   */
  async checkRepositoryAvailability(owner: string, name: string): Promise<RepositoryAvailability> {
    try {
      await this.exec(['repo', 'view', `${owner}/${name}`, '--json', 'name'], {
        timeout: GH_TIMEOUT_MS.repositoryLookup,
      });
      return 'taken';
    } catch (error) {
      return /could not resolve to a repository|not found/i.test(getGitHubCLIDiagnostic(error))
        ? 'available'
        : 'unknown';
    }
  }

  /**
   * Get the authenticated user's GitHub username.
   * Returns null if not authenticated or gh CLI is not available.
   */
  async getAuthenticatedUsername(signal?: AbortSignal): Promise<string | null> {
    try {
      const { stdout } = await this.exec(['api', 'user', '--jq', '.login'], {
        timeout: GH_TIMEOUT_MS.userLookup,
        signal,
      });
      return stdout.trim() || null;
    } catch {
      signal?.throwIfAborted();
      return null;
    }
  }

  /** Cached gh health; forced checks wait for earlier checks before rechecking auth. */
  async checkHealth(forceRefresh = false): Promise<GitHubCLIHealthStatus> {
    // Finish pre-login checks before starting fresh work, including exec singleflight.
    if (forceRefresh && this.healthRefreshInFlight) {
      await this.healthRefreshInFlight.catch(() => undefined);
    }
    const cached = this.cachedHealth;
    const ttl = cached?.result.isAuthenticated
      ? this.HEALTHY_CACHE_TTL_MS
      : this.UNHEALTHY_CACHE_TTL_MS;
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < ttl) {
      return cached.result;
    }
    if (!this.healthRefreshInFlight) {
      const refresh = this.runCheckHealth()
        .then((result) => {
          this.cachedHealth = { result, fetchedAt: Date.now() };
          return result;
        })
        .finally(() => {
          if (this.healthRefreshInFlight === refresh) {
            this.healthRefreshInFlight = null;
          }
        });
      this.healthRefreshInFlight = refresh;
    }
    void this.healthRefreshInFlight.catch(() => undefined);
    return !forceRefresh && cached ? cached.result : this.healthRefreshInFlight;
  }

  private async runCheckHealth(): Promise<GitHubCLIHealthStatus> {
    try {
      const { stdout: versionOutput } = await this.exec(['--version'], {
        timeout: GH_TIMEOUT_MS.healthVersion,
      });
      const versionMatch = versionOutput.match(/gh version ([\d.]+)/);
      const version = versionMatch?.[1];

      try {
        await this.exec(['auth', 'status'], { timeout: GH_TIMEOUT_MS.healthAuth });
        return { isInstalled: true, isAuthenticated: true, version };
      } catch {
        return {
          isInstalled: true,
          isAuthenticated: false,
          version,
          error: 'GitHub CLI is not authenticated. Run `gh auth login` to authenticate.',
          errorType: 'auth_required',
        };
      }
    } catch (error) {
      const errorType = classifyError(error);
      return {
        isInstalled: false,
        isAuthenticated: false,
        error:
          errorType === 'cli_not_installed'
            ? 'GitHub CLI (gh) is not installed. Install from https://cli.github.com/'
            : `Failed to check gh CLI: ${error instanceof Error ? error.message : String(error)}`,
        errorType,
      };
    }
  }

  /**
   * Extract PR info (owner, repo, number) from a GitHub PR URL.
   */
  extractPRInfo(prUrl: string): PRInfo | null {
    const match = prUrl.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/);
    if (!match) {
      return null;
    }

    return {
      owner: match[1] as string,
      repo: match[2] as string,
      number: Number.parseInt(match[3] as string, 10),
    };
  }

  /**
   * List all PRs where the authenticated user is requested as a reviewer.
   * Uses paginated GraphQL search calls, cached per repository for two minutes
   * (stale-while-revalidate); `forceRefresh` waits for a new search.
   */
  listReviewRequests(
    repository?: string,
    options: { forceRefresh?: boolean } = {}
  ): Promise<ReviewRequestedPR[]> {
    return this.reviewRequests.get(
      repository,
      (repo) => listReviewRequests((args, execOptions) => this.exec(args, execOptions), repo),
      options
    );
  }

  /** Verify a PR against a live creation window and exact repository and refs. */
  findRecentlyCreatedPR(input: RecentPullRequestLookup): Promise<string | null> {
    return findRecentlyCreatedPR(input, (args) => this.exec(args, { signal: input.signal }));
  }

  /** List every open pull request in a repository for local branch matching. */
  async listOpenPRs(owner: string, repo: string): Promise<OpenPullRequest[]> {
    const prs: OpenPullRequest[] = [];
    const seenCursors = new Set<string>();
    let afterCursor: string | null = null;

    while (true) {
      const afterClause = afterCursor ? `, after: ${JSON.stringify(afterCursor)}` : '';
      const query = `
        query {
          repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(repo)}) {
            pullRequests(
              states: OPEN
              first: 100${afterClause}
              orderBy: { field: CREATED_AT, direction: DESC }
            ) {
              pageInfo { hasNextPage endCursor }
              nodes { number url createdAt headRefName }
            }
          }
        }
      `;

      const { stdout } = await this.exec(['api', 'graphql', '-f', `query=${query}`], {
        timeout: GH_TIMEOUT_MS.default,
      });
      const parsed = parseGhJson(openPullRequestsGraphQLSchema, stdout, 'listOpenPRs');
      const connection = parsed.data.repository?.pullRequests;
      if (!connection) {
        throw new Error(`GitHub repository not found: ${owner}/${repo}`);
      }

      prs.push(...connection.nodes);
      if (!connection.pageInfo.hasNextPage) {
        return prs;
      }

      const nextCursor = connection.pageInfo.endCursor;
      if (!nextCursor) {
        throw new Error('GitHub open PR page is missing an end cursor');
      }
      if (seenCursors.has(nextCursor)) {
        throw new Error('GitHub open PR pagination repeated a cursor');
      }
      seenCursors.add(nextCursor);
      afterCursor = nextCursor;
    }
  }

  /** Small, on-demand link preview without review or check enrichment. */
  async getPRPreview(repo: string, prNumber: number) {
    const fields = Object.keys(githubPRPreviewSchema.shape).join(',');
    const { stdout } = await this.exec([
      'pr',
      'view',
      String(prNumber),
      '--repo',
      repo,
      '--json',
      fields,
    ]);
    return parseGhJson(githubPRPreviewSchema, stdout, 'getPRPreview');
  }

  getPRCreationDetails(repo: string, prNumber: number, signal: AbortSignal) {
    return getPRCreationDetails(
      repo,
      prNumber,
      (args, options) => this.exec(args, options),
      signal
    );
  }

  /** Small, on-demand issue preview without bodies or comments. */
  async getIssuePreview(repo: string, issueNumber: number) {
    const fields = Object.keys(githubIssuePreviewSchema.shape).join(',');
    const { stdout } = await this.exec([
      'issue',
      'view',
      String(issueNumber),
      '--repo',
      repo,
      '--json',
      fields,
    ]);
    return parseGhJson(githubIssuePreviewSchema, stdout, 'getIssuePreview');
  }

  /** Mandatory monitoring facts, independent of review enrichment. */
  getPRStatusDetails(
    repo: string,
    prNumber: number,
    signal?: AbortSignal
  ): Promise<PRStatusDetails> {
    return getPRStatusDetails(repo, prNumber, (args, options) => this.exec(args, options), signal);
  }

  /** Core facts plus conversation comments in one read, for review-enabled observations. */
  getPRObservationDetails(
    repo: string,
    prNumber: number,
    signal?: AbortSignal
  ): Promise<PRObservationDetails> {
    return getPRObservationDetails(
      repo,
      prNumber,
      (args, options) => this.exec(args, options),
      signal
    );
  }

  /** Optional review bodies, in REST's chronological order. */
  getPRReviews(repo: string, prNumber: number, signal?: AbortSignal): Promise<GitHubReview[]> {
    return getPRReviews(repo, prNumber, (args, options) => this.exec(args, options), signal);
  }

  /** Full PR details retained for existing detail callers. */
  getPRFullDetails(
    repo: string,
    prNumber: number,
    signal?: AbortSignal
  ): Promise<PRWithFullDetails> {
    return getPRFullDetails(repo, prNumber, (args, options) => this.exec(args, options), signal);
  }

  getPRDiff(repo: string, prNumber: number): Promise<string> {
    return getPRDiff(repo, prNumber, (args, options) => this.exec(args, options));
  }

  /**
   * Submit a review for a PR (approve, request changes, or comment).
   */
  async submitReview(
    repo: string,
    prNumber: number,
    action: ReviewAction,
    body?: string
  ): Promise<void> {
    const actionFlags: Record<ReviewAction, string> = {
      approve: '--approve',
      'request-changes': '--request-changes',
      comment: '--comment',
    };

    const args = ['pr', 'review', String(prNumber), '--repo', repo, actionFlags[action]];

    if (body && (action === 'request-changes' || action === 'comment')) {
      args.push('--body', body);
    }

    try {
      await this.execMutating(args, { timeout: GH_TIMEOUT_MS.default });
      // Reviewing can remove the PR from review-requested:@me; refetch instead of serving it.
      this.reviewRequests.invalidate();
      logger.info('PR review submitted successfully', { repo, prNumber, action });
    } catch (error) {
      const errorType = classifyError(error);
      const errorMessage = getGitHubCLIDiagnostic(error);

      logger.error('Failed to submit PR review via gh CLI', {
        repo,
        prNumber,
        action,
        errorType,
        error: errorMessage,
      });

      throw wrapGitHubCLIError('Failed to submit review', error);
    }
  }

  /**
   * List open issues for a repository, without bodies: `getIssue` reads one.
   * Results are cached for 60 s (stale-while-revalidate).
   * @param assignee - Filter by assignee. Use '@me' for issues assigned to the authenticated user.
   */
  async listIssues(
    owner: string,
    repo: string,
    options: { limit?: number; assignee?: string } = {}
  ): Promise<GitHubIssueListItem[]> {
    const { limit = 50, assignee } = options;
    const cacheKey = `${owner}/${repo}?limit=${limit}&assignee=${assignee ?? ''}`;
    const now = Date.now();
    const cached = this.issueCache.get(cacheKey);

    if (cached) {
      const isStale = now - cached.fetchedAt >= this.ISSUE_CACHE_TTL_MS;
      if (isStale && !this.issueRefreshInFlight.has(cacheKey)) {
        this.issueRefreshInFlight.add(cacheKey);
        this.fetchIssues(owner, repo, options)
          .then((issues) => {
            this.issueCache.set(cacheKey, { issues, fetchedAt: Date.now() });
          })
          .catch(() => {
            // Keep stale value on error.
          })
          .finally(() => {
            this.issueRefreshInFlight.delete(cacheKey);
          });
      }
      return cached.issues;
    }

    // First call: no cache — fetch synchronously and populate cache.
    const issues = await this.fetchIssues(owner, repo, options);
    this.issueCache.set(cacheKey, { issues, fetchedAt: Date.now() });
    return issues;
  }

  searchIssues(
    owner: string,
    repo: string,
    query: string,
    limit = 30
  ): Promise<GitHubIssueSearchResult[]> {
    return searchIssues((args, options) => this.exec(args, options), owner, repo, query, limit);
  }

  private async fetchIssues(
    owner: string,
    repo: string,
    options: { limit?: number; assignee?: string } = {}
  ): Promise<GitHubIssueListItem[]> {
    const { limit = 50, assignee } = options;
    try {
      const args = [
        'issue',
        'list',
        '--repo',
        `${owner}/${repo}`,
        '--state',
        'open',
        '--json',
        ISSUE_LIST_FIELDS,
        '--limit',
        String(limit),
      ];

      if (assignee) {
        args.push('--assignee', assignee);
      }

      const { stdout } = await this.exec(args, { timeout: GH_TIMEOUT_MS.default });

      return parseGhJson(issueListItemSchema.array(), stdout, 'listIssues');
    } catch (error) {
      throwIfGitHubConnectivityError(error, { owner, repo });
      const errorType = classifyError(error);
      const errorMessage = getGitHubCLIDiagnostic(error);

      logger.error('Failed to list issues via gh CLI', {
        owner,
        repo,
        errorType,
        error: errorMessage,
      });

      throw wrapGitHubCLIError('Failed to list issues', error);
    }
  }

  /**
   * Get review comments (line-level comments on code) for a PR.
   * These are different from regular PR comments - they're attached to specific lines in the diff.
   */
  async getReviewComments(
    repo: string,
    prNumber: number,
    since?: Date,
    signal?: AbortSignal,
    onIncomplete?: () => void
  ): Promise<
    Array<{
      id: number;
      author: { login: string };
      body: string;
      path: string;
      line: number | null;
      createdAt: string;
      updatedAt: string;
      url: string;
    }>
  > {
    try {
      // Fetch newest updates first so the page cap retains the activity Ratchet uses
      // for dispatch snapshots, including edits to old comments. Keep a bounded
      // API budget and return the retained comments in ascending update order.
      const PAGE_SIZE = 100;
      const MAX_PAGES = 20;
      const allComments: Array<{
        id: number;
        author: { login: string };
        body: string;
        path: string;
        line: number | null;
        createdAt: string;
        updatedAt: string;
        url: string;
      }> = [];

      for (let page = 1; page <= MAX_PAGES; page++) {
        signal?.throwIfAborted();
        const sinceParam = since ? `&since=${since.toISOString()}` : '';
        const path = `repos/${repo}/pulls/${prNumber}/comments?per_page=${PAGE_SIZE}&page=${page}${sinceParam}&sort=updated&direction=desc`;

        const { stdout } = await this.exec(['api', path], {
          timeout: GH_TIMEOUT_MS.default,
          maxBuffer: GH_MAX_BUFFER_BYTES.reviewComments,
          signal,
        });
        signal?.throwIfAborted();

        if (!stdout.trim()) {
          break;
        }

        const pageComments = parseGhJson(reviewCommentSchema.array(), stdout, 'getReviewComments');
        for (const comment of pageComments) {
          allComments.push({
            id: comment.id,
            author: { login: comment.user?.login ?? '' },
            body: comment.body,
            path: comment.path,
            line: comment.line,
            createdAt: comment.created_at,
            updatedAt: comment.updated_at,
            url: comment.html_url,
          });
        }

        if (pageComments.length < PAGE_SIZE) {
          break;
        }

        if (page === MAX_PAGES) {
          onIncomplete?.();
          logger.warn('getReviewComments: reached MAX_PAGES limit, results may be incomplete', {
            repo,
            prNumber,
            totalFetched: allComments.length,
            maxPages: MAX_PAGES,
          });
        }
      }

      return allComments.reverse();
    } catch (error) {
      signal?.throwIfAborted();
      throwIfGitHubConnectivityError(error, { repo, prNumber });
      const errorType = classifyError(error);
      const errorMessage = getGitHubCLIDiagnostic(error);

      logger.error('Failed to fetch PR review comments via gh CLI', {
        repo,
        prNumber,
        errorType,
        error: errorMessage,
      });

      throw wrapGitHubCLIError('Failed to fetch PR review comments', error);
    }
  }

  /**
   * Get the REST ids of review comments that belong to resolved review threads.
   * Thread resolution state is only exposed via GraphQL, while getReviewComments
   * uses the REST API — this returns the id set needed to join the two.
   */
  async getResolvedReviewCommentIds(
    repo: string,
    prNumber: number,
    signal?: AbortSignal,
    onIncomplete?: () => void
  ): Promise<Set<number>> {
    const [owner, name] = repo.split('/');
    if (!(owner && name)) {
      throw new Error(`Invalid repo format for getResolvedReviewCommentIds: ${repo}`);
    }

    try {
      signal?.throwIfAborted();
      const resolvedIds = new Set<number>();
      await this.collectResolvedIdsFromThreadPages(
        { owner, name, repo, prNumber },
        resolvedIds,
        signal,
        onIncomplete
      );
      signal?.throwIfAborted();
      return resolvedIds;
    } catch (error) {
      signal?.throwIfAborted();
      throwIfGitHubConnectivityError(error, { repo, prNumber });
      const errorType = classifyError(error);
      const errorMessage = getGitHubCLIDiagnostic(error);

      logger.error('Failed to fetch resolved review threads via gh CLI', {
        repo,
        prNumber,
        errorType,
        error: errorMessage,
      });

      throw wrapGitHubCLIError('Failed to fetch resolved review threads', error);
    }
  }

  private async collectResolvedIdsFromThreadPages(
    ctx: { owner: string; name: string; repo: string; prNumber: number },
    resolvedIds: Set<number>,
    signal?: AbortSignal,
    onIncomplete?: () => void
  ): Promise<void> {
    const MAX_PAGES = 20;
    const logContext = { repo: ctx.repo, prNumber: ctx.prNumber };
    let afterCursor: string | null = null;

    for (let page = 1; page <= MAX_PAGES; page++) {
      signal?.throwIfAborted();
      const reviewThreads = await this.fetchReviewThreadsPage(
        ctx.owner,
        ctx.name,
        ctx.prNumber,
        afterCursor,
        signal
      );
      if (!reviewThreads) {
        onIncomplete?.();
        logger.warn('getResolvedReviewCommentIds: repository or PR not found', logContext);
        return;
      }

      const truncatedThreads = collectResolvedReviewCommentIds(reviewThreads.nodes, resolvedIds);
      for (const thread of truncatedThreads) {
        await this.collectResolvedThreadCommentTail(
          thread,
          resolvedIds,
          logContext,
          signal,
          onIncomplete
        );
      }

      if (!reviewThreads.pageInfo.hasNextPage) {
        return;
      }
      afterCursor = reviewThreads.pageInfo.endCursor;
      if (!afterCursor) {
        onIncomplete?.();
        logger.warn(
          'getResolvedReviewCommentIds: review thread page is missing an end cursor',
          logContext
        );
        return;
      }
    }

    onIncomplete?.();
    logger.warn('getResolvedReviewCommentIds: reached MAX_PAGES limit, results may be incomplete', {
      ...logContext,
      totalResolved: resolvedIds.size,
      maxPages: MAX_PAGES,
    });
  }

  private async fetchReviewThreadsPage(
    owner: string,
    name: string,
    prNumber: number,
    afterCursor: string | null,
    signal?: AbortSignal
  ): Promise<ResolvedReviewThreadsPage | null> {
    const afterClause = afterCursor ? `, after: ${JSON.stringify(afterCursor)}` : '';
    const query = `
      query {
        repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) {
          pullRequest(number: ${prNumber}) {
            reviewThreads(first: 100${afterClause}) {
              pageInfo { hasNextPage endCursor }
              nodes {
                id
                isResolved
                comments(first: 100) {
                  pageInfo { hasNextPage endCursor }
                  nodes { fullDatabaseId }
                }
              }
            }
          }
        }
      }
    `;

    const { stdout } = await this.exec(['api', 'graphql', '-f', `query=${query}`], {
      timeout: GH_TIMEOUT_MS.default,
      maxBuffer: GH_MAX_BUFFER_BYTES.reviewComments,
      signal,
    });
    signal?.throwIfAborted();

    const parsed = parseGhJson(
      resolvedReviewThreadsGraphQLSchema,
      stdout,
      'getResolvedReviewCommentIds'
    );
    return parsed.data.repository?.pullRequest?.reviewThreads ?? null;
  }

  /**
   * Fetch the remaining comment pages of a resolved thread whose comment list
   * was truncated at the first page, adding their ids to resolvedIds.
   */
  private async collectResolvedThreadCommentTail(
    thread: TruncatedResolvedThread,
    resolvedIds: Set<number>,
    logContext: { repo: string; prNumber: number },
    signal?: AbortSignal,
    onIncomplete?: () => void
  ): Promise<void> {
    const MAX_PAGES = 20;
    let afterCursor = thread.afterCursor;

    for (let page = 1; page <= MAX_PAGES; page++) {
      signal?.throwIfAborted();
      if (!afterCursor) {
        onIncomplete?.();
        logger.warn(
          'getResolvedReviewCommentIds: truncated thread comments are missing an end cursor',
          logContext
        );
        return;
      }

      const comments = await this.fetchThreadCommentsPage(thread.threadId, afterCursor, signal);
      if (!comments) {
        onIncomplete?.();
        logger.warn('getResolvedReviewCommentIds: review thread not found while paging comments', {
          ...logContext,
          threadId: thread.threadId,
        });
        return;
      }

      for (const comment of comments.nodes) {
        if (comment.fullDatabaseId !== null) {
          resolvedIds.add(comment.fullDatabaseId);
        }
      }

      if (!comments.pageInfo.hasNextPage) {
        return;
      }
      afterCursor = comments.pageInfo.endCursor;
    }

    onIncomplete?.();
    logger.warn(
      'getResolvedReviewCommentIds: reached MAX_PAGES limit while paging thread comments',
      { ...logContext, threadId: thread.threadId, maxPages: MAX_PAGES }
    );
  }

  private async fetchThreadCommentsPage(
    threadId: string,
    afterCursor: string,
    signal?: AbortSignal
  ): Promise<ReviewThreadCommentsConnection | null> {
    const query = `
      query {
        node(id: ${JSON.stringify(threadId)}) {
          ... on PullRequestReviewThread {
            comments(first: 100, after: ${JSON.stringify(afterCursor)}) {
              pageInfo { hasNextPage endCursor }
              nodes { fullDatabaseId }
            }
          }
        }
      }
    `;

    const { stdout } = await this.exec(['api', 'graphql', '-f', `query=${query}`], {
      timeout: GH_TIMEOUT_MS.default,
      maxBuffer: GH_MAX_BUFFER_BYTES.reviewComments,
      signal,
    });
    signal?.throwIfAborted();

    const parsed = parseGhJson(
      reviewThreadCommentsGraphQLSchema,
      stdout,
      'fetchThreadCommentsPage'
    );
    return parsed.data.node?.comments ?? null;
  }

  /**
   * Add a comment to a PR.
   */
  async addPRComment(repo: string, prNumber: number, body: string): Promise<void> {
    try {
      await this.execMutating(['pr', 'comment', String(prNumber), '--repo', repo, '--body', body], {
        timeout: GH_TIMEOUT_MS.default,
      });
      logger.info('PR comment added successfully', { repo, prNumber });
    } catch (error) {
      const errorType = classifyError(error);
      const errorMessage = getGitHubCLIDiagnostic(error);

      logger.error('Failed to add PR comment via gh CLI', {
        repo,
        prNumber,
        errorType,
        error: errorMessage,
      });

      throw wrapGitHubCLIError('Failed to add PR comment', error);
    }
  }

  /**
   * Add a comment to a GitHub issue.
   */
  async addIssueComment(
    owner: string,
    repo: string,
    issueNumber: number,
    body: string
  ): Promise<void> {
    try {
      await this.execMutating(
        ['issue', 'comment', String(issueNumber), '--repo', `${owner}/${repo}`, '--body', body],
        { timeout: GH_TIMEOUT_MS.default }
      );
      logger.info('Issue comment added successfully', { owner, repo, issueNumber });
    } catch (error) {
      const errorType = classifyError(error);
      const errorMessage = getGitHubCLIDiagnostic(error);

      logger.error('Failed to add issue comment via gh CLI', {
        owner,
        repo,
        issueNumber,
        errorType,
        error: errorMessage,
      });

      throw wrapGitHubCLIError('Failed to add issue comment', error);
    }
  }

  /**
   * Get a single GitHub issue by number.
   */
  async getIssue(owner: string, repo: string, issueNumber: number): Promise<GitHubIssue | null> {
    try {
      const { stdout } = await this.exec(
        [
          'issue',
          'view',
          String(issueNumber),
          '--repo',
          `${owner}/${repo}`,
          '--json',
          'number,title,body,url,state,createdAt,author',
        ],
        { timeout: GH_TIMEOUT_MS.default }
      );

      return parseGhJson(issueSchema, stdout, 'getIssue');
    } catch (error) {
      const errorType = classifyError(error);
      const errorMessage = error instanceof Error ? error.message : String(error);

      logger.error('Failed to get issue via gh CLI', {
        owner,
        repo,
        issueNumber,
        errorType,
        error: errorMessage,
      });

      return null;
    }
  }
}

export type {
  GitHubCLIErrorType,
  GitHubCLIHealthStatus,
  GitHubIssue,
  OpenPullRequest,
  PRInfo,
  ReviewRequestedPR,
};

export const githubCLIService = new GitHubCLIService();
