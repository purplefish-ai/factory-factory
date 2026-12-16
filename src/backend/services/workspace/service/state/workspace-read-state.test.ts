import { afterEach, describe, expect, it } from 'vitest';
import { assembleWorkspaceDerivedState } from '@/backend/lib/workspace-derived-state';
import { WorkspaceSnapshotStore } from '@/backend/services/workspace/service/snapshot/workspace-snapshot-store.service';
import { deriveWorkspaceSidebarStatus } from '@/shared/core';
import type { SessionSummary } from '@/shared/session-runtime';
import { formatArchiveIncompleteMessage } from '@/shared/workspace-archive-incomplete';
import { deriveWorkspaceFlowState } from '@/shared/workspace-flow-state';
import { deriveWorkspacePRSummary } from '@/shared/workspace-pr-summary';
import {
  deriveLastActivityAt,
  toWorkspaceDerivedStateInput,
  type WorkspaceDerivedStateSource,
} from './workspace-read-state';

const raw: WorkspaceDerivedStateSource = {
  status: 'READY',
  prUrl: null,
  prState: 'NONE',
  prCiStatus: 'UNKNOWN',
  ratchetState: 'IDLE',
  ratchetEnabled: false,
  hasHadSessions: true,
  hasMergeConflict: false,
  runScriptStatus: 'IDLE',
  gitStats: null,
};
const flowState = {
  phase: 'NO_PR',
  ciObservation: 'NOT_FETCHED',
  shouldAnimateRatchetButton: false,
} as const;
const idle: SessionSummary = {
  sessionId: 'session',
  name: null,
  workflow: null,
  model: null,
  persistedStatus: 'RUNNING',
  runtimePhase: 'idle',
  processState: 'alive',
  activity: 'IDLE',
  updatedAt: '2026-01-01T00:00:00.000Z',
  lastExit: null,
};

const stores: WorkspaceSnapshotStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) {
    store.clear();
  }
});

describe('deriveLastActivityAt', () => {
  it('selects the latest agent or terminal timestamp and ignores invalid dates', () => {
    expect(
      deriveLastActivityAt({
        agentSessions: [{ updatedAt: new Date('invalid') }, { updatedAt: new Date('2026-01-02') }],
        terminalSessions: [{ updatedAt: new Date('2026-01-03') }],
      })
    ).toBe('2026-01-03T00:00:00.000Z');
    expect(
      deriveLastActivityAt({
        agentSessions: [{ updatedAt: new Date('2026-01-04') }],
        terminalSessions: [{ updatedAt: new Date('2026-01-03') }],
      })
    ).toBe('2026-01-04T00:00:00.000Z');
  });

  it.each([
    {},
    { agentSessions: null, terminalSessions: [] },
    {
      agentSessions: [{ updatedAt: new Date('invalid') }],
    },
  ])('returns null without a valid session timestamp: %j', (input) => {
    expect(deriveLastActivityAt(input)).toBeNull();
  });
});

