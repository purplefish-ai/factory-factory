import { describe, expect, it } from 'vitest';
import { kanbanColumnForStatusReason } from './kanban-column-projection';
import {
  deriveWorkspaceStatusReason,
  type WorkspaceStatusReasonInput,
} from './workspace-status-reason';

function makeInput(
  overrides: Partial<WorkspaceStatusReasonInput> = {}
): WorkspaceStatusReasonInput {
  return {
    lifecycle: 'READY',
    hasHadSessions: true,
    isWorking: false,
    pendingRequestType: null,
    flowPhase: 'NO_PR',
    ciObservation: 'CHECKS_UNKNOWN',
    prState: 'NONE',
    prCiStatus: 'UNKNOWN',
    ratchetState: 'IDLE',
    isSessionStarting: false,
    hasMergeConflict: false,
    ratchetEnabled: false,
    dispatchStalled: false,
    hasBackgroundProcesses: false,
    ...overrides,
  };
}

describe('deriveWorkspaceStatusReason', () => {
  it('keeps a working or starting agent ahead of a queued setup rerun', () => {
    expect(
      deriveWorkspaceStatusReason(makeInput({ initQueuePosition: 1, isWorking: true }))
    ).toMatchObject({ code: 'AGENT_WORKING' });
    expect(
      deriveWorkspaceStatusReason(makeInput({ initQueuePosition: 1, isSessionStarting: true }))
    ).toMatchObject({ code: 'STARTING_SESSION' });
  });

  it.each([
    {
      lifecycle: 'NEW',
      initQueuePosition: 0,
      code: 'WAITING_FOR_SETUP',
      label: 'Waiting to set up (next)',
    },
    {
      lifecycle: 'NEW',
      initQueuePosition: 3,
      code: 'WAITING_FOR_SETUP',
      label: 'Waiting to set up (3 ahead)',
    },
    {
      lifecycle: 'NEW',
      initQueuePosition: null,
      code: 'SETTING_UP',
      label: 'Setting up workspace',
    },
    {
      lifecycle: 'NEW',
      initQueuePosition: undefined,
      code: 'SETTING_UP',
      label: 'Setting up workspace',
    },
    {
      lifecycle: 'PROVISIONING',
      initQueuePosition: null,
      code: 'SETTING_UP',
      label: 'Setting up workspace',
    },
    // A retry can wait for its slot after it has left NEW.
    {
      lifecycle: 'PROVISIONING',
      initQueuePosition: 2,
      code: 'WAITING_FOR_SETUP',
      label: 'Waiting to set up (2 ahead)',
    },
    {
      lifecycle: 'READY',
      initQueuePosition: 0,
      code: 'WAITING_FOR_SETUP',
      label: 'Waiting to set up (next)',
    },
  ] as const)(
    'reports $lifecycle with queue position $initQueuePosition as $code',
    ({ lifecycle, initQueuePosition, code, label }) => {
      expect(
        deriveWorkspaceStatusReason(
          makeInput({ lifecycle, initQueuePosition, hasHadSessions: false })
        )
      ).toEqual({
        code,
        label,
        tone: code === 'WAITING_FOR_SETUP' ? 'neutral' : 'working',
        needsUser: false,
      });
    }
  );
  it('prioritizes pending user action', () => {
    expect(
      deriveWorkspaceStatusReason(makeInput({ pendingRequestType: 'permission_request' }))
    ).toMatchObject({
      code: 'NEEDS_PERMISSION',
      label: 'Needs permission',
      needsUser: true,
    });
  });

  it('names every kind of pending request', () => {
    expect(
      deriveWorkspaceStatusReason(makeInput({ pendingRequestType: 'plan_approval' }))
    ).toMatchObject({ code: 'NEEDS_PLAN_APPROVAL', needsUser: true });
    expect(
      deriveWorkspaceStatusReason(makeInput({ pendingRequestType: 'user_question' }))
    ).toMatchObject({ code: 'NEEDS_ANSWER', needsUser: true });
  });

  it('lets an active retry outrank a session runtime error', () => {
    expect(
      deriveWorkspaceStatusReason(
        makeInput({ hasSessionRuntimeError: true, isWorking: true, flowPhase: 'CI_WAIT' })
      )
    ).toMatchObject({ code: 'AGENT_WORKING', needsUser: false });
  });

  it('reports each lifecycle state that outranks PR flow', () => {
    expect(deriveWorkspaceStatusReason(makeInput({ lifecycle: 'NEW' }))).toMatchObject({
      code: 'SETTING_UP',
    });
    expect(deriveWorkspaceStatusReason(makeInput({ lifecycle: 'FAILED' }))).toMatchObject({
      code: 'SETUP_FAILED',
      needsUser: true,
    });
    expect(deriveWorkspaceStatusReason(makeInput({ lifecycle: 'ARCHIVING' }))).toMatchObject({
      code: 'ARCHIVING',
    });
    expect(deriveWorkspaceStatusReason(makeInput({ lifecycle: 'ARCHIVED' }))).toMatchObject({
      code: 'ARCHIVED',
    });
  });

  it('reports terminal pull requests', () => {
    expect(deriveWorkspaceStatusReason(makeInput({ prState: 'MERGED' }))).toMatchObject({
      code: 'MERGED',
    });
    expect(deriveWorkspaceStatusReason(makeInput({ ratchetState: 'MERGED' }))).toMatchObject({
      code: 'MERGED',
    });
    expect(deriveWorkspaceStatusReason(makeInput({ flowPhase: 'MERGED' }))).toMatchObject({
      code: 'MERGED',
    });
    expect(deriveWorkspaceStatusReason(makeInput({ prState: 'CLOSED' }))).toMatchObject({
      code: 'PR_CLOSED',
      tone: 'danger',
    });
    // Terminal PR tones match the PR state chips: merged is purple, closed red.
    expect(deriveWorkspaceStatusReason(makeInput({ prState: 'MERGED' }))).toMatchObject({
      tone: 'merged',
    });
  });

  it('reports an unverified pull request as being checked', () => {
    expect(
      deriveWorkspaceStatusReason(
        makeInput({ flowPhase: 'RATCHET_VERIFY', prState: 'OPEN', ratchetEnabled: true })
      )
    ).toMatchObject({ code: 'CHECKING_PR', tone: 'waiting', needsUser: false });
  });

  it.each([true, false])('needs no action at rest with hasHadSessions=%s', (hasHadSessions) => {
    expect(deriveWorkspaceStatusReason(makeInput({ hasHadSessions }))).toEqual({
      code: 'IDLE',
      label: 'No action needed',
      tone: 'neutral',
      needsUser: false,
    });
  });

  it('ignores monitoring preferences left behind without a PR', () => {
    const prMonitoring = {
      enabled: true,
      deliveryMode: 'MAIN',
      recipientSessionId: null,
      bindingRevision: 0,
      pauseReason: null,
      pendingEventCount: 0,
    } as const;
    expect(deriveWorkspaceStatusReason(makeInput({ prMonitoring })).code).toBe('IDLE');
  });

  it('requires a labeled user action for every visible waiting reason', () => {
    for (const overrides of [
      { pendingRequestType: 'user_question' },
      { pendingRequestType: 'permission_request' },
      { pendingRequestType: 'plan_approval' },
      { hasSessionRuntimeError: true },
      { lifecycle: 'FAILED' },
      { lifecycle: 'FAILED', archiveIncomplete: true },
      { flowPhase: 'READY', hasMergeConflict: true },
      { flowPhase: 'READY', ciObservation: 'CHECKS_PASSED' },
      { flowPhase: 'READY', ciObservation: 'CHECKS_FAILED' },
      { flowPhase: 'RATCHET_FIXING' },
    ] as const) {
      const result = deriveWorkspaceStatusReason(makeInput(overrides));
      expect(kanbanColumnForStatusReason(result.code)).toBe('WAITING');
      expect(result.needsUser).toBe(true);
      expect(result.label.trim()).not.toBe('');
    }
  });

  it('explains PR automation states', () => {
    expect(deriveWorkspaceStatusReason(makeInput({ flowPhase: 'CI_WAIT' })).label).toBe(
      'Waiting for CI'
    );
    expect(
      deriveWorkspaceStatusReason(
        makeInput({ flowPhase: 'RATCHET_FIXING', ratchetState: 'REVIEW_PENDING' })
      ).label
    ).toBe('Address review feedback');
  });

  it('shows active agent work before passive PR state', () => {
    expect(
      deriveWorkspaceStatusReason(
        makeInput({
          isWorking: true,
          flowPhase: 'CI_WAIT',
        })
      )
    ).toMatchObject({
      code: 'AGENT_WORKING',
      label: 'Agent working',
    });
  });

  it('reports a spawning session as starting rather than idle', () => {
    expect(deriveWorkspaceStatusReason(makeInput({ isSessionStarting: true }))).toMatchObject({
      code: 'STARTING_SESSION',
      label: 'Starting session',
      tone: 'working',
      needsUser: false,
    });
  });

  it('lets a pending request outrank a starting session', () => {
    expect(
      deriveWorkspaceStatusReason(
        makeInput({ isSessionStarting: true, pendingRequestType: 'permission_request' })
      )
    ).toMatchObject({ code: 'NEEDS_PERMISSION' });
  });

  it('lets provisioning outrank a starting session', () => {
    expect(
      deriveWorkspaceStatusReason(makeInput({ isSessionStarting: true, lifecycle: 'PROVISIONING' }))
    ).toMatchObject({ code: 'SETTING_UP' });
  });

  it('reports a conflict needing input when the ratchet is enabled but idle', () => {
    expect(
      deriveWorkspaceStatusReason(
        makeInput({
          hasMergeConflict: true,
          ratchetEnabled: true,
          ratchetState: 'MERGE_CONFLICT',
          flowPhase: 'RATCHET_VERIFY',
          prState: 'OPEN',
        })
      )
    ).toMatchObject({ code: 'MERGE_CONFLICT', tone: 'attention', needsUser: true });
  });

  it('reports a conflicted PR as needing a human when the ratchet is off', () => {
    expect(
      deriveWorkspaceStatusReason(
        makeInput({
          hasMergeConflict: true,
          ratchetEnabled: false,
          flowPhase: 'READY',
          ciObservation: 'CHECKS_PASSED',
          prState: 'OPEN',
        })
      )
    ).toMatchObject({ code: 'MERGE_CONFLICT', tone: 'attention', needsUser: true });
  });

  it('does not let stale PR facts speak for a workspace with no pull request', () => {
    // hasMergeConflict and dispatchStalled are cached facts about a PR. A
    // workspace whose PR went away while one was set must still report its idle
    // reason, not "Merge conflict" or "Auto-fix stalled".
    expect(
      deriveWorkspaceStatusReason(
        makeInput({ flowPhase: 'NO_PR', hasMergeConflict: true, prState: 'NONE' })
      )
    ).toMatchObject({ code: 'IDLE' });

    expect(
      deriveWorkspaceStatusReason(
        makeInput({
          flowPhase: 'NO_PR',
          ratchetEnabled: true,
          dispatchStalled: true,
          prState: 'NONE',
          hasHadSessions: false,
        })
      )
    ).toMatchObject({ code: 'IDLE' });
  });

  it('reports a stalled auto-fix ahead of the fixing states', () => {
    expect(
      deriveWorkspaceStatusReason(
        makeInput({
          ratchetEnabled: true,
          dispatchStalled: true,
          ratchetState: 'CI_FAILED',
          flowPhase: 'RATCHET_FIXING',
          prState: 'OPEN',
        })
      )
    ).toMatchObject({ code: 'PR_DELIVERY_ERROR', tone: 'danger', needsUser: true });
  });

  // A merged PR used to outrank a pending request, which put a card in Done
  // while its agent was still waiting on the user.
  it.each(['permission_request', 'plan_approval', 'user_question'] as const)(
    'lets a pending %s outrank a merged or closed PR',
    (pendingRequestType) => {
      for (const prState of ['MERGED', 'CLOSED'] as const) {
        for (const hasBackgroundProcesses of [false, true]) {
          expect(
            deriveWorkspaceStatusReason(
              makeInput({ prState, pendingRequestType, hasBackgroundProcesses })
            )
          ).toMatchObject({ needsUser: true, tone: 'attention' });
        }
      }
    }
  );

  it.each([
    ['MERGED', 'MERGED'],
    ['CLOSED', 'PR_CLOSED'],
    ['NONE', 'IDLE'],
  ] as const)('does not promote a live server alone with PR %s', (prState, code) => {
    expect(
      deriveWorkspaceStatusReason(makeInput({ prState, hasBackgroundProcesses: true }))
    ).toMatchObject({ code, needsUser: false });
  });

  it('ignores background processes before a PR is merged or closed', () => {
    expect(deriveWorkspaceStatusReason(makeInput({ hasBackgroundProcesses: true }))).toMatchObject({
      code: 'IDLE',
    });
    expect(
      deriveWorkspaceStatusReason(
        makeInput({
          prState: 'OPEN',
          flowPhase: 'READY',
          ciObservation: 'CHECKS_PASSED',
          hasBackgroundProcesses: true,
        })
      )
    ).toMatchObject({ code: 'READY_TO_MERGE' });
  });

  it('lets a working agent outrank background processes on a merged PR', () => {
    expect(
      deriveWorkspaceStatusReason(
        makeInput({ prState: 'MERGED', isWorking: true, hasBackgroundProcesses: true })
      )
    ).toMatchObject({ code: 'AGENT_WORKING' });
  });

  it('lets a setup failure outrank a merged PR and stale request', () => {
    expect(
      deriveWorkspaceStatusReason(
        makeInput({ prState: 'MERGED', lifecycle: 'FAILED', pendingRequestType: 'user_question' })
      )
    ).toMatchObject({ code: 'SETUP_FAILED' });
  });

  it('reports a failed turn even after merge', () => {
    expect(
      deriveWorkspaceStatusReason(makeInput({ prState: 'MERGED', hasSessionRuntimeError: true }))
    ).toMatchObject({ code: 'SESSION_ERROR' });
  });

  it('lets archiving outrank a merged PR', () => {
    expect(
      deriveWorkspaceStatusReason(makeInput({ lifecycle: 'ARCHIVING', prState: 'MERGED' }))
    ).toMatchObject({ code: 'ARCHIVING' });
  });

  it('reports an incomplete archive instead of a setup failure', () => {
    expect(
      deriveWorkspaceStatusReason(makeInput({ lifecycle: 'FAILED', archiveIncomplete: true }))
    ).toEqual({
      code: 'ARCHIVE_INCOMPLETE',
      label: 'Finish archiving workspace',
      tone: 'danger',
      needsUser: true,
    });
  });

  it('lets an incomplete archive outrank a merged PR, a pending request and a session error', () => {
    expect(
      deriveWorkspaceStatusReason(
        makeInput({
          lifecycle: 'FAILED',
          archiveIncomplete: true,
          prState: 'MERGED',
          flowPhase: 'MERGED',
          pendingRequestType: 'permission_request',
          hasSessionRuntimeError: true,
        })
      )
    ).toMatchObject({ code: 'ARCHIVE_INCOMPLETE' });
  });

  it('ignores the archive-incomplete flag outside FAILED', () => {
    expect(
      deriveWorkspaceStatusReason(makeInput({ lifecycle: 'READY', archiveIncomplete: true }))
    ).toMatchObject({ code: 'IDLE' });
    expect(
      deriveWorkspaceStatusReason(makeInput({ lifecycle: 'ARCHIVING', archiveIncomplete: true }))
    ).toMatchObject({ code: 'ARCHIVING' });
  });

  it('marks a reviewable pull request as needing the user', () => {
    expect(
      deriveWorkspaceStatusReason(
        makeInput({ flowPhase: 'READY', ciObservation: 'CHECKS_PASSED', prState: 'OPEN' })
      )
    ).toMatchObject({ code: 'READY_TO_MERGE', needsUser: true });

    expect(
      deriveWorkspaceStatusReason(
        makeInput({ flowPhase: 'READY', ciObservation: 'CHECKS_FAILED', prState: 'OPEN' })
      )
    ).toMatchObject({ code: 'PR_NEEDS_ATTENTION', needsUser: true });
  });
});

