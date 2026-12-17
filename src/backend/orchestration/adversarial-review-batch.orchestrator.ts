/**
 * Parent-triggered adversarial review of child workspaces: expands a request to
 * the children's open PRs, queues one review per PR, and mails the parent each
 * outcome. Each review is the same one `startAdversarialReview` runs for a
 * single PR. Design: docs/design/child-workspace-adversarial-review.md.
 */

import { randomUUID } from 'node:crypto';
import { ApplicationError } from '@/backend/lib/application-error';
import { toError } from '@/backend/lib/error-utils';
import { createLogger } from '@/backend/services/logger.service';
import type { AdversarialReviewOutcome } from '@/shared/adversarial-review';
import { isOpenPrState } from '@/shared/core';
import type { WorkspaceMailSendMetadata } from '@/shared/workspace-mail';
import { ReviewQueue } from './adversarial-review-queue';
import { getRecentReview, recordReviewOutcome } from './adversarial-review-status';
import type { StartedAdversarialReview } from './adversarial-review.orchestrator';

const logger = createLogger('adversarial-review-batch');

/** Reviews running at once across all parents. Becomes an Admin setting later. */
export const DEFAULT_MAX_CONCURRENT_CHILD_REVIEWS = 3;
const MAX_SUMMARY_CHARS = 600;

export interface ReviewableChild {
  id: string;
  name: string;
  projectName: string;
  prs: Array<{ id: string; url: string; number: number | null; state: string }>;
}

export interface ChildReviewMail extends WorkspaceMailSendMetadata {
  parentWorkspaceId: string;
  source: { id: string; name: string; projectName: string };
  message: string;
}

export interface ChildReviewBatchDependencies {
  findChildren(parentWorkspaceId: string): Promise<ReviewableChild[]>;
  startReview(workspaceId: string, prId: string): Promise<StartedAdversarialReview>;
  sendParentMail(mail: ChildReviewMail): Promise<void>;
  /** The Admin-configured limit, read at each request; falls back to the default. */
  getConcurrencyLimit?(): Promise<number>;
}

export interface ChildReviewBatchInput {
  parentWorkspaceId: string;
  /** Limit the batch to these children. Omit for every child. */
  childWorkspaceIds?: string[];
  /** Limit the batch to these PRs (workspace PR ids from `list_child_workspaces`). */
  prIds?: string[];
}

export type ChildReviewRowStatus = 'queued' | 'already_active' | 'skipped';

export interface ChildReviewRow {
  childWorkspaceId: string;
  childName: string;
  prId: string | null;
  prNumber: number | null;
  prUrl: string | null;
  status: ChildReviewRowStatus;
  /** Why the row was skipped. */
  reason?: string;
  /** 0 when the review starts immediately, otherwise its place in line (1-based). */
  queuePosition?: number;
}

export interface ChildReviewBatchResult {
  rows: ChildReviewRow[];
}

type JobResult =
  | { kind: 'outcome'; outcome: AdversarialReviewOutcome }
  | { kind: 'already_active' }
  | { kind: 'skipped'; message: string };

interface BatchState {
  id: string;
  parentWorkspaceId: string;
  /** One line per PR that was not queued (skipped or already active), for the rollup. */
  notQueued: string[];
  total: number;
  results: Array<{
    child: ReviewableChild;
    prNumber: number | null;
    prUrl: string;
    prId: string;
    result: JobResult;
  }>;
}