describe('toWorkspaceDerivedStateInput', () => {
  it('preserves absent PR projections and explicit nulls', () => {
    const input = toWorkspaceDerivedStateInput(raw, {
      sessionSummaries: [],
      sessionIsWorking: false,
      pendingRequestType: null,
      flowState,
    });
    expect(input).toMatchObject({
      lifecycle: 'READY',
      prUrl: null,
      pendingRequestType: null,
      prSummary: undefined,
      prMonitoring: undefined,
      dispatchStalled: false,
      hasSessionRuntimeError: false,
      isSessionStarting: false,
    });
  });

  it.each([
    { session: { ...idle, runtimePhase: 'starting' as const }, reason: 'STARTING_SESSION' },
    {
      session: { ...idle, runtimePhase: 'error' as const, errorMessage: 'crashed' },
      reason: 'SESSION_ERROR',
    },
  ])('retains runtime predicate precedence for $reason', ({ session, reason }) => {
    const input = toWorkspaceDerivedStateInput(raw, {
      sessionSummaries: [session],
      sessionIsWorking: false,
      pendingRequestType: null,
      flowState,
    });
    expect(
      assembleWorkspaceDerivedState(input, {
        deriveSidebarStatus: deriveWorkspaceSidebarStatus,
      }).statusReason.code
    ).toBe(reason);
  });

  it('retains pending requests ahead of runtime errors', () => {
    const input = toWorkspaceDerivedStateInput(raw, {
      sessionSummaries: [{ ...idle, runtimePhase: 'error', errorMessage: 'crashed' }],
      sessionIsWorking: false,
      pendingRequestType: 'permission_request',
      flowState,
    });
    expect(
      assembleWorkspaceDerivedState(input, {
        deriveSidebarStatus: deriveWorkspaceSidebarStatus,
      }).statusReason.code
    ).toBe('NEEDS_PERMISSION');
  });

  it('preserves supplied PR projections and paused monitoring', () => {
    const prSummary = {
      totalCount: 1,
      openCount: 1,
      hasNonterminal: true,
      state: 'OPEN',
      ciStatus: 'FAILURE',
      hasMergeConflict: true,
      ratchetState: 'IDLE',
    } as const;
    const prMonitoring = {
      enabled: true,
      deliveryMode: 'MAIN',
      recipientSessionId: 'session',
      bindingRevision: 2,
      pauseReason: 'DELIVERY_FAILED',
      pendingEventCount: 1,
    } as const;
    const input = toWorkspaceDerivedStateInput(
      {
        ...raw,
        prSummary,
        prMonitoring,
        prState: 'OPEN',
        ratchetEnabled: true,
        hasMergeConflict: true,
      },
      {
        sessionSummaries: [],
        sessionIsWorking: false,
        pendingRequestType: null,
        flowState: {
          phase: 'READY',
          ciObservation: 'CHECKS_FAILED',
          shouldAnimateRatchetButton: true,
        },
      }
    );
    expect(input).toMatchObject({ prSummary, prMonitoring, dispatchStalled: true });
    expect(
      assembleWorkspaceDerivedState(input, {
        deriveSidebarStatus: deriveWorkspaceSidebarStatus,
      })
    ).toMatchObject({
      isWorking: false,
      ratchetButtonAnimated: true,
      statusReason: { code: 'PR_DELIVERY_ERROR' },
    });
  });

  it('derives an incomplete archive from the FAILED row flag, not any FAILED message', () => {
    const derive = (initErrorMessage: string | null | undefined, archiveIncomplete = false) => {
      const source = { ...raw, status: 'FAILED' as const, archiveIncomplete, initErrorMessage };
      return assembleWorkspaceDerivedState(
        toWorkspaceDerivedStateInput(source, {
          sessionSummaries: [],
          sessionIsWorking: false,
          pendingRequestType: null,
          flowState,
        }),
        { deriveSidebarStatus: deriveWorkspaceSidebarStatus }
      );
    };
    expect(derive(formatArchiveIncompleteMessage('worktree is locked'), true)).toMatchObject({
      kanbanColumn: 'WAITING',
      statusReason: { code: 'ARCHIVE_INCOMPLETE', label: 'Finish archiving workspace' },
    });
    expect(derive('Setup script exited with code 1').statusReason.code).toBe('SETUP_FAILED');
    expect(derive('Archive incomplete: setup command failed').statusReason.code).toBe(
      'SETUP_FAILED'
    );
    expect(derive(null).statusReason.code).toBe('SETUP_FAILED');
    expect(derive(undefined).statusReason.code).toBe('SETUP_FAILED');
  });

  it('re-derives an incomplete archive in the store when the FAILED checkpoint arrives', () => {
    const store = new WorkspaceSnapshotStore();
    stores.push(store);
    store.configure({
      deriveFlowState: (input) =>
        deriveWorkspaceFlowState({
          ...input,
          prUpdatedAt: input.prUpdatedAt ? new Date(input.prUpdatedAt) : null,
        }),
      deriveSidebarStatus: deriveWorkspaceSidebarStatus,
    });
    store.upsert(
      'ws',
      {
        ...raw,
        projectId: 'project',
        isWorking: false,
        sessionSummaries: [],
        pendingRequestType: null,
        initErrorMessage: null,
      },
      'seed',
      100
    );
    expect(store.getByWorkspaceId('ws')?.statusReason.code).toBe('IDLE');

    store.upsert(
      'ws',
      {
        status: 'FAILED',
        archiveIncomplete: true,
        initErrorMessage: formatArchiveIncompleteMessage('worktree is locked'),
      },
      'archive failed',
      200
    );
    expect(store.getByWorkspaceId('ws')).toMatchObject({
      kanbanColumn: 'WAITING',
      statusReason: { code: 'ARCHIVE_INCOMPLETE' },
    });
  });

  it.each([false, true])(
    'keeps HTTP-style and merged-store projections equivalent with busy=%s',
    (busy) => {
      const source: WorkspaceDerivedStateSource = {
        ...raw,
        ratchetEnabled: true,
      };
      const http = assembleWorkspaceDerivedState(
        toWorkspaceDerivedStateInput(source, {
          sessionSummaries: [idle],
          sessionIsWorking: busy,
          pendingRequestType: null,
          flowState,
        }),
        { deriveSidebarStatus: deriveWorkspaceSidebarStatus }
      );
      const store = new WorkspaceSnapshotStore();
      stores.push(store);
      store.configure({
        deriveFlowState: (input) =>
          deriveWorkspaceFlowState({
            ...input,
            prUpdatedAt: input.prUpdatedAt ? new Date(input.prUpdatedAt) : null,
          }),
        deriveSidebarStatus: deriveWorkspaceSidebarStatus,
      });
      store.upsert(
        'ws',
        {
          ...source,
          projectId: 'project',
          isWorking: busy,
          sessionSummaries: [idle],
          pendingRequestType: null,
        },
        'seed',
        100
      );
      // The later session observation wins, even while an intermediate update
      // contributes a newer workspace field and rejected session values.
      store.upsert('ws', { isWorking: busy, sessionSummaries: [idle] }, 'session', 300);
      store.upsert(
        'ws',
        {
          hasHadSessions: true,
          isWorking: !busy,
          sessionSummaries: [{ ...idle, runtimePhase: 'error', errorMessage: 'stale crash' }],
        },
        'partially stale',
        200
      );
      const entry = store.getByWorkspaceId('ws');
      expect(entry).toMatchObject(http);
      expect(http).toMatchObject({
        isWorking: busy,
        kanbanColumn: busy ? 'WORKING' : 'DONE',
        sidebarStatus: { activityState: busy ? 'WORKING' : 'IDLE', ciState: 'NONE' },
        ratchetButtonAnimated: false,
        statusReason: { code: busy ? 'AGENT_WORKING' : 'IDLE' },
      });
      // Re-derivation keeps raw busy through a later PR-only update.
      store.upsert('ws', { prCiStatus: 'UNKNOWN' }, 'PR refresh', 400);
      expect(store.getByWorkspaceId('ws')).toMatchObject(http);
    }
  );

  it.each([
    {
      label: 'an agent background shell',
      summary: { ...idle, backgroundTaskCount: 1 },
      runScriptStatus: 'IDLE' as const,
    },
    { label: 'a running dev server', summary: idle, runScriptStatus: 'RUNNING' as const },
  ])('keeps a merged PR with $label in Done on both paths', ({ summary, runScriptStatus }) => {
    const source: WorkspaceDerivedStateSource = {
      ...raw,
      prUrl: 'https://github.com/o/r/pull/1',
      prState: 'MERGED',
      runScriptStatus,
    };
    const mergedFlow = { ...flowState, phase: 'MERGED' } as const;
    const http = assembleWorkspaceDerivedState(
      toWorkspaceDerivedStateInput(source, {
        sessionSummaries: [summary],
        sessionIsWorking: false,
        pendingRequestType: null,
        flowState: mergedFlow,
      }),
      { deriveSidebarStatus: deriveWorkspaceSidebarStatus }
    );
    expect(http).toMatchObject({
      kanbanColumn: 'DONE',
      statusReason: { code: 'MERGED', needsUser: false },
    });

    const store = new WorkspaceSnapshotStore();
    stores.push(store);
    store.configure({
      deriveFlowState: (input) =>
        deriveWorkspaceFlowState({
          ...input,
          prUpdatedAt: input.prUpdatedAt ? new Date(input.prUpdatedAt) : null,
        }),
      deriveSidebarStatus: deriveWorkspaceSidebarStatus,
    });
    store.upsert(
      'ws',
      {
        ...source,
        projectId: 'project',
        isWorking: false,
        sessionSummaries: [summary],
        pendingRequestType: null,
      },
      'seed',
      100
    );
    expect(store.getByWorkspaceId('ws')).toMatchObject(http);

    // Stopping background processes leaves placement unchanged.
    store.upsert(
      'ws',
      { sessionSummaries: [idle], runScriptStatus: 'IDLE' },
      'background work ended',
      200
    );
    expect(store.getByWorkspaceId('ws')).toMatchObject({
      kanbanColumn: 'DONE',
      statusReason: { code: 'MERGED' },
    });
  });

  it('moves finished work without a PR between Done and Needs attention as Git stats arrive', () => {
    const edited = { total: 2, additions: 5, deletions: 1, hasUncommitted: true };
    const http = assembleWorkspaceDerivedState(
      toWorkspaceDerivedStateInput(
        { ...raw, gitStats: edited },
        { sessionSummaries: [idle], sessionIsWorking: false, pendingRequestType: null, flowState }
      ),
      { deriveSidebarStatus: deriveWorkspaceSidebarStatus }
    );
    expect(http).toMatchObject({
      kanbanColumn: 'WAITING',
      statusReason: { code: 'UNMERGED_CHANGES', needsUser: true },
    });

    const store = new WorkspaceSnapshotStore();
    stores.push(store);
    store.configure({
      deriveFlowState: (input) =>
        deriveWorkspaceFlowState({
          ...input,
          prUpdatedAt: input.prUpdatedAt ? new Date(input.prUpdatedAt) : null,
        }),
      deriveSidebarStatus: deriveWorkspaceSidebarStatus,
    });
    store.upsert(
      'ws',
      {
        ...raw,
        projectId: 'project',
        isWorking: false,
        sessionSummaries: [idle],
        pendingRequestType: null,
      },
      'seed',
      100
    );
    // Stats not computed yet: no evidence of changes, so the card stays put.
    expect(store.getByWorkspaceId('ws')?.kanbanColumn).toBe('DONE');

    store.upsert('ws', { gitStats: edited }, 'reconciliation', 200);
    expect(store.getByWorkspaceId('ws')).toMatchObject(http);
    expect(store.getByWorkspaceId('ws')?.waitingSince).toBe(new Date(200).toISOString());

    // Landing the changes on the base branch empties the diff.
    store.upsert(
      'ws',
      { gitStats: { total: 0, additions: 0, deletions: 0, hasUncommitted: false } },
      'reconciliation',
      300
    );
    expect(store.getByWorkspaceId('ws')).toMatchObject({
      kanbanColumn: 'DONE',
      statusReason: { code: 'IDLE' },
    });
  });

  it('leaves a squash-merged branch in Done after a follow-up dismissed its PR', () => {
    // A follow-up dismisses the merged PR's completion, so the summary reads
    // NONE, yet the squash-merged commits still differ from the merge base.
    const prSummary = deriveWorkspacePRSummary(
      [
        {
          state: 'MERGED',
          ciStatus: 'SUCCESS',
          hasMergeConflict: false,
          reviewState: null,
          completionDismissed: true,
        },
      ],
      false
    );
    expect(prSummary.state).toBe('NONE');
    const derive = (gitStats: WorkspaceDerivedStateSource['gitStats']) =>
      assembleWorkspaceDerivedState(
        toWorkspaceDerivedStateInput(
          { ...raw, prSummary, gitStats },
          { sessionSummaries: [idle], sessionIsWorking: false, pendingRequestType: null, flowState }
        ),
        { deriveSidebarStatus: deriveWorkspaceSidebarStatus }
      );

    expect(derive({ total: 4, additions: 9, deletions: 2, hasUncommitted: false })).toMatchObject({
      kanbanColumn: 'DONE',
      statusReason: { code: 'IDLE' },
    });
    // New edits after the merge are still unshipped work.
    expect(derive({ total: 4, additions: 9, deletions: 2, hasUncommitted: true })).toMatchObject({
      kanbanColumn: 'WAITING',
      statusReason: { code: 'UNMERGED_CHANGES', label: 'Review uncommitted changes' },
    });
  });
});

