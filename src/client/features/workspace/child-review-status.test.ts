import { describe, expect, it } from 'vitest';
import {
  type ChildReviewState,
  type ChildWorkspaceRow,
  countReviewablePrs,
  describeBatchResult,
  describeReview,
  summarizeReviews,
} from './child-review-status';

const done = (over: Partial<Extract<ChildReviewState, { state: 'done' }>>) =>
  ({
    state: 'done',
    result: 'reviewed',
    finishedAt: new Date().toISOString(),
    blocking: 1,
    suggestions: 2,
    nits: 0,
    posted: true,
    message: null,
    ...over,
  }) as ChildReviewState;

describe('describeReview', () => {
  it('describes running and queued reviews', () => {
    expect(describeReview('#4', { state: 'running' }).text).toBe('#4 reviewing');
    expect(describeReview('#4', { state: 'queued', position: 1 }).text).toBe(
      '#4 queued, 1st in line'
    );
    expect(describeReview('#4', { state: 'queued', position: 11 }).text).toContain('11th');
    expect(describeReview('#4', { state: 'queued', position: 22 }).text).toContain('22nd');
  });

  it('describes a finished review with counts, and says when it stayed in the app', () => {
    const line = describeReview('#4', done({}));
    expect(line.tone).toBe('success');
    expect(line.text).toContain('1 blocking, 2 suggestions, 0 nits');
    expect(describeReview('#4', done({ posted: false })).text).toContain('kept in the app');
  });

  it('shows why a review failed', () => {
    const line = describeReview(
      '#4',
      done({ result: 'failed', message: 'The reviewer produced no output' })
    );
    expect(line.tone).toBe('danger');
    expect(line.text).toContain('review failed');
    expect(line.text).toContain('produced no output');
  });
});

function row(prs: Array<[string, string]>, reviews: Record<string, ChildReviewState> = {}) {
  return {
    prs: prs.map(([id, state]) => ({ id, state, number: 1, url: 'u' })),
    reviews,
  } as unknown as ChildWorkspaceRow;
}

describe('counting and summarizing', () => {
  it('counts open PRs and the children that have them', () => {
    expect(
      countReviewablePrs([
        row([
          ['a', 'OPEN'],
          ['b', 'MERGED'],
        ]),
        row([['c', 'MERGED']]),
        row([['d', 'OPEN']]),
      ])
    ).toEqual({ prs: 2, children: 2 });
  });

  it('tallies running and queued reviews, and says nothing when there are none', () => {
    expect(
      summarizeReviews([
        row([], { a: { state: 'running' }, b: { state: 'queued', position: 1 }, c: done({}) }),
      ])
    ).toBe('reviews: 1 running, 1 queued');
    expect(summarizeReviews([row([], { c: done({}) })])).toBeNull();
  });

  it('summarizes a batch for the toast', () => {
    expect(
      describeBatchResult([
        { status: 'queued' },
        { status: 'queued' },
        { status: 'already_active' },
        { status: 'skipped' },
      ])
    ).toBe('Queued 2 · already queued or running 1 · skipped 1');
  });
});
