import { expect, it } from 'vitest';
import { ADVERSARIAL_REVIEW_MARKER } from '@/shared/adversarial-review';
import type { GitHubReview } from '@/shared/github-types';
import { selectActionableReviews } from './pr-actionable-review';

const request: GitHubReview = {
  id: 'request',
  author: { login: 'reviewer' },
  state: 'CHANGES_REQUESTED',
  submittedAt: '2026-07-01T00:00:00Z',
  body: 'fix this',
};
const comment: GitHubReview = { ...request, id: 'comment', state: 'COMMENTED' };
const approval: GitHubReview = {
  ...request,
  id: 'approval',
  state: 'APPROVED',
  submittedAt: '2026-07-02T00:00:00Z',
};

it('accepts only substantive feedback allowed by the configured mode or an authenticated review marker', () => {
  const ownMarker = {
    ...comment,
    id: 'marker',
    author: { login: 'me' },
    body: ADVERSARIAL_REVIEW_MARKER,
  };
  const spoof = { ...comment, id: 'spoof', body: ADVERSARIAL_REVIEW_MARKER };
  const reviews = [
    request,
    comment,
    ownMarker,
    spoof,
    { ...comment, body: '  ' },
    { ...request, author: { login: 'me' } },
    { ...request, body: undefined },
  ];
  expect(selectActionableReviews(reviews, 'me', 'CHANGES_REQUESTED')).toEqual([request, ownMarker]);
  expect(selectActionableReviews(reviews, 'me', 'ALL_REVIEW_FEEDBACK')).toEqual([
    request,
    comment,
    ownMarker,
    spoof,
  ]);
});

it('supersedes earlier requests and comments from the approving reviewer regardless of response order', () => {
  const later = { ...request, id: 'later', submittedAt: '2026-07-03T00:00:00Z' };
  const other = { ...request, id: 'other', author: { login: 'other' } };
  const reviews = [later, approval, request, comment, other];
  expect(selectActionableReviews(reviews, 'me', 'ALL_REVIEW_FEEDBACK')).toEqual([later, other]);
});

it.each([null, 'invalid', approval.submittedAt])(
  'requires explicit ordering for an ambiguous submission time (%s)',
  (submittedAt) => {
    const earlier = { ...request, submittedAt, chronologicalOrder: 1 };
    const unordered = { ...request, submittedAt };
    const later = { ...request, submittedAt, chronologicalOrder: 3 };
    expect(
      selectActionableReviews(
        [earlier, unordered, later, { ...approval, chronologicalOrder: 2 }],
        'me',
        'CHANGES_REQUESTED'
      )
    ).toEqual([unordered, later]);
  }
);

it('never infers a common identity for unknown reviewers', () => {
  const author = { login: 'unknown', isUnknown: true };
  const feedback = { ...request, author };
  expect(
    selectActionableReviews([feedback, { ...approval, author }], 'me', 'CHANGES_REQUESTED')
  ).toEqual([feedback]);
});