it('projects one decision across chats until a structured request arrives', () => {
  const sessionSummaries = ['2026-01-02', '2026-01-01'].map((date, i) => ({
    ...idle,
    sessionId: String(i),
    inferredAction: {
      kind: 'decision' as const,
      text: `Choose region ${i}`,
      sourceMessageId: `m${i}`,
      timestamp: `${date}T12:00:00Z`,
    },
  }));
  const store = new WorkspaceSnapshotStore();
  stores.push(store);
  store.configure({
    deriveFlowState: (input) =>
      deriveWorkspaceFlowState({
        ...input,
        prUpdatedAt: input.prUpdatedAt ? new Date(input.prUpdatedAt) : null,
      }),
    deriveSidebarStatus: deriveWorkspaceSidebarStatus,
  });
  store.upsert(
    'decisions',
    {
      ...raw,
      projectId: 'project',
      name: 'Select region',
      sessionSummaries,
      isWorking: false,
      pendingRequestType: null,
    },
    'session',
    100
  );
  const read = toWorkspaceDerivedStateInput(raw, {
    sessionSummaries,
    sessionIsWorking: false,
    pendingRequestType: null,
    flowState,
  });
  expect(read.inferredAction).toBe('Choose region 1');
  const background = {
    ...idle,
    sessionId: 'worker',
    runtimePhase: 'running' as const,
    backgroundTaskCount: 1,
    activity: 'WORKING' as const,
    backgroundOnly: true,
  };
  const concurrent = [...sessionSummaries, background];
  const backgroundRead = toWorkspaceDerivedStateInput(raw, {
    sessionSummaries: concurrent,
    sessionIsWorking: true,
    pendingRequestType: null,
    flowState,
  });
  expect(backgroundRead.onlyBackgroundWork).toBe(true);
  store.upsert('decisions', { sessionSummaries: concurrent, isWorking: true }, 'session', 120);
  expect(store.getByWorkspaceId('decisions')).toMatchObject({
    kanbanColumn: 'WAITING',
    isWorking: true,
    statusReason: { code: 'TURN_ACTION' },
  });
  store.upsert(
    'decisions',
    {
      sessionSummaries: [
        ...concurrent,
        { ...idle, sessionId: 'live', runtimePhase: 'running', activity: 'WORKING' },
      ],
    },
    'session',
    140
  );
  expect(store.getByWorkspaceId('decisions')?.statusReason.code).toBe('AGENT_WORKING');
  store.upsert('decisions', { sessionSummaries, isWorking: false }, 'session', 160);
  expect(store.getByWorkspaceId('decisions')?.statusReason).toMatchObject({
    code: 'TURN_ACTION',
    label: 'Choose region 1',
  });
  store.upsert(
    'decisions',
    { isWorking: true, pendingRequestType: 'user_question' },
    'session',
    200
  );
  expect(store.getByWorkspaceId('decisions')?.statusReason.code).toBe('NEEDS_ANSWER');
  store.upsert('decisions', { isWorking: true, pendingRequestType: null }, 'session', 300);
  expect(store.getByWorkspaceId('decisions')?.statusReason.code).toBe('AGENT_WORKING');
  store.upsert(
    'decisions',
    { isWorking: false, sessionSummaries: sessionSummaries.slice(0, 1) },
    'session',
    400
  );
  expect(store.getByWorkspaceId('decisions')?.statusReason.label).toBe('Choose region 0');
});

