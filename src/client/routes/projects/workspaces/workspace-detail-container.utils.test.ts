import { describe, expect, it } from 'vitest';
import {
  getSessionCloseRisk,
  describeSessionCloseRisk,
} from '@/client/features/workspace/session-close-guard';
import {
  deriveSessionTabRuntime,
  type WorkspaceSessionRuntimeSummary,
} from '@/client/lib/session-tab-runtime';
import type { SessionRuntimeState } from '@/shared/session-runtime';
import {
  buildSessionSummariesById,
  getVisibleInitBanner,
  hasUserMessageWithoutAgentMessage,
  isProviderSubagentSessionReady,
  type SessionForRuntimeOverlay,
} from './workspace-detail-container.utils';

describe('isProviderSubagentSessionReady', () => {
  it('returns false when there is no selected parent session', () => {
    expect(isProviderSubagentSessionReady(null)).toBe(false);
  });

  it('returns true for a selected stopped session before chat hydration', () => {
    expect(isProviderSubagentSessionReady('session-1')).toBe(true);
  });
});

describe('getVisibleInitBanner', () => {
  const dismissibleBanner = { message: 'Setup failed', showDismiss: true };

  it('hides a dismissible warning before dismissal state hydrates', () => {
    expect(getVisibleInitBanner(dismissibleBanner, null)).toBeNull();
  });

  it('shows a dismissible warning after dismissal state hydrates to false', () => {
    expect(getVisibleInitBanner(dismissibleBanner, false)).toBe(dismissibleBanner);
  });

  it('hides a dismissed warning', () => {
    expect(getVisibleInitBanner(dismissibleBanner, true)).toBeNull();
  });

  it('keeps non-dismissible init banners visible during dismissal hydration', () => {
    const banner = { message: 'Workspace is initializing', showDismiss: false };

    expect(getVisibleInitBanner(banner, null)).toBe(banner);
  });
});

describe('workspace detail container utils', () => {
  it('returns true when the transcript has a user message and no agent message', () => {
    expect(hasUserMessageWithoutAgentMessage([{ source: 'user' }])).toBe(true);
  });

  it('returns false when the transcript has no user message', () => {
    expect(hasUserMessageWithoutAgentMessage([])).toBe(false);
  });

  it('returns false when any agent message is present', () => {
    expect(hasUserMessageWithoutAgentMessage([{ source: 'user' }, { source: 'agent' }])).toBe(
      false
    );
  });

  it('stops scanning once an agent message makes the result false', () => {
    const laterMessage = {
      get source(): 'user' | 'agent' {
        throw new Error('later messages should not be inspected');
      },
    };

    expect(hasUserMessageWithoutAgentMessage([{ source: 'agent' }, laterMessage])).toBe(false);
  });
});

