import type { AdversarialReviewOutcome, RecentReview } from '@/shared/adversarial-review';

/** How long a finished review can stay visible, unless the entry cap below evicts it first. */
export const RECENT_REVIEW_TTL_MS = 24 * 60 * 60 * 1000;
/** Oldest entries are evicted beyond this, so a busy period can shorten the 24 hours. */
const MAX_RECENT_REVIEWS = 500;

const recent = new Map<string, RecentReview>();

const keyOf = (workspaceId: string, prId: string) => `${workspaceId}:${prId}`;

/** Remembers how a review ended, in memory only, like the queue. */
export function recordReviewOutcome(
  workspaceId: string,
  prId: string,
  outcome: AdversarialReviewOutcome,
  now: number = Date.now()
): void {
  recent.delete(keyOf(workspaceId, prId));
  recent.set(keyOf(workspaceId, prId), { outcome, finishedAt: now });
  for (const [key, entry] of recent) {
    if (recent.size <= MAX_RECENT_REVIEWS && now - entry.finishedAt <= RECENT_REVIEW_TTL_MS) {
      break;
    }
    recent.delete(key);
  }
}

export function getRecentReview(
  workspaceId: string,
  prId: string,
  now: number = Date.now()
): RecentReview | null {
  const entry = recent.get(keyOf(workspaceId, prId));
  if (!entry) {
    return null;
  }
  if (now - entry.finishedAt > RECENT_REVIEW_TTL_MS) {
    recent.delete(keyOf(workspaceId, prId));
    return null;
  }
  return entry;
}

export function clearRecentReviewsForTest(): void {
  recent.clear();
}
