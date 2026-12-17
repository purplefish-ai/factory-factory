import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearRecentReviewsForTest,
  getRecentReview,
  RECENT_REVIEW_TTL_MS,
  recordReviewOutcome,
} from './adversarial-review-status';

describe('recent review outcomes', () => {
  beforeEach(() => {
    clearRecentReviewsForTest();
  });

  it('remembers the latest outcome per workspace and PR', () => {
    recordReviewOutcome('w', 'p', { kind: 'no_output' }, 1000);
    recordReviewOutcome('w', 'p', { kind: 'failed', message: 'x' }, 2000);
    expect(getRecentReview('w', 'p', 3000)).toEqual({
      outcome: { kind: 'failed', message: 'x' },
      finishedAt: 2000,
    });
    expect(getRecentReview('w', 'other', 3000)).toBeNull();
  });

  it('forgets an outcome after 24 hours', () => {
    recordReviewOutcome('w', 'p', { kind: 'no_output' }, 0);
    expect(getRecentReview('w', 'p', RECENT_REVIEW_TTL_MS)).not.toBeNull();
    expect(getRecentReview('w', 'p', RECENT_REVIEW_TTL_MS + 1)).toBeNull();
  });

  it('keeps the store bounded', () => {
    for (let index = 0; index < 600; index++) {
      recordReviewOutcome('w', `p${index}`, { kind: 'no_output' }, index);
    }
    expect(getRecentReview('w', 'p0', 600)).toBeNull();
    expect(getRecentReview('w', 'p599', 600)).not.toBeNull();
  });
});
