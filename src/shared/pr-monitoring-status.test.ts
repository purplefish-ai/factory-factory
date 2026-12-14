import { expect, it } from 'vitest';
import { PR_DELIVERY_BLOCKED_PAUSE_REASON } from './pr-monitoring';
import {
  deriveWorkspaceStatusReason,
  type WorkspaceStatusReasonInput,
} from './workspace-status-reason';

const base: WorkspaceStatusReasonInput = {
  lifecycle: 'READY',
  hasHadSessions: true,
  isWorking: false,
  isSessionStarting: false,
  pendingRequestType: null,
  flowPhase: 'RATCHET_FIXING',
  ciObservation: 'CHECKS_FAILED',
  prState: 'OPEN',
  prCiStatus: 'FAILURE',
  ratchetState: 'CI_FAILED',
  ratchetEnabled: true,
  hasMergeConflict: false,
  dispatchStalled: false,
  hasBackgroundProcesses: false,
};
it('reports a queued update as waiting until the recipient is actually working', () => {
  expect(
    deriveWorkspaceStatusReason({
      ...base,
      prMonitoring: {
        deliveryMode: 'MAIN',
        enabled: true,
        recipientSessionId: 'main',
        bindingRevision: 1,
        pauseReason: null,
        pendingEventCount: 1,
      },
    })
  ).toMatchObject({ code: 'PR_UPDATE_QUEUED', tone: 'waiting' });
  expect(deriveWorkspaceStatusReason({ ...base, isWorking: true })).toMatchObject({
    code: 'AGENT_WORKING',
    tone: 'working',
  });
});
it.each([false, true])(
  'keeps pending CI automated after a deliberate stop with no queued event (dispatchStalled=%s)',
  (dispatchStalled) => {
    expect(
      deriveWorkspaceStatusReason({
        ...base,
        flowPhase: 'CI_WAIT',
        ciObservation: 'CHECKS_PENDING',
        prCiStatus: 'PENDING',
        ratchetState: 'CI_RUNNING',
        dispatchStalled,
        prMonitoring: {
          deliveryMode: 'MAIN',
          enabled: true,
          recipientSessionId: 'main',
          bindingRevision: 1,
          pauseReason: 'USER_STOPPED',
          pendingEventCount: 0,
        },
      })
    ).toMatchObject({ code: 'WAITING_FOR_CI', needsUser: false });
  }
);

it('reports a stopped recipient and an absent recipient without promising work', () => {
  expect(
    deriveWorkspaceStatusReason({
      ...base,
      prMonitoring: {
        deliveryMode: 'MAIN',
        enabled: true,
        recipientSessionId: 'main',
        bindingRevision: 1,
        pauseReason: 'USER_STOPPED',
        pendingEventCount: 1,
      },
    })
  ).toMatchObject({ code: 'PR_UPDATES_PAUSED', needsUser: true });
  expect(
    deriveWorkspaceStatusReason({
      ...base,
      prMonitoring: {
        deliveryMode: 'MAIN',
        enabled: true,
        recipientSessionId: null,
        bindingRevision: 1,
        pauseReason: null,
        pendingEventCount: 1,
      },
    })
  ).toMatchObject({ code: 'PR_RECIPIENT_REQUIRED', needsUser: true });
});

it('does not require a main recipient when dedicated updates are queued', () => {
  expect(
    deriveWorkspaceStatusReason({
      ...base,
      prMonitoring: {
        deliveryMode: 'DEDICATED',
        enabled: true,
        recipientSessionId: null,
        bindingRevision: 1,
        pauseReason: null,
        pendingEventCount: 1,
      },
    })
  ).toMatchObject({ code: 'PR_UPDATE_QUEUED', tone: 'waiting' });
});

it('reports a blocked delivery as needing attention rather than a resumable pause', () => {
  expect(
    deriveWorkspaceStatusReason({
      ...base,
      prMonitoring: {
        deliveryMode: 'MAIN',
        enabled: true,
        recipientSessionId: 'main',
        bindingRevision: 1,
        pauseReason: PR_DELIVERY_BLOCKED_PAUSE_REASON,
        pendingEventCount: 2,
      },
    })
  ).toMatchObject({ code: 'PR_DELIVERY_ERROR', tone: 'danger', needsUser: true });
});
