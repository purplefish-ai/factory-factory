/**
 * Adversarial Review: an on-demand critique of a workspace's open PR using a
 * different provider/model than the one that built it, configured once in
 * Admin. Read-only — it never edits the worktree. Why it posts a COMMENT
 * review with an authenticated marker:
 * docs/decisions/2026-09-30-adversarial-reviews-comment-with-an-authenticated-marker.md.
 */

import { ApplicationError } from '@/backend/lib/application-error';
import { toError } from '@/backend/lib/error-utils';
import { buildAdversarialReviewDispatchPrompt } from '@/backend/prompts/adversarial-review-dispatch';
import {
  type AdversarialReviewComment,
  type AdversarialReviewFindings,
  parseAdversarialReviewFindings,
} from '@/backend/prompts/adversarial-review-findings.schema';
import { configService } from '@/backend/services/config.service';
import {
  createReviewComment,
  getPRDescription,
  getPRHeadCommitSha,
  githubCLIService,
  ReviewSubmissionError,
  submitCodeReview,
} from '@/backend/services/github';
import { createLogger } from '@/backend/services/logger.service';
import {
  sessionDataService,
  sessionDomainService,
  sessionLifecycleService,
  sessionService,
} from '@/backend/services/session';
import { userSettingsService } from '@/backend/services/settings';
import { workspaceDataService } from '@/backend/services/workspace';
import {
  type AdversarialReviewOutcome,
  ADVERSARIAL_REVIEW_MARKER,
  ADVERSARIAL_REVIEW_WORKFLOW,
  hasAdversarialReviewMarker,
} from '@/shared/adversarial-review';
import { isOpenPrState, SessionStatus } from '@/shared/core';
import { prepareReviewCheckout } from './adversarial-review-checkout-context';
import { buildDiffLineIndex } from './adversarial-review-diff-line-index';
import { recordReviewOutcome } from './adversarial-review-status';

const logger = createLogger('adversarial-review');

export interface TriggerAdversarialReviewResult {
  status: 'started' | 'already_active';
  sessionId: string;
}

export interface StartedAdversarialReview extends TriggerAdversarialReviewResult {
  /** Resolves when the review turn ends; null when an existing review was already active. */
  outcome: Promise<AdversarialReviewOutcome> | null;
}

// Per-PR acquisition lock: without it, two concurrent triggers can
// both observe "no active session" before either has created one, starting
// duplicate reviewers. A second call for the same PR instead awaits
// the first call's own in-flight result rather than repeating its checks.
const inFlightTriggers = new Map<string, Promise<StartedAdversarialReview>>();

export async function triggerAdversarialReview(
  workspaceId: string,
  prId?: string
): Promise<TriggerAdversarialReviewResult> {
  const { status, sessionId } = await startAdversarialReview(workspaceId, prId);
  return { status, sessionId };
}

/** Like `triggerAdversarialReview`, but also returns the review turn's eventual outcome. */
export async function startAdversarialReview(
  workspaceId: string,
  prId?: string
): Promise<StartedAdversarialReview> {
  const prState = await workspaceDataService.findPRState(workspaceId, prId);
  const key = `${workspaceId}:${prState?.prId ?? prId ?? 'missing'}`;
  const existingTrigger = inFlightTriggers.get(key);
  if (existingTrigger !== undefined) {
    return existingTrigger;
  }

  const trigger = triggerAdversarialReviewLocked(workspaceId, prState).finally(() => {
    inFlightTriggers.delete(key);
  });
  inFlightTriggers.set(key, trigger);
  return trigger;
}

