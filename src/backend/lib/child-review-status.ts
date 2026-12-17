import {
  ADVERSARIAL_REVIEW_WORKFLOW,
  type AdversarialReviewOutcome,
  type RecentReview,
} from '@/shared/adversarial-review';
import { SessionStatus } from '@/shared/core';

/** What a parent sees for one PR's adversarial review. */
export type ChildReviewStatus =
  | { state: 'queued'; position: number }
  | { state: 'running' }
  | {
      state: 'done';
      result: 'reviewed' | 'failed';
      /** ISO time the review ended. */
      finishedAt: string;
      blocking: number;
      suggestions: number;
      nits: number;
      posted: boolean;
      /** Why it failed, when it did. */
      message: string | null;
    };

export type QueueState = ReadonlyMap<
  string,
  { state: 'running' } | { state: 'queued'; position: number }
>;

interface ReviewSession {
  workflow?: string | null;
  status: SessionStatus;
  workspacePrId?: string | null;
  createdAt?: Date | string | number;
}

function describeFailure(
  outcome: Exclude<AdversarialReviewOutcome, { kind: 'completed' }>
): string {
  switch (outcome.kind) {
    case 'no_output':
      return 'The reviewer produced no output';
    case 'unparseable':
      return `The findings could not be read: ${outcome.message}`;
    default:
      return outcome.message;
  }
}

/**
 * Review status per PR for one child: a review session running now, else the
 * queue, else a recent outcome. The queue is keyed `<childId>:<prId>`.
 */
export function buildChildReviewStatuses(
  child: { id: string; prs: Array<{ id: string }>; agentSessions: ReviewSession[] },
  queue: QueueState,
  getRecent: (workspaceId: string, prId: string) => RecentReview | null
): Record<string, ChildReviewStatus> {
  // PR id -> when its live-looking review session was created.
  const runningSince = new Map<string, number | null>();
  for (const session of child.agentSessions) {
    if (
      session.workflow === ADVERSARIAL_REVIEW_WORKFLOW &&
      session.status === SessionStatus.RUNNING &&
      session.workspacePrId
    ) {
      runningSince.set(
        session.workspacePrId,
        session.createdAt === undefined ? null : new Date(session.createdAt).getTime()
      );
    }
  }
  const statuses: Record<string, ChildReviewStatus> = {};
  for (const pr of child.prs) {
    const queued = queue.get(`${child.id}:${pr.id}`);
    const entry = getRecent(child.id, pr.id);
    const since = runningSince.get(pr.id);
    // A session still marked RUNNING after its outcome was recorded is stale
    // (stopping it failed), not a live reviewer: the outcome is the news.
    const sessionIsLive =
      since !== undefined && !(entry && since !== null && entry.finishedAt >= since);
    if (sessionIsLive || queued?.state === 'running') {
      statuses[pr.id] = { state: 'running' };
      continue;
    }
    if (queued?.state === 'queued') {
      statuses[pr.id] = { state: 'queued', position: queued.position };
      continue;
    }
    if (!entry) {
      continue;
    }
    const { outcome } = entry;
    const finishedAt = new Date(entry.finishedAt).toISOString();
    statuses[pr.id] =
      outcome.kind === 'completed'
        ? {
            state: 'done',
            result: 'reviewed',
            finishedAt,
            blocking: outcome.blocking,
            suggestions: outcome.suggestions,
            nits: outcome.nits,
            posted: outcome.posted,
            message: null,
          }
        : {
            state: 'done',
            result: 'failed',
            finishedAt,
            blocking: 0,
            suggestions: 0,
            nits: 0,
            posted: false,
            message: describeFailure(outcome),
          };
  }
  return statuses;
}

/** The child agent's state, from facts about its non-review sessions alone. */
export function describeChildAgent(facts: { isWorking: boolean; needsUser: boolean }): {
  label: string;
  isWorking: boolean;
  needsUser: boolean;
} {
  return {
    label: facts.needsUser ? 'Waiting for you' : facts.isWorking ? 'Working' : 'Idle',
    ...facts,
  };
}