export function createChildReviewBatchRunner(
  deps: ChildReviewBatchDependencies,
  limit: number = DEFAULT_MAX_CONCURRENT_CHILD_REVIEWS
) {
  const queue = new ReviewQueue(limit);

  let appliedLimit = limit;

  /** The Admin limit, read at each request. A failed read keeps the last limit applied. */
  async function readLimit(): Promise<number> {
    try {
      const configured = await deps.getConcurrencyLimit?.();
      if (configured && configured >= 1) {
        appliedLimit = configured;
      }
    } catch (error) {
      logger.warn('Could not read the child review concurrency limit; keeping the last one', {
        limit: appliedLimit,
        error: toError(error).message,
      });
    }
    return appliedLimit;
  }

  async function reportJob(batch: BatchState, entry: BatchState['results'][number]) {
    batch.results.push(entry);
    const last = batch.results.length === batch.total;
    if (batch.total > 1) {
      // Quiet, replaceable per-PR progress; the rollup below is what wakes the parent.
      await mailParent(batch, {
        parentWorkspaceId: batch.parentWorkspaceId,
        source: toSource(entry.child),
        subject: `Adversarial review: ${labelOf(entry)}`,
        kind: 'PROGRESS',
        taskKey: `adversarial-review:${entry.prId}`,
        message: describeEntry(entry),
      });
    }
    if (last) {
      await mailParent(batch, {
        parentWorkspaceId: batch.parentWorkspaceId,
        source: toSource(entry.child),
        subject: rollupSubject(batch),
        kind: 'COMPLETION',
        taskKey:
          batch.total === 1
            ? `adversarial-review:${entry.prId}`
            : `adversarial-review-batch:${batch.id}`,
        message: describeRollup(batch),
      });
    }
  }

  /** A failed mail must never stop the next one, so each send has its own guard. */
  async function mailParent(batch: BatchState, mail: ChildReviewMail) {
    try {
      await deps.sendParentMail(mail);
    } catch (error) {
      logger.warn('Failed to mail adversarial review outcome to parent', {
        parentWorkspaceId: batch.parentWorkspaceId,
        error: toError(error).message,
      });
    }
  }

  async function runJob(
    batch: BatchState,
    child: ReviewableChild,
    pr: ReviewableChild['prs'][number]
  ) {
    let result: JobResult;
    try {
      const started = await deps.startReview(child.id, pr.id);
      result =
        started.outcome === null
          ? { kind: 'already_active' }
          : { kind: 'outcome', outcome: await started.outcome };
    } catch (error) {
      result = { kind: 'skipped', message: toError(error).message };
    }
    if (result.kind === 'skipped') {
      recordReviewOutcome(child.id, pr.id, {
        kind: 'failed',
        message: `Not started: ${result.message}`,
      });
    }
    await reportJob(batch, {
      child,
      prId: pr.id,
      prNumber: pr.number,
      prUrl: pr.url,
      result,
    });
  }

  async function run(input: ChildReviewBatchInput): Promise<ChildReviewBatchResult> {
    queue.setLimit(await readLimit());
    const allChildren = await deps.findChildren(input.parentWorkspaceId);
    const children = selectChildren(allChildren, input.childWorkspaceIds);
    const prIds = input.prIds ? new Set(input.prIds) : null;
    if (prIds) {
      const known = new Set(children.flatMap((child) => child.prs.map((pr) => pr.id)));
      const unknown = [...prIds].filter((id) => !known.has(id));
      if (unknown.length > 0) {
        throw new ApplicationError(
          'INVALID_INPUT',
          `Not pull requests of the selected child workspaces: ${unknown.join(', ')}`
        );
      }
    }

    const rows: ChildReviewRow[] = [];
    const jobs: Array<{
      child: ReviewableChild;
      pr: ReviewableChild['prs'][number];
      row: ChildReviewRow;
    }> = [];
    for (const child of children) {
      const prs = prIds ? child.prs.filter((pr) => prIds.has(pr.id)) : child.prs;
      if (prs.length === 0) {
        if (!prIds) {
          rows.push(skippedRow(child, null, 'no pull requests'));
        }
        continue;
      }
      for (const pr of prs) {
        const row = baseRow(child, pr);
        rows.push(row);
        if (!isOpenPrState(pr.state)) {
          Object.assign(row, {
            status: 'skipped',
            reason: `PR is ${pr.state.toLowerCase()}`,
          });
        } else if (queue.has(jobKey(child.id, pr.id))) {
          row.status = 'already_active';
        } else {
          jobs.push({ child, pr, row });
        }
      }
    }

    const batch: BatchState = {
      id: randomUUID(),
      parentWorkspaceId: input.parentWorkspaceId,
      notQueued: rows.filter((row) => !jobs.some((job) => job.row === row)).map(describeNotQueued),
      total: jobs.length,
      results: [],
    };
    for (const { child, pr, row } of jobs) {
      const placement = queue.enqueue({
        key: jobKey(child.id, pr.id),
        group: child.id,
        run: () => runJob(batch, child, pr),
      });
      if (placement.state === 'duplicate') {
        row.status = 'already_active';
        continue;
      }
      row.status = 'queued';
      row.queuePosition = placement.state === 'running' ? 0 : placement.position;
    }
    return { rows };
  }

  return { run, queueState: () => queue.snapshot(), recentReview: getRecentReview };
}