async function triggerAdversarialReviewLocked(
  workspaceId: string,
  prState: Awaited<ReturnType<typeof workspaceDataService.findPRState>>
): Promise<StartedAdversarialReview> {
  const fixerContext = await workspaceDataService.findFixerContext(workspaceId);

  if (!fixerContext) {
    throw new ApplicationError('NOT_FOUND', `Workspace not found: ${workspaceId}`);
  }
  const { worktreePath } = fixerContext;
  if (!worktreePath) {
    throw new ApplicationError('PRECONDITION_FAILED', 'Workspace is not ready yet (no worktree)');
  }
  if (!(prState?.prUrl && prState.prNumber && isOpenPrState(prState.prState))) {
    throw new ApplicationError(
      'PRECONDITION_FAILED',
      'Workspace has no open pull request to review'
    );
  }

  const existing = await findActiveAdversarialReviewSession(workspaceId, prState.prId);
  if (existing) {
    return { status: 'already_active', sessionId: existing.id, outcome: null };
  }

  const prInfo = githubCLIService.extractPRInfo(prState.prUrl);
  if (!prInfo) {
    throw new ApplicationError('PRECONDITION_FAILED', `Could not parse PR URL: ${prState.prUrl}`);
  }
  const repo = `${prInfo.owner}/${prInfo.repo}`;

  const settings = await userSettingsService.get();
  const provider = settings.reviewerSessionProvider;
  // Explicit fallbacks (matching the Admin UI's own placeholders), not
  // `undefined` — an unset reviewer model must not silently inherit whatever
  // the general chat-default model happens to be configured as.
  const model =
    provider === 'CLAUDE'
      ? (settings.reviewerClaudeModel ?? 'sonnet')
      : (settings.reviewerCodexModel ?? 'default');
  const providerLabel = provider === 'CLAUDE' ? 'Claude' : 'Codex';

  const creation = await sessionDataService.createAgentSessionWithinWorkspaceLimit({
    workspaceId,
    workspacePrId: prState.prId,
    name: `Adversarial Review (${providerLabel})`,
    workflow: ADVERSARIAL_REVIEW_WORKFLOW,
    selectClaudeAccount: false,
    provider,
    model,
    maxSessions: configService.getMaxSessionsPerWorkspace(),
  });
  if (creation.outcome === 'limit_reached') {
    throw new ApplicationError(
      'PRECONDITION_FAILED',
      'Workspace session limit reached; close a session before reviewing'
    );
  }
  const session = creation.session;

  // `plan` mode structurally blocks write tools (not just the permission
  // preset, which non-interactive sessions can't be prompted to approve
  // anyway) — see session-lifecycle-external-ports.ts for the matching
  // permission-preset side of this. An empty initial prompt prevents the
  // startup default ("Continue with the task.") from running a turn before
  // the review prompt below is the first thing the model sees.
  await sessionLifecycleService.startSession(session.id, {
    initialPrompt: '',
    startupModePreset: 'plan',
  });

  // Fire-and-forget: the caller gets the session id back immediately so the
  // client can switch to it and watch it work; the review turn itself can
  // take minutes, far longer than an HTTP request should block for.
  const outcome = runAdversarialReviewTurn({
    sessionId: session.id,
    worktreePath,
    prId: prState.prId,
    repo,
    prUrl: prState.prUrl,
    prNumber: prState.prNumber,
    postReviewToGitHub: settings.postReviewToGitHub,
  }).catch((error): AdversarialReviewOutcome => {
    logger.error('Adversarial review turn failed', toError(error), {
      workspaceId,
      sessionId: session.id,
    });
    // The self-review fallback posts the summary before any inline comment, so
    // an aggregate failure can leave part of the review on the PR.
    const partial = error instanceof AggregateError ? ' (part of the review may be on the PR)' : '';
    return { kind: 'failed', message: `${toError(error).message}${partial}` };
  });

  return {
    status: 'started',
    sessionId: session.id,
    outcome: remember(outcome, workspaceId, prState.prId),
  };
}

async function findActiveAdversarialReviewSession(
  workspaceId: string,
  prId: string
): Promise<{ id: string } | null> {
  const sessions = await sessionDataService.findAgentSessionsByWorkspaceId(workspaceId);
  // Only RUNNING has a live reviewer: stopping a session persists IDLE, so a
  // finished review is IDLE too. Creation races are covered by the trigger lock.
  return (
    sessions.find(
      (session) =>
        session.workflow === ADVERSARIAL_REVIEW_WORKFLOW &&
        session.workspacePrId === prId &&
        session.status === SessionStatus.RUNNING
    ) ?? null
  );
}

interface RunAdversarialReviewTurnParams {
  sessionId: string;
  worktreePath: string;
  prId: string;
  repo: string;
  prUrl: string;
  prNumber: number;
  postReviewToGitHub: boolean;
}

const PR_SNAPSHOT_ATTEMPTS = 3;

/**
 * Read the PR bracketed by head lookups. The reviewer reads, and comments are
 * anchored to, the head SHA, so it must be the commit the diff describes; a
 * push between independent reads would otherwise mismatch them.
 */
async function readPRSnapshot(repo: string, prNumber: number) {
  for (let attempt = 0; attempt < PR_SNAPSHOT_ATTEMPTS; attempt++) {
    const headSha = await getPRHeadCommitSha(repo, prNumber);
    const [diff, fullDetails, description, authenticatedUsername] = await Promise.all([
      githubCLIService.getPRDiff(repo, prNumber),
      githubCLIService.getPRFullDetails(repo, prNumber),
      getPRDescription(repo, prNumber),
      githubCLIService.getAuthenticatedUsername(),
    ]);
    if ((await getPRHeadCommitSha(repo, prNumber)) === headSha) {
      return { diff, headSha, fullDetails, description, authenticatedUsername };
    }
  }
  throw new Error(`PR #${prNumber} head kept changing while its diff was being read`);
}

