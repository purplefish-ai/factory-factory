import { describe, expect, it } from 'vitest';
import type { WorkspaceRetryAvailability } from '@/shared/workspace-init-retry';
import {
  didWorkspaceBecomeAvailable,
  getInitStatusRefetchInterval,
  getSetupWarningDismissed,
  isSetupScriptFailed,
  withCheckedRetryAvailability,
} from './workspace-init-status';

describe('didWorkspaceBecomeAvailable', () => {
  const observed = (status: string, hasWorktreePath: boolean, workspaceId = 'ws') => ({
    workspaceId,
    status,
    hasWorktreePath,
  });

  it('refreshes when the worktree or READY appears while the page is open', () => {
    expect(
      didWorkspaceBecomeAvailable(
        observed('PROVISIONING', false),
        observed('PROVISIONING', true),
        false
      )
    ).toBe(true);
    expect(
      didWorkspaceBecomeAvailable(observed('PROVISIONING', true), observed('READY', true), true)
    ).toBe(true);
    expect(
      didWorkspaceBecomeAvailable(observed('READY', true), observed('READY', true), true)
    ).toBe(false);
  });

  it('refreshes on the first status only when the detail still lacks its worktree', () => {
    expect(didWorkspaceBecomeAvailable(undefined, observed('READY', true), true)).toBe(false);
    expect(didWorkspaceBecomeAvailable(undefined, observed('READY', true), false)).toBe(true);
    expect(didWorkspaceBecomeAvailable(undefined, observed('PROVISIONING', false), false)).toBe(
      false
    );
  });

  it('treats another workspace’s status as no previous status', () => {
    expect(
      didWorkspaceBecomeAvailable(
        observed('PROVISIONING', false, 'other'),
        observed('READY', true),
        true
      )
    ).toBe(false);
  });
});

type WorkspaceRetryBlockedReason = Extract<
  WorkspaceRetryAvailability,
  { status: 'BLOCKED' }
>['reason'];

describe('getInitStatusRefetchInterval', () => {
  const blocked = (reason: WorkspaceRetryBlockedReason) => ({
    status: 'success',
    data: {
      status: 'FAILED',
      retryAvailability: { status: 'BLOCKED' as const, reason, explanation: '' },
    },
  });

  it.each(['NOT_RETRYABLE', 'RETRY_LIMIT', 'ARCHIVE_INCOMPLETE'] as const)(
    'stops polling a settled status blocked by %s',
    (reason) => {
      expect(getInitStatusRefetchInterval(blocked(reason))).toBe(false);
    }
  );

  it('keeps polling while retry is blocked by work still in progress', () => {
    expect(getInitStatusRefetchInterval(blocked('INITIAL_ACTIVE'))).toBe(1000);
  });
});

describe('isSetupScriptFailed', () => {
  it.each([
    { status: 'FAILED', hasWorktreePath: true, message: null, failed: true },
    { status: 'FAILED', hasWorktreePath: false, message: 'boom', failed: false },
    { status: 'READY', hasWorktreePath: true, message: 'boom', failed: true },
    { status: 'READY', hasWorktreePath: true, message: null, failed: false },
    { status: undefined, hasWorktreePath: false, message: null, failed: false },
  ])('$status with worktree=$hasWorktreePath and message=$message', (testCase) => {
    expect(isSetupScriptFailed(testCase.status, testCase.hasWorktreePath, testCase.message)).toBe(
      testCase.failed
    );
  });
});

describe('withCheckedRetryAvailability', () => {
  it('blocks retry when a refresh failed and leaves a fresh status alone', () => {
    const status = { status: 'READY', retryAvailability: { status: 'AVAILABLE' as const } };
    expect(withCheckedRetryAvailability(status, false)).toBe(status);
    expect(withCheckedRetryAvailability(undefined, true)).toBeUndefined();
    expect(withCheckedRetryAvailability(status, true)?.retryAvailability).toMatchObject({
      status: 'BLOCKED',
      reason: 'AUTHORITY_UNAVAILABLE',
    });
  });
});

describe('getSetupWarningDismissed', () => {
  const base = {
    hasStatus: true,
    initErrorMessage: 'Setup failed',
    dismissible: true,
    dismissedThisVisit: false,
    isRemembered: () => true,
  };

  it('is unknown before the status loads', () => {
    expect(getSetupWarningDismissed({ ...base, hasStatus: false })).toBeNull();
  });

  it('reads the remembered dismissal only for a dismissible error', () => {
    expect(getSetupWarningDismissed(base)).toBe(true);
    expect(getSetupWarningDismissed({ ...base, dismissible: false })).toBe(false);
    expect(getSetupWarningDismissed({ ...base, initErrorMessage: null })).toBe(false);
    expect(getSetupWarningDismissed({ ...base, isRemembered: () => false })).toBe(false);
  });

  it('counts a dismissal in this visit at once', () => {
    expect(
      getSetupWarningDismissed({ ...base, isRemembered: () => false, dismissedThisVisit: true })
    ).toBe(true);
  });
});
