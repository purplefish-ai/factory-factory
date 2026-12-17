import { hasAdversarialReviewMarker } from '@/shared/adversarial-review';
import type { GitHubReview } from '@/shared/github-types';
import type { RatchetReviewTriggerMode } from '@prisma-gen/client';
export function isIgnoredReviewAuthor(
  authorLogin: string,
  authenticatedUsername: string | null
): boolean {
  if (!authenticatedUsername) {
    return false;
  }

  return authorLogin === authenticatedUsername;
}

/**
 * Whether a review carries the adversarial-review marker *and* was actually
 * posted by this app's own authenticated GitHub identity. Requiring both
 * matters for two different reasons on the review and conversation filters: it exempts
 * the app's own marker-tagged reviews from the "ignore reviews I authored"
 * filter (otherwise a self-posted adversarial review could never become
 * actionable feedback), and it stops any other GitHub user from spoofing an
 * adversarial review by copying the public marker text into their own review
 * — a spoofed review's author never matches, so it's treated as an ordinary
 * review instead of dispatch-worthy, untrusted-content-bearing feedback.
 */
export function isOwnAdversarialReviewMarker(
  review: { author: GitHubReview['author']; body?: string },
  authenticatedUsername: string | null
): boolean {
  return (
    authenticatedUsername !== null &&
    review.author.login === authenticatedUsername &&
    hasAdversarialReviewMarker(review.body)
  );
}

function parseSubmittedAtMs(submittedAt: string | null | undefined): number | null {
  if (!submittedAt) {
    return null;
  }

  const timestamp = Date.parse(submittedAt);
  return Number.isFinite(timestamp) ? timestamp : null;
}

type Approval = { chronologicalOrder?: number; submittedAtMs: number | null };

function getApprovedReviewsByAuthor(reviews: GitHubReview[]) {
  const approvedReviewsByAuthor = new Map<string, Approval[]>();

  reviews.forEach((review) => {
    if (review.author.isUnknown || review.state?.toUpperCase() !== 'APPROVED') {
      return;
    }

    const approvedReviews = approvedReviewsByAuthor.get(review.author.login) ?? [];
    approvedReviews.push({
      chronologicalOrder: review.chronologicalOrder,
      submittedAtMs: parseSubmittedAtMs(review.submittedAt),
    });
    approvedReviewsByAuthor.set(review.author.login, approvedReviews);
  });

  return approvedReviewsByAuthor;
}

function wasReviewSupersededByApproval(
  review: GitHubReview,
  approvedReviewsByAuthor: Map<string, Approval[]>
): boolean {
  if (review.author.isUnknown) {
    return false;
  }
  const submittedAtMs = parseSubmittedAtMs(review.submittedAt);
  const approvedReviews = approvedReviewsByAuthor.get(review.author.login) ?? [];

  return approvedReviews.some((approval) => {
    if (
      submittedAtMs !== null &&
      approval.submittedAtMs !== null &&
      approval.submittedAtMs !== submittedAtMs
    ) {
      return approval.submittedAtMs > submittedAtMs;
    }

    // Only explicit API chronology can disambiguate ties or missing times.
    return (
      review.chronologicalOrder !== undefined &&
      approval.chronologicalOrder !== undefined &&
      approval.chronologicalOrder > review.chronologicalOrder
    );
  });
}

export function selectActionableReviews(
  reviews: GitHubReview[],
  authenticatedUsername: string | null,
  reviewTriggerMode: RatchetReviewTriggerMode
) {
  const approvals = getApprovedReviewsByAuthor(reviews);
  return reviews.filter((review) => {
    const marker = isOwnAdversarialReviewMarker(review, authenticatedUsername);
    return (
      (!isIgnoredReviewAuthor(review.author.login, authenticatedUsername) || marker) &&
      !wasReviewSupersededByApproval(review, approvals) &&
      (review.state === 'CHANGES_REQUESTED' ||
        (review.state === 'COMMENTED' &&
          (reviewTriggerMode === 'ALL_REVIEW_FEEDBACK' || marker))) &&
      !!review.body?.trim()
    );
  });
}