it.each([
  [{}, 'TURN_ACTION'],
  [{ isWorking: true }, 'AGENT_WORKING'],
  [{ pendingRequestType: 'user_question', isWorking: true }, 'NEEDS_ANSWER'],
  [{ isSessionStarting: true }, 'STARTING_SESSION'],
  [{ pendingRequestType: 'permission_request' }, 'NEEDS_PERMISSION'],
  [{ hasSessionRuntimeError: true }, 'SESSION_ERROR'],
  [{ prState: 'MERGED' }, 'TURN_ACTION'],
  [{ prState: 'CLOSED' }, 'TURN_ACTION'],
  [{ flowPhase: 'CI_WAIT' }, 'TURN_ACTION'],
  [{ flowPhase: 'RATCHET_VERIFY' }, 'TURN_ACTION'],
  [{ onlyBackgroundWork: true, isWorking: true }, 'TURN_ACTION'],
  [{ onlyBackgroundWork: true, isWorking: true, isSessionStarting: true }, 'STARTING_SESSION'],
  [{ onlyBackgroundWork: true, isWorking: true, prState: 'MERGED' }, 'TURN_ACTION'],
  [{ onlyBackgroundWork: true, isWorking: true, hasSessionRuntimeError: true }, 'SESSION_ERROR'],
  [{ onlyBackgroundWork: true, isWorking: true, inferredAction: null }, 'AGENT_WORKING'],
  [
    { onlyBackgroundWork: true, isWorking: true, inferredAction: null, prState: 'MERGED' },
    'AGENT_WORKING',
  ],
  [
    {
      onlyBackgroundWork: true,
      isWorking: true,
      flowPhase: 'READY',
      ciObservation: 'CHECKS_PASSED',
    },
    'READY_TO_MERGE',
  ],
  [{ inferredAction: '  ' }, 'IDLE'],
] as const)('prioritizes actions over background activity %o', (overrides, code) => {
  const reason = deriveWorkspaceStatusReason(
    makeInput({ inferredAction: 'Choose a region', ...overrides })
  );
  expect(reason.code).toBe(code);
  if (code === 'TURN_ACTION') {
    expect(reason).toMatchObject({ needsUser: true, label: 'Choose a region' });
  }
});

