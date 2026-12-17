import { expect, it } from 'vitest';
import { deriveWorkspaceFlowState } from './workspace-flow-state';
import { deriveWorkspacePRSummary } from './workspace-pr-summary';

it('uses the aggregate PR observation instead of stale legacy merged fields', () => {
  const summary = deriveWorkspacePRSummary(
    [
      {
        id: 'open-pr',
        url: 'https://github.com/o/r/pull/2',
        number: 2,
        title: null,
        headRefName: null,
        baseRefName: null,
        state: 'OPEN',
        ciStatus: 'PENDING',
        reviewState: null,
        hasMergeConflict: false,
        syncedAt: null,
      },
    ],
    true
  );
  expect(
    deriveWorkspaceFlowState({
      prSummary: summary,
      prUrl: null,
      prState: 'MERGED',
      prCiStatus: 'SUCCESS',
      ratchetState: 'MERGED',
      ratchetEnabled: true,
    })
  ).toMatchObject({
    phase: 'CI_WAIT',
    ciObservation: 'CHECKS_PENDING',
    shouldAnimateRatchetButton: true,
  });
});

it.each([
  ['OPEN', 'PENDING', false, 'IDLE', 'CI_WAIT', 'CHECKS_PENDING', false],
  ['OPEN', 'PENDING', true, 'CI_RUNNING', 'CI_WAIT', 'CHECKS_PENDING', true],
  ['OPEN', 'UNKNOWN', true, 'IDLE', 'CI_WAIT', 'NOT_FETCHED', true],
  ['OPEN', 'SUCCESS', true, 'IDLE', 'RATCHET_VERIFY', 'CHECKS_PASSED', false],
  ['OPEN', 'SUCCESS', true, 'READY', 'READY', 'CHECKS_PASSED', false],
  ['OPEN', 'FAILURE', false, 'CI_FAILED', 'READY', 'CHECKS_FAILED', false],
  ['OPEN', 'FAILURE', true, 'CI_FAILED', 'RATCHET_FIXING', 'CHECKS_FAILED', false],
  ['OPEN', 'SUCCESS', true, 'REVIEW_PENDING', 'RATCHET_FIXING', 'CHECKS_PASSED', false],
  ['MERGED', 'SUCCESS', true, 'MERGED', 'MERGED', 'CHECKS_PASSED', false],
  ['CLOSED', 'PENDING', true, 'CI_RUNNING', 'NO_PR', 'CHECKS_PENDING', false],
] as const)(
  '%s PR with CI %s, ratchet enabled=%s and state %s yields %s',
  (
    prState,
    prCiStatus,
    ratchetEnabled,
    ratchetState,
    phase,
    ciObservation,
    shouldAnimateRatchetButton
  ) => {
    expect(
      deriveWorkspaceFlowState({
        prUrl: 'https://github.com/o/r/pull/1',
        prState,
        prCiStatus,
        ratchetEnabled,
        ratchetState,
      })
    ).toEqual({ phase, ciObservation, shouldAnimateRatchetButton });
  }
);