describe('priority inbox handoffs', () => {
  const reply = {
    kind: 'reply' as const,
    turnId: 'answer',
    text: 'Three risks found',
    timestamp: idle.updatedAt,
    sourceMessageId: 'm',
  };
  function project(source: WorkspaceDerivedStateSource, session: SessionSummary, pending = false) {
    return assembleWorkspaceDerivedState(
      toWorkspaceDerivedStateInput(source, {
        sessionSummaries: [session],
        sessionIsWorking: false,
        pendingRequestType: pending ? 'permission_request' : null,
        flowState:
          source.prState === 'OPEN'
            ? { ...flowState, phase: 'READY', ciObservation: 'CHECKS_PASSED' }
            : flowState,
      }),
      { deriveSidebarStatus: deriveWorkspaceSidebarStatus }
    );
  }

  it('keeps a completed answer accessible in Done without a PR or changes', () => {
    expect(project(raw, { ...idle, inferredAction: reply })).toMatchObject({
      kanbanColumn: 'DONE',
      statusReason: { code: 'ANSWER_AVAILABLE', needsUser: false },
    });
    expect(project(raw, idle).kanbanColumn).toBe('DONE');
  });

  it('acknowledges the underlying diff and reopens for edits and requests but not ordinary replies', () => {
    const dirty = {
      ...raw,
      gitStats: { total: 1, additions: 5, deletions: 0, hasUncommitted: true },
    };
    const key = project(dirty, { ...idle, inferredAction: reply }).statusReason.dismissKey;
    expect(key).toBeTruthy();
    const cleared = { ...idle, dismissedAttentionKey: key };
    expect(project(dirty, cleared).kanbanColumn).toBe('DONE');
    expect(
      project({ ...dirty, gitStats: { ...dirty.gitStats, additions: 6 } }, cleared).kanbanColumn
    ).toBe('WAITING');
    const followUp = {
      ...reply,
      turnId: 'follow-up',
      sourceMessageId: 'next-message',
      timestamp: new Date(Date.parse(reply.timestamp) + 1000).toISOString(),
    };
    expect(project(dirty, { ...cleared, inferredAction: followUp }).kanbanColumn).toBe('DONE');
    expect(project(dirty, cleared, true).statusReason.code).toBe('NEEDS_PERMISSION');
  });

  it('ignores unchanged PR polls and reopens for a new event', () => {
    const pr = {
      id: 'linked',
      url: 'https://github.com/org/project/pull/7',
      number: 7,
      state: 'OPEN' as const,
      reviewState: null,
      ciStatus: 'SUCCESS' as const,
      hasMergeConflict: false,
      title: null,
      headRefName: null,
      baseRefName: null,
      syncedAt: null,
      revision: 1,
      transitionSequence: 3,
    };
    const active = { ...raw, prState: pr.state, prs: [pr] };
    for (const prs of [undefined, []]) {
      const partial = project({ ...active, prs }, idle);
      expect(partial.kanbanColumn).toBe('WAITING');
      expect(partial.statusReason.dismissKey).toBeUndefined();
    }
    const cleared = {
      ...idle,
      dismissedAttentionKey: project(active, idle).statusReason.dismissKey,
    };
    expect(
      project({ ...active, prs: [{ ...pr, revision: 2, syncedAt: idle.updatedAt }] }, cleared)
        .kanbanColumn
    ).toBe('DONE');
    expect(
      project({ ...active, prs: [{ ...pr, transitionSequence: 4 }] }, cleared).kanbanColumn
    ).toBe('WAITING');
  });

  it('holds an answer in Working while the agent still watches in the background', () => {
    const watching = {
      ...idle,
      runtimePhase: 'running' as const,
      activity: 'WORKING' as const,
      backgroundOnly: true,
      backgroundTaskCount: 1,
    };
    const project = (...sessionSummaries: SessionSummary[]) =>
      assembleWorkspaceDerivedState(
        toWorkspaceDerivedStateInput(raw, {
          sessionSummaries,
          sessionIsWorking: true,
          pendingRequestType: null,
          flowState,
        }),
        { deriveSidebarStatus: deriveWorkspaceSidebarStatus }
      );
    expect(project({ ...watching, inferredAction: reply })).toMatchObject({
      kanbanColumn: 'WORKING',
      statusReason: { code: 'AGENT_WORKING', label: reply.text },
    });
    expect(
      project({ ...watching, inferredAction: { ...reply, kind: 'decision' } }).kanbanColumn
    ).toBe('WAITING');

    const sibling = {
      ...idle,
      sessionId: 'sibling',
      inferredAction: {
        ...reply,
        turnId: 'sibling',
        timestamp: new Date(Date.parse(reply.timestamp) + 1000).toISOString(),
      },
    };
    expect(project({ ...watching, inferredAction: reply }, sibling)).toMatchObject({
      kanbanColumn: 'WORKING',
      statusReason: { label: 'Background work in progress' },
    });
    expect(
      project(
        { ...watching, inferredAction: reply },
        {
          ...sibling,
          inferredAction: { ...sibling.inferredAction, kind: 'decision', text: 'Choose a region' },
        }
      )
    ).toMatchObject({
      kanbanColumn: 'WAITING',
      statusReason: { code: 'TURN_ACTION', label: 'Choose a region' },
    });
  });

  it('finishes delegated merges quietly and keeps follow-ups and recovery steps visible', () => {
    const merged = { ...raw, prState: 'MERGED' as const };
    expect(
      project(merged, { ...idle, inferredAction: { ...reply, delegatedMerge: true } }).kanbanColumn
    ).toBe('DONE');
    expect(project(merged, { ...idle, inferredAction: reply }).kanbanColumn).toBe('DONE');
    expect(
      project(merged, { ...idle, inferredAction: { ...reply, kind: 'recovery' } }).kanbanColumn
    ).toBe('WAITING');
  });
});