describe('an answer while the agent keeps watching', () => {
  const watching = {
    isWorking: true,
    onlyBackgroundWork: true,
    reply: 'Watching CI on PR #3588 before merge queue',
    answersAwaitBackgroundWork: true,
    flowPhase: 'CI_WAIT',
    prState: 'OPEN',
  } as const;

  it('stays in Working with the answer as its label', () => {
    expect(deriveWorkspaceStatusReason(makeInput(watching))).toEqual({
      code: 'AGENT_WORKING',
      label: 'Watching CI on PR #3588 before merge queue',
      tone: 'working',
      needsUser: false,
    });
    expect(
      deriveWorkspaceStatusReason(makeInput({ ...watching, reply: 'Answer ready' }))
    ).toMatchObject({ code: 'AGENT_WORKING', label: 'Background work in progress' });
  });

  it('keeps the passive CI wait after the background work ends', () => {
    expect(deriveWorkspaceStatusReason(makeInput({ ...watching, isWorking: false }))).toMatchObject(
      { code: 'WAITING_FOR_CI', needsUser: false }
    );
  });

  it.each([
    ['REVIEW_REQUIRED', 'WAITING_FOR_REVIEW', false],
    ['CHANGES_REQUESTED', 'PR_NEEDS_ATTENTION', true],
    ['APPROVED', 'READY_TO_MERGE', true],
  ] as const)('respects %s even without PR automation', (reviewState, code, needsUser) => {
    expect(
      deriveWorkspaceStatusReason(
        makeInput({
          flowPhase: 'READY',
          ciObservation: 'CHECKS_PASSED',
          prState: 'OPEN',
          prs: [{ state: 'OPEN', reviewState }],
          reply: 'Report ready',
        })
      )
    ).toMatchObject({ code, needsUser });
  });

  it('keeps an outstanding decision ahead of a review wait', () => {
    expect(
      deriveWorkspaceStatusReason(
        makeInput({
          ...watching,
          flowPhase: 'READY',
          prs: [{ state: 'OPEN', reviewState: 'REVIEW_REQUIRED' }],
          inferredAction: 'Choose a region',
        })
      )
    ).toMatchObject({ code: 'TURN_ACTION', needsUser: true });
  });

  it('defers a delegated merge that is ready to the agent and still finishes after the merge', () => {
    const ready = { ...watching, delegatedMerge: true, flowPhase: 'READY' } as const;
    expect(
      deriveWorkspaceStatusReason(makeInput({ ...ready, ciObservation: 'CHECKS_PASSED' }))
    ).toMatchObject({ code: 'AGENT_WORKING', needsUser: false });
    expect(
      deriveWorkspaceStatusReason(makeInput({ ...ready, flowPhase: 'MERGED', prState: 'MERGED' }))
    ).toMatchObject({ code: 'MERGED' });
  });

  it('does not count a foreground turn or a session without background-only work', () => {
    expect(
      deriveWorkspaceStatusReason(makeInput({ ...watching, onlyBackgroundWork: false }))
    ).toMatchObject({ code: 'AGENT_WORKING', label: 'Agent working' });
    expect(deriveWorkspaceStatusReason(makeInput({ ...watching, isWorking: false }))).toMatchObject(
      { code: 'WAITING_FOR_CI' }
    );
  });

  it.each([
    [{ flowPhase: 'READY', ciObservation: 'CHECKS_FAILED' }],
    [{ flowPhase: 'RATCHET_FIXING', ratchetState: 'REVIEW_PENDING' }],
    [{ flowPhase: 'READY', ciObservation: 'CHECKS_PASSED' }],
    [{ flowPhase: 'READY' }],
    [{ flowPhase: 'READY', hasMergeConflict: true }],
  ] as const)('leaves PR steps the agent can take to the agent %o', (overrides) => {
    expect(deriveWorkspaceStatusReason(makeInput({ ...watching, ...overrides }))).toMatchObject({
      code: 'AGENT_WORKING',
      needsUser: false,
    });
  });

  it.each([
    [
      {
        prMonitoring: {
          enabled: true,
          deliveryMode: 'MAIN',
          recipientSessionId: null,
          bindingRevision: 0,
          pauseReason: null,
          pendingEventCount: 0,
        },
      },
      'PR_RECIPIENT_REQUIRED',
    ],
    [{ ratchetEnabled: true, dispatchStalled: true }, 'PR_DELIVERY_ERROR'],
    [{ pendingRequestType: 'user_question' }, 'NEEDS_ANSWER'],
    [{ hasSessionRuntimeError: true }, 'SESSION_ERROR'],
  ] as const)('still surfaces what only the user can fix %o', (overrides, code) => {
    expect(
      deriveWorkspaceStatusReason(
        makeInput({ ...watching, ...(overrides as Partial<WorkspaceStatusReasonInput>) })
      )
    ).toMatchObject({ code, needsUser: true });
  });
});