describe('buildSessionSummariesById', () => {
  function makeSummary(
    overrides: Partial<WorkspaceSessionRuntimeSummary> = {}
  ): WorkspaceSessionRuntimeSummary {
    return {
      sessionId: 'session-1',
      name: 'Snapshot name',
      workflow: 'followup',
      model: 'claude-sonnet-5',
      provider: 'CLAUDE',
      persistedStatus: 'RUNNING',
      runtimePhase: 'running',
      processState: 'alive',
      activity: 'WORKING',
      updatedAt: '2026-07-16T10:00:00.000Z',
      lastExit: null,
      errorMessage: null,
      ...overrides,
    };
  }

  function makeSession(
    overrides: Partial<SessionForRuntimeOverlay> = {}
  ): SessionForRuntimeOverlay {
    return {
      id: 'session-1',
      name: 'DB name',
      workflow: 'followup',
      model: 'claude-sonnet-5',
      provider: 'CLAUDE',
      status: 'RUNNING',
      ...overrides,
    };
  }

  function makeLiveRuntime(overrides: Partial<SessionRuntimeState> = {}): SessionRuntimeState {
    return {
      phase: 'idle',
      processState: 'alive',
      activity: 'IDLE',
      updatedAt: '2026-07-16T11:00:00.000Z',
      ...overrides,
    };
  }

  it('retains pending-input status in the selected connected overlay and its close guard', () => {
    const result = buildSessionSummariesById({
      workspaceSummaries: [makeSummary({ pendingRequestType: 'permission_request' })],
      sessions: [makeSession()],
      selectedSessionId: 'session-1',
      liveRuntime: makeLiveRuntime(),
      runtimeSessionId: 'session-1',
      chatConnected: true,
    });
    const summary = result.get('session-1');
    expect(summary?.pendingRequestType).toBe('permission_request');
    const risk = getSessionCloseRisk({ summary });
    expect(risk).toMatchObject({ running: true, awaitingInput: true });
    expect(describeSessionCloseRisk('Chat 1', risk!).description).toContain(
      'waiting for your input'
    );
  });

  it.each([
    ['same', 'user_question', true],
    ['new', 'user_question', false],
    ['new', undefined, true],
  ] as const)(
    'uses the matching target for %s and %s',
    (livePendingRequestId, livePendingRequestType, keep) => {
      const pendingTarget = {
        requestId: 'same',
        timestamp: '1',
        delivery: 'async' as const,
        preview: 'Choose',
      };
      const result = buildSessionSummariesById({
        workspaceSummaries: [makeSummary({ pendingRequestType: 'user_question', pendingTarget })],
        sessions: [makeSession()],
        selectedSessionId: 'session-1',
        runtimeSessionId: 'session-1',
        liveRuntime: makeLiveRuntime(),
        chatConnected: true,
        livePendingRequestType,
        livePendingRequestId,
      });
      expect(result.get('session-1')?.pendingTarget).toEqual(keep ? pendingTarget : null);
    }
  );

  it.each(['user_question', null] as const)(
    'uses authoritative live pending type %s instead of a stale snapshot',
    (livePendingRequestType) => {
      const result = buildSessionSummariesById({
        workspaceSummaries: [makeSummary({ pendingRequestType: 'plan_approval' })],
        sessions: [makeSession()],
        selectedSessionId: 'session-1',
        liveRuntime: makeLiveRuntime(),
        runtimeSessionId: 'session-1',
        chatConnected: true,
        livePendingRequestType,
      });
      expect(result.get('session-1')?.pendingRequestType).toBe(livePendingRequestType);
      expect(
        getSessionCloseRisk({ summary: result.get('session-1') })?.awaitingInput ?? false
      ).toBe(livePendingRequestType !== null);
    }
  );

  it.each([
    { phase: 'loading', processState: 'alive', label: 'Loading' },
    { phase: 'starting', processState: 'alive', label: 'Starting' },
    { phase: 'stopping', processState: 'alive', label: 'Stopping' },
    { phase: 'error', processState: 'alive', label: 'Error' },
    { phase: 'running', processState: 'stopped', label: 'Stopped' },
    { phase: 'idle', processState: 'stopped', label: 'Stopped' },
  ] as const)(
    'keeps retained pending metadata subordinate to $phase/$processState lifecycle',
    ({ phase, processState, label }) => {
      const result = buildSessionSummariesById({
        workspaceSummaries: [makeSummary()],
        sessions: [makeSession()],
        selectedSessionId: 'session-1',
        liveRuntime: makeLiveRuntime({ phase, processState }),
        livePendingRequestType: 'permission_request',
        runtimeSessionId: 'session-1',
        chatConnected: true,
      });
      const summary = result.get('session-1');
      expect(summary?.pendingRequestType).toBe('permission_request');
      expect(deriveSessionTabRuntime(summary)).toMatchObject({ label });
      expect(deriveSessionTabRuntime(summary).awaitingInput).not.toBe(true);
      expect(getSessionCloseRisk({ summary })?.awaitingInput).not.toBe(true);
    }
  );

  it('returns snapshot summaries as the base map', () => {
    const result = buildSessionSummariesById({
      workspaceSummaries: [makeSummary(), makeSummary({ sessionId: 'session-2' })],
      sessions: [makeSession()],
      selectedSessionId: null,
      liveRuntime: makeLiveRuntime(),
      runtimeSessionId: null,
      chatConnected: true,
    });

    expect(result.size).toBe(2);
    expect(result.get('session-1')).toEqual(makeSummary());
  });

  it('overlays live runtime on the selected session while connected', () => {
    const result = buildSessionSummariesById({
      workspaceSummaries: [makeSummary()],
      sessions: [makeSession()],
      selectedSessionId: 'session-1',
      liveRuntime: makeLiveRuntime({ phase: 'stopping', activity: 'IDLE' }),
      runtimeSessionId: 'session-1',
      chatConnected: true,
    });

    const merged = result.get('session-1');
    expect(merged?.runtimePhase).toBe('stopping');
    expect(merged?.activity).toBe('IDLE');
    expect(merged?.updatedAt).toBe('2026-07-16T11:00:00.000Z');
    // Metadata still comes from the snapshot summary.
    expect(merged?.name).toBe('Snapshot name');
    expect(merged?.persistedStatus).toBe('RUNNING');
  });

  it('does not overlay while the runtime still describes a previous session', () => {
    // During a session switch the reducer holds the old session's runtime for
    // a render or two; overlaying it would paint the wrong session's status
    // onto the newly selected tab.
    const result = buildSessionSummariesById({
      workspaceSummaries: [makeSummary(), makeSummary({ sessionId: 'session-2' })],
      sessions: [makeSession(), makeSession({ id: 'session-2' })],
      selectedSessionId: 'session-2',
      liveRuntime: makeLiveRuntime({ phase: 'running', activity: 'WORKING' }),
      runtimeSessionId: 'session-1',
      chatConnected: true,
    });

    expect(result.get('session-2')).toEqual(makeSummary({ sessionId: 'session-2' }));
  });

  it('does not overlay before the first hydration', () => {
    const result = buildSessionSummariesById({
      workspaceSummaries: [makeSummary()],
      sessions: [makeSession()],
      selectedSessionId: 'session-1',
      liveRuntime: makeLiveRuntime({ phase: 'running' }),
      runtimeSessionId: null,
      chatConnected: true,
    });

    expect(result.get('session-1')).toEqual(makeSummary());
  });

  it('does not overlay when the chat socket is disconnected', () => {
    const result = buildSessionSummariesById({
      workspaceSummaries: [makeSummary()],
      sessions: [makeSession()],
      selectedSessionId: 'session-1',
      liveRuntime: makeLiveRuntime({ phase: 'stopping' }),
      runtimeSessionId: 'session-1',
      chatConnected: false,
    });

    expect(result.get('session-1')).toEqual(makeSummary());
  });

  it('does not overlay sessions other than the selected one', () => {
    const result = buildSessionSummariesById({
      workspaceSummaries: [makeSummary(), makeSummary({ sessionId: 'session-2' })],
      sessions: [makeSession(), makeSession({ id: 'session-2' })],
      selectedSessionId: 'session-1',
      liveRuntime: makeLiveRuntime({ phase: 'error' }),
      runtimeSessionId: 'session-1',
      chatConnected: true,
    });

    expect(result.get('session-2')).toEqual(makeSummary({ sessionId: 'session-2' }));
  });

  it('ignores a selected session that no longer exists in the session list', () => {
    const result = buildSessionSummariesById({
      workspaceSummaries: [],
      sessions: [makeSession()],
      selectedSessionId: 'session-gone',
      liveRuntime: makeLiveRuntime(),
      runtimeSessionId: 'session-gone',
      chatConnected: true,
    });

    expect(result.size).toBe(0);
  });

  it('creates an entry from the session row when no snapshot summary exists yet', () => {
    const result = buildSessionSummariesById({
      workspaceSummaries: [],
      sessions: [makeSession({ id: 'session-new', name: 'Fresh chat', status: 'IDLE' })],
      selectedSessionId: 'session-new',
      liveRuntime: makeLiveRuntime({ phase: 'starting' }),
      runtimeSessionId: 'session-new',
      chatConnected: true,
    });

    const created = result.get('session-new');
    expect(created?.name).toBe('Fresh chat');
    expect(created?.persistedStatus).toBe('IDLE');
    expect(created?.runtimePhase).toBe('starting');
    expect(created?.lastExit).toBeNull();
  });
});