function selectChildren(children: ReviewableChild[], ids: string[] | undefined): ReviewableChild[] {
  if (!ids) {
    return children;
  }
  const byId = new Map(children.map((child) => [child.id, child]));
  const unknown = ids.filter((id) => !byId.has(id));
  if (unknown.length > 0) {
    throw new ApplicationError(
      'INVALID_INPUT',
      `Not child workspaces of this parent: ${unknown.join(', ')}`
    );
  }
  return [...new Set(ids)].flatMap((id) => byId.get(id) ?? []);
}

const jobKey = (childId: string, prId: string) => `${childId}:${prId}`;

const toSource = (child: ReviewableChild) => ({
  id: child.id,
  name: child.name,
  projectName: child.projectName,
});

function baseRow(child: ReviewableChild, pr: ReviewableChild['prs'][number]): ChildReviewRow {
  return {
    childWorkspaceId: child.id,
    childName: child.name,
    prId: pr.id,
    prNumber: pr.number,
    prUrl: pr.url,
    status: 'skipped',
  };
}

function skippedRow(child: ReviewableChild, pr: null, reason: string): ChildReviewRow {
  return {
    childWorkspaceId: child.id,
    childName: child.name,
    prId: pr,
    prNumber: null,
    prUrl: null,
    status: 'skipped',
    reason,
  };
}

function labelOf(entry: BatchState['results'][number]): string {
  return `${entry.child.name} ${entry.prNumber === null ? entry.prUrl : `#${entry.prNumber}`}`;
}

function trim(text: string): string {
  return text.length > MAX_SUMMARY_CHARS ? `${text.slice(0, MAX_SUMMARY_CHARS)}…` : text;
}

function describeEntry(entry: BatchState['results'][number]): string {
  const { result } = entry;
  const head = `${labelOf(entry)} (${entry.prUrl}):`;
  if (result.kind === 'already_active') {
    return `${head} a review was already running; no new review started.`;
  }
  if (result.kind === 'skipped') {
    return `${head} skipped, no review ran. ${result.message}`;
  }
  const { outcome } = result;
  switch (outcome.kind) {
    case 'completed': {
      const counts = `${outcome.blocking} blocking, ${outcome.suggestions} suggestions, ${outcome.nits} nits`;
      const where = outcome.posted
        ? "posted to the PR; the child's agent receives the findings"
        : 'kept in the app only (posting to GitHub is off), so the child does not receive them';
      return `${head} reviewed: ${counts}, ${where}.\nSummary: ${trim(outcome.summary)}`;
    }
    case 'no_output':
      return `${head} FAILED: the reviewer produced no output. Nothing was posted.`;
    case 'unparseable':
      return `${head} FAILED: the reviewer's findings could not be read (${trim(outcome.message)}). Nothing was posted.`;
    case 'failed':
      return `${head} FAILED: ${trim(outcome.message)}`;
    default:
      return head;
  }
}

function describeNotQueued(row: ChildReviewRow): string {
  const label = row.prNumber === null ? '' : ` #${row.prNumber}`;
  return `${row.childName}${label}: ${row.status === 'already_active' ? 'already queued or running' : `skipped, ${row.reason ?? 'not eligible'}`}`;
}

function classify(result: JobResult): 'reviewed' | 'failed' | 'skipped' {
  if (result.kind === 'already_active' || result.kind === 'skipped') {
    return 'skipped';
  }
  return result.outcome.kind === 'completed' ? 'reviewed' : 'failed';
}

function rollupSubject(batch: BatchState): string {
  const tally = { reviewed: 0, failed: 0, skipped: 0 };
  for (const entry of batch.results) {
    tally[classify(entry.result)] += 1;
  }
  const first = batch.results[0];
  if (batch.total === 1 && first) {
    return `Adversarial review ${tally.reviewed ? 'finished' : tally.failed ? 'failed' : 'skipped'}: ${labelOf(first)}`;
  }
  return `Adversarial review batch done: ${tally.reviewed} reviewed, ${tally.failed} failed, ${tally.skipped} skipped`;
}

function describeRollup(batch: BatchState): string {
  const lines = batch.results.map((entry) => `- ${describeEntry(entry).replaceAll('\n', '\n  ')}`);
  return [
    `Adversarial review finished for ${batch.total} pull request${batch.total === 1 ? '' : 's'}.`,
    '',
    ...lines,
    ...(batch.notQueued.length > 0
      ? ['', 'Not reviewed in this batch:', ...batch.notQueued.map((line) => `- ${line}`)]
      : []),
    '',
    'Findings from reviews posted to GitHub reach each child in its own conversation. Do not start another review unless the user asks.',
  ].join('\n');
}