describe('unmerged changes at rest', () => {
  const uncommitted = { total: 2, hasUncommitted: true };
  const committed = { total: 3, hasUncommitted: false };
  const clean = { total: 0, hasUncommitted: false };

  it('keeps finished work without a pull request out of Done', () => {
    expect(deriveWorkspaceStatusReason(makeInput({ gitStats: uncommitted }))).toEqual({
      code: 'UNMERGED_CHANGES',
      label: 'Review uncommitted changes',
      tone: 'attention',
      needsUser: true,
    });
    expect(deriveWorkspaceStatusReason(makeInput({ gitStats: committed }))).toEqual({
      code: 'UNMERGED_CHANGES',
      label: 'Review changes without a PR',
      tone: 'attention',
      needsUser: true,
    });
    // Untracked files alone leave the tracked diff empty.
    expect(
      deriveWorkspaceStatusReason(makeInput({ gitStats: { total: 0, hasUncommitted: true } }))
    ).toMatchObject({ code: 'UNMERGED_CHANGES', label: 'Review uncommitted changes' });
  });

  it('after a follow-up dismissed a merged PR, counts only uncommitted edits', () => {
    // A squash merge leaves the branch's commits absent from the base branch.
    expect(
      deriveWorkspaceStatusReason(makeInput({ gitStats: committed, hasPrHistory: true }))
    ).toMatchObject({ code: 'IDLE' });
    expect(
      deriveWorkspaceStatusReason(makeInput({ gitStats: uncommitted, hasPrHistory: true }))
    ).toMatchObject({ code: 'UNMERGED_CHANGES', label: 'Review uncommitted changes' });
  });

  it.each([
    ['no changes', { gitStats: clean }],
    ['unknown stats', { gitStats: null }],
    ['absent stats', {}],
    ['a fresh workspace', { gitStats: clean, hasHadSessions: false }],
  ] as const)('stays Done with %s', (_name, overrides) => {
    expect(deriveWorkspaceStatusReason(makeInput(overrides))).toMatchObject({
      code: 'IDLE',
      needsUser: false,
    });
  });

  it.each([
    [{ prState: 'MERGED' }, 'MERGED'],
    [{ prState: 'CLOSED' }, 'PR_CLOSED'],
    [{ flowPhase: 'CI_WAIT', prState: 'OPEN' }, 'WAITING_FOR_CI'],
    [{ flowPhase: 'RATCHET_VERIFY', prState: 'OPEN', ratchetEnabled: true }, 'CHECKING_PR'],
    [{ flowPhase: 'READY', prState: 'OPEN' }, 'READY_FOR_REVIEW'],
  ] as const)('leaves a pull request to speak for its branch %o', (overrides, code) => {
    expect(
      deriveWorkspaceStatusReason(makeInput({ gitStats: uncommitted, ...overrides })).code
    ).toBe(code);
  });

  it.each([
    [{ isWorking: true }, 'AGENT_WORKING'],
    [{ isSessionStarting: true }, 'STARTING_SESSION'],
    [{ onlyBackgroundWork: true, isWorking: true }, 'AGENT_WORKING'],
    [{ pendingRequestType: 'user_question' }, 'NEEDS_ANSWER'],
    [{ hasSessionRuntimeError: true }, 'SESSION_ERROR'],
    [{ inferredAction: 'Open a pull request?' }, 'TURN_ACTION'],
    [{ lifecycle: 'ARCHIVING' }, 'ARCHIVING'],
    [{ lifecycle: 'FAILED' }, 'SETUP_FAILED'],
  ] as const)('lets work in progress and more specific requests win %o', (overrides, code) => {
    expect(
      deriveWorkspaceStatusReason(makeInput({ gitStats: uncommitted, ...overrides })).code
    ).toBe(code);
  });
});