async function runAdversarialReviewTurn(
  params: RunAdversarialReviewTurnParams
): Promise<AdversarialReviewOutcome> {
  const { sessionId, worktreePath, prId, repo, prUrl, prNumber, postReviewToGitHub } = params;
  let cleanupCheckout: () => Promise<void> = () => Promise.resolve();

  try {
    const { diff, headSha, fullDetails, description, authenticatedUsername } = await readPRSnapshot(
      repo,
      prNumber
    );

    const checkout = await prepareReviewCheckout({
      worktreePath,
      repo,
      prNumber,
      prId,
      headSha,
      headRefName: fullDetails.headRefName,
    });
    cleanupCheckout = checkout.cleanup;
    logger.info('Adversarial review code context', {
      sessionId,
      prNumber,
      context: checkout.context.kind,
    });

    const prompt = buildAdversarialReviewDispatchPrompt({
      prUrl,
      prNumber,
      prDescription: description,
      prDiff: diff,
      existingReviewCommentsSummary: summarizeExistingActivity(fullDetails, authenticatedUsername),
      checkoutContext: checkout.context,
    });

    await sessionService.sendSessionMessage(sessionId, prompt, [
      {
        origin: 'SYSTEM',
        sourceRef: `adversarial-review-${sessionId}`,
        text: 'adversarial review',
      },
    ]);

    const finalMessage = getLastAssistantMessageText(sessionId);
    if (!finalMessage) {
      logger.warn('Adversarial review session produced no assistant message', { sessionId });
      return { kind: 'no_output' };
    }

    let findings: AdversarialReviewFindings;
    try {
      findings = parseAdversarialReviewFindings(finalMessage);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn('Failed to parse adversarial review findings', { sessionId, error: message });
      return { kind: 'unparseable', message };
    }

    if (postReviewToGitHub) {
      await postFindingsToGitHub(repo, prNumber, diff, headSha, findings);
    }
    return summarizeFindings(findings, postReviewToGitHub);
  } finally {
    await cleanupCheckout();
    // A one-off review turn: retire the session once it's done so a later
    // trigger starts a fresh review instead of finding this one "already
    // active" forever.
    await sessionLifecycleService.stopSession(sessionId).catch((error) => {
      logger.warn('Failed to stop adversarial review session after its turn', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
}

/** Records the outcome for the parent's status view without changing what callers see. */
function remember(
  outcome: Promise<AdversarialReviewOutcome>,
  workspaceId: string,
  prId: string
): Promise<AdversarialReviewOutcome> {
  return outcome.then((result) => {
    recordReviewOutcome(workspaceId, prId, result);
    return result;
  });
}

function summarizeFindings(
  findings: AdversarialReviewFindings,
  posted: boolean
): AdversarialReviewOutcome {
  const count = (severity: AdversarialReviewComment['severity']) =>
    findings.comments.filter((comment) => comment.severity === severity).length;
  return {
    kind: 'completed',
    posted,
    blocking: count('blocking'),
    suggestions: count('suggestion'),
    nits: count('nit'),
    summary: findings.summary,
  };
}

// Other automated review tools' verdicts are noise here, not signal: an
// unrelated bot saying "no issues" must not read as independent confirmation
// the PR is clean, so it's excluded from the "don't repeat this" context.
// Our own prior marker-tagged reviews are real findings (or a real prior
// clean pass) worth not repeating, so they're kept even if posted under a
// bot-suffixed identity — but only when that review actually came from our
// own authenticated `gh` identity, since the marker text itself is public
// and any other bot could copy it to get its "no issues" verdict treated as
// ours.
export function summarizeExistingActivity(
  fullDetails: {
    reviews: Array<{ author: { login: string }; state?: string; body?: string }>;
  },
  authenticatedUsername: string | null
): string {
  return fullDetails.reviews
    .filter(
      (review) =>
        (hasAdversarialReviewMarker(review.body) &&
          review.author.login === authenticatedUsername) ||
        !review.author.login.endsWith('[bot]')
    )
    .filter((review) => (review.body?.trim().length ?? 0) > 0)
    .map(
      (review) => `Review by ${review.author.login} (${review.state ?? 'UNKNOWN'}): ${review.body}`
    )
    .join('\n\n');
}

/** Read durable session history for the review transcript. */
function getLastAssistantMessageText(sessionId: string): string {
  const transcript = sessionDomainService.getTranscriptSnapshot(sessionId);
  for (let i = transcript.length - 1; i >= 0; i--) {
    const entry = transcript[i];
    if (entry?.message?.type !== 'assistant') {
      continue;
    }
    const content = entry.message.message?.content;
    if (typeof content === 'string') {
      return content;
    }
    if (Array.isArray(content)) {
      return content
        .filter(
          (block) =>
            typeof block === 'object' && block !== null && 'type' in block && block.type === 'text'
        )
        .map((block) => ('text' in block && typeof block.text === 'string' ? block.text : ''))
        .join('');
    }
    return '';
  }
  return '';
}

async function postFindingsToGitHub(
  repo: string,
  prNumber: number,
  diff: string,
  headSha: string,
  findings: AdversarialReviewFindings
): Promise<void> {
  const diffIndex = buildDiffLineIndex(diff);
  const validComments: AdversarialReviewComment[] = [];
  const droppedComments: AdversarialReviewComment[] = [];

  for (const comment of findings.comments) {
    if (diffIndex.has(comment.path, comment.side, comment.line)) {
      validComments.push(comment);
    } else {
      droppedComments.push(comment);
    }
  }

  if (droppedComments.length > 0) {
    logger.warn('Dropped adversarial review comments outside the diff', {
      repo,
      prNumber,
      droppedCount: droppedComments.length,
    });
  }

  const body = buildReviewBody(findings.summary, droppedComments);

  try {
    await submitCodeReview(repo, prNumber, {
      commitId: headSha,
      body,
      comments: validComments.map((comment) => ({
        path: comment.path,
        line: comment.line,
        side: comment.side,
        body: formatCommentBody(comment),
      })),
    });
    return;
  } catch (error) {
    // Only a confirmed self-review rejection is safe to retry through the
    // fallback endpoints — any other failure (auth, rate limit, timeout) may
    // have still landed the review server-side, so falling back blind risks
    // posting duplicate comments.
    if (!(error instanceof ReviewSubmissionError && error.isSelfReviewRejection)) {
      throw error;
    }
    logger.warn('submitCodeReview rejected as self-review; falling back to individual comments', {
      repo,
      prNumber,
      error: error.message,
    });
  }

  // Fallback for when the review-object endpoint rejects this app's `gh`
  // identity for reviewing its own PR: post the same content through
  // endpoints with no such self-review restriction, anchored to the same
  // commit the diff (and therefore the findings' line numbers) was read at.
  // Ratchet ignores ordinary self-authored inline comments. Publish the full
  // findings in its authenticated marker summary before any inline post can
  // fail, so summary-only and cross-file findings still reach the fixer.
  const inlineFindings = validComments.map(
    (comment) =>
      `### ${comment.path}:${comment.line} (${comment.side})\n\n${formatCommentBody(comment)}`
  );
  const postingErrors: unknown[] = [];
  try {
    await githubCLIService.addPRComment(repo, prNumber, [body, ...inlineFindings].join('\n\n'));
  } catch (error) {
    postingErrors.push(error);
  }
  for (const comment of validComments) {
    try {
      await createReviewComment(repo, prNumber, {
        commitId: headSha,
        path: comment.path,
        line: comment.line,
        side: comment.side,
        body: formatCommentBody(comment),
      });
    } catch (error) {
      postingErrors.push(error);
    }
  }
  if (postingErrors.length > 0) {
    const failureDetails = postingErrors.map((error) => toError(error).message).join('; ');
    throw new AggregateError(
      postingErrors,
      `Failed to post some adversarial review findings: ${failureDetails}`
    );
  }
}

function formatCommentBody(comment: AdversarialReviewComment): string {
  const severityLabel =
    comment.severity === 'blocking'
      ? '🔴 Blocking'
      : comment.severity === 'suggestion'
        ? '🟡 Suggestion'
        : '⚪ Nit';
  return `${severityLabel}\n\n${comment.body}`;
}

function buildReviewBody(summary: string, droppedComments: AdversarialReviewComment[]): string {
  const parts = [ADVERSARIAL_REVIEW_MARKER, '', '## Adversarial Review', '', summary];
  if (droppedComments.length > 0) {
    parts.push('', '### Additional notes (outside this diff)', '');
    for (const comment of droppedComments) {
      parts.push(`- **${comment.path}** (not part of this diff): ${comment.body}`);
    }
  }
  return parts.join('\n');
}
