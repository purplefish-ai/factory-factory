import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionEventBus } from '@/backend/services/session/service/event-bus/session-event-bus';
import { sessionDomainService } from '@/backend/services/session/service/store/session-domain.service';

// Global test setup restores all mocks after each test, so the spy must be
// re-created per test.
let publishToSessionMock: ReturnType<typeof spyOnPublishToSession>;

function spyOnPublishToSession() {
  return vi.spyOn(sessionEventBus, 'publishToSession').mockImplementation(() => undefined);
}

beforeEach(() => {
  publishToSessionMock = spyOnPublishToSession();
});

describe('SessionDomainService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionDomainService.clearAllSessions();
  });

  it('retains the repaired identity fence for null snapshots through ordinary store eviction', () => {
    sessionDomainService.resetProviderHistory('s1', 'replacement');
    sessionDomainService.clearSession('s1');
    expect(sessionDomainService.createProviderHistoryFence('s1', null)).toBeNull();
    expect(sessionDomainService.createProviderHistoryFence('s1', 'replacement')?.()).toBe(true);
    sessionDomainService.clearSession('s1', { permanentlyDeleted: true });
    expect(sessionDomainService.createProviderHistoryFence('s1', null)?.()).toBe(true);
  });

  it('upserts a lifecycle message once by its stable ID', () => {
    const lifecycleMessage = {
      id: 'session-lifecycle:event-1',
      source: 'agent' as const,
      timestamp: '2026-07-30T12:22:23.353Z',
      order: 0,
      message: {
        type: 'session_lifecycle' as const,
        lifecycle: {
          eventId: 'event-1',
          kind: 'TURN_INTERRUPTED' as const,
          reason: 'PROMPT_TIMEOUT' as const,
          message: 'Turn stopped: reached the 4-hour limit.',
          timestamp: '2026-07-30T12:22:23.353Z',
        },
      },
    };

    expect(sessionDomainService.upsertLifecycleMessage('s1', lifecycleMessage)).toBe(true);
    expect(sessionDomainService.upsertLifecycleMessage('s1', lifecycleMessage)).toBe(false);
    expect(sessionDomainService.getTranscriptSnapshot('s1')).toEqual([
      { ...lifecycleMessage, order: 0.5 },
    ]);
  });

  it('gives a lifecycle message a unique order without reordering the provider message', () => {
    const providerMessage = {
      id: 'provider-at-noon',
      source: 'agent' as const,
      timestamp: '2026-07-30T12:00:00.000Z',
      order: 0,
      message: {
        type: 'assistant' as const,
        message: { role: 'assistant' as const, content: 'Provider message' },
      },
    };
    const lifecycleMessage = {
      id: 'session-lifecycle:event-at-eleven',
      source: 'agent' as const,
      timestamp: '2026-07-30T11:00:00.000Z',
      order: 0,
      message: {
        type: 'session_lifecycle' as const,
        lifecycle: {
          eventId: 'event-at-eleven',
          kind: 'TURN_INTERRUPTED' as const,
          reason: 'PROMPT_TIMEOUT' as const,
          message: 'Turn stopped before noon.',
          timestamp: '2026-07-30T11:00:00.000Z',
        },
      },
    };
    sessionDomainService.replaceTranscript('s1', [providerMessage]);

    expect(sessionDomainService.upsertLifecycleMessage('s1', lifecycleMessage)).toBe(true);
    expect(sessionDomainService.getTranscriptSnapshot('s1').map((message) => message.id)).toEqual([
      'session-lifecycle:event-at-eleven',
      'provider-at-noon',
    ]);
    expect(
      sessionDomainService.getTranscriptSnapshot('s1').map((message) => message.order)
    ).toEqual([-0.5, 0]);
  });

  it('prepares replay without publishing frames and finishes loading after replay delivery', () => {
    const prepared = sessionDomainService.prepareLoad('s1', {
      phase: 'loading',
      processState: 'stopped',
      activity: 'IDLE',
      updatedAt: '2026-10-27T12:00:00.000Z',
    });
    expect(prepared.replayEvents).toEqual([
      {
        type: 'session_runtime_snapshot',
        sessionRuntime: {
          phase: 'loading',
          processState: 'stopped',
          activity: 'IDLE',
          updatedAt: '2026-10-27T12:00:00.000Z',
        },
      },
    ]);
    expect(publishToSessionMock).not.toHaveBeenCalled();
    sessionDomainService.finishLoad('s1');
    expect(publishToSessionMock.mock.calls).toEqual([
      [
        's1',
        {
          type: 'session_delta',
          data: {
            type: 'session_runtime_updated',
            sessionRuntime: expect.objectContaining({ phase: 'idle', processState: 'stopped' }),
          },
        },
      ],
    ]);
    expect(sessionDomainService.getRuntimeSnapshot('s1').phase).toBe('idle');
  });

  it('prepares current runtime for replay and emits its update on completion', () => {
    const prepared = sessionDomainService.prepareLoad('s1', {
      phase: 'idle',
      processState: 'stopped',
      activity: 'IDLE',
      updatedAt: '2026-02-14T00:00:00.000Z',
    });

    expect(publishToSessionMock).not.toHaveBeenCalled();
    expect(prepared.replayEvents).toEqual([
      {
        type: 'session_runtime_snapshot',
        sessionRuntime: expect.objectContaining({ processState: 'stopped' }),
      },
    ]);
    sessionDomainService.finishLoad('s1');
    expect(publishToSessionMock).toHaveBeenCalledTimes(1);
    expect(publishToSessionMock.mock.calls[0]?.[1]).toMatchObject({
      type: 'session_delta',
      data: expect.objectContaining({ type: 'session_runtime_updated' }),
    });
  });

  it('includes queued message and committed user message in replay', () => {
    sessionDomainService.enqueue('s1', {
      id: 'q1',
      text: 'queued',
      timestamp: '2026-02-14T00:00:00.000Z',
      settings: {
        selectedModel: null,
        reasoningEffort: null,
        thinkingEnabled: false,
        planModeEnabled: false,
      },
    });

    sessionDomainService.commitSentUserMessage('s1', {
      id: 'u1',
      text: 'hello',
      timestamp: '2026-02-14T00:00:01.000Z',
      settings: {
        selectedModel: null,
        reasoningEffort: null,
        thinkingEnabled: false,
        planModeEnabled: false,
      },
    });

    const prepared = sessionDomainService.prepareLoad('s1', {
      phase: 'idle',
      processState: 'alive',
      activity: 'IDLE',
      updatedAt: '2026-02-14T00:00:02.000Z',
    });

    const replayEvents = prepared.replayEvents ?? [];
    expect(replayEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'message_state_changed',
          id: 'u1',
          newState: 'COMMITTED',
        }),
        expect.objectContaining({
          type: 'message_state_changed',
          id: 'q1',
          newState: 'ACCEPTED',
        }),
      ])
    );
  });

  it('includes recent rejected message states in reconnect replay', () => {
    sessionDomainService.rejectMessage('s1', 'rejected-1', 'Attachment is too large');

    const prepared = sessionDomainService.prepareLoad('s1', {
      phase: 'idle',
      processState: 'alive',
      activity: 'IDLE',
      updatedAt: '2026-02-14T00:00:02.000Z',
    });

    const replayEvents = prepared.replayEvents ?? [];
    expect(replayEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'message_state_changed',
          id: 'rejected-1',
          newState: 'REJECTED',
          errorMessage: 'Attachment is too large',
        }),
      ])
    );
  });

  it('includes failed message recovery content in reconnect replay', () => {
    const attachment = {
      id: 'attachment-1',
      name: 'notes.txt',
      type: 'text/plain',
      size: 11,
      data: 'draft notes',
      contentType: 'text' as const,
    };
    sessionDomainService.failMessage(
      's1',
      {
        id: 'failed-1',
        text: 'retry this draft',
        timestamp: '2026-02-14T00:00:00.000Z',
        attachments: [attachment],
        settings: {
          selectedModel: null,
          reasoningEffort: null,
          thinkingEnabled: false,
          planModeEnabled: false,
        },
      },
      'code -32603: Internal error'
    );

    const prepared = sessionDomainService.prepareLoad('s1', {
      phase: 'error',
      processState: 'alive',
      activity: 'WORKING',
      errorMessage: 'code -32603: Internal error',
      updatedAt: '2026-02-14T00:00:02.000Z',
    });

    const replayEvents = prepared.replayEvents ?? [];
    expect(replayEvents).toEqual(
      expect.arrayContaining([
        {
          type: 'message_state_changed',
          id: 'failed-1',
          newState: 'FAILED',
          errorMessage: 'code -32603: Internal error',
          userMessage: {
            text: 'retry this draft',
            timestamp: '2026-02-14T00:00:00.000Z',
            attachments: [attachment],
            sessionId: 's1',
          },
        },
      ])
    );
  });

  it('replays failed message recovery content after preserving session cleanup', () => {
    const attachment = {
      id: 'attachment-after-crash',
      name: 'crash-notes.txt',
      type: 'text/plain',
      size: 19,
      data: 'recover attachment',
      contentType: 'text' as const,
    };
    sessionDomainService.storeInitialMessage('s1', 'discard initial message');
    sessionDomainService.enqueue('s1', {
      id: 'queued-before-cleanup',
      text: 'discard queued message',
      timestamp: '2026-07-29T11:59:00.000Z',
      settings: {
        selectedModel: null,
        reasoningEffort: null,
        thinkingEnabled: false,
        planModeEnabled: false,
      },
    });
    sessionDomainService.failMessage(
      's1',
      {
        id: 'failed-after-crash',
        text: 'recover this draft',
        timestamp: '2026-07-29T12:00:00.000Z',
        attachments: [attachment],
        settings: {
          selectedModel: null,
          reasoningEffort: null,
          thinkingEnabled: false,
          planModeEnabled: false,
        },
      },
      'runtime crashed'
    );

    sessionDomainService.clearSession('s1', { preserveRejections: true });

    expect(sessionDomainService.getQueueLength('s1')).toBe(0);
    expect(sessionDomainService.consumeInitialMessage('s1')).toBeNull();

    const prepared = sessionDomainService.prepareLoad('s1', {
      phase: 'error',
      processState: 'stopped',
      activity: 'IDLE',
      errorMessage: 'runtime crashed',
      updatedAt: '2026-07-29T12:00:01.000Z',
    });

    expect(prepared.replayEvents).toEqual(
      expect.arrayContaining([
        {
          type: 'message_state_changed',
          id: 'failed-after-crash',
          newState: 'FAILED',
          errorMessage: 'runtime crashed',
          userMessage: {
            text: 'recover this draft',
            timestamp: '2026-07-29T12:00:00.000Z',
            attachments: [attachment],
            sessionId: 's1',
          },
        },
      ])
    );
  });

  it.each([false, true])(
    'markProcessExit preserves transcript and retains queue only for managed cleanup=%s',
    (preserveQueuedInput) => {
      const listener = vi.fn();
      sessionDomainService.on('pending_request_changed', listener);

      sessionDomainService.enqueue('s1', {
        id: 'q1',
        text: 'queued',
        timestamp: '2026-02-14T00:00:00.000Z',
        settings: {
          selectedModel: null,
          reasoningEffort: null,
          thinkingEnabled: false,
          planModeEnabled: false,
        },
      });

      sessionDomainService.setPendingInteractiveRequest('s1', {
        requestId: 'r1',
        toolName: 'AskUserQuestion',
        toolUseId: 'tu1',
        input: { question: 'continue?' },
        planContent: null,
        timestamp: '2026-02-14T00:00:00.000Z',
      });
      listener.mockClear();

      sessionDomainService.injectCommittedUserMessage('s1', 'before-exit');
      sessionDomainService.markProcessExit('s1', 1, { preserveQueuedInput });
      expect(sessionDomainService.getQueueSnapshot('s1').map((message) => message.id)).toEqual(
        preserveQueuedInput ? ['q1'] : []
      );

      const latestSnapshotPayload = publishToSessionMock.mock.calls
        .map(
          ([, payload]) =>
            payload as { type?: string; sessionRuntime?: { phase?: string }; messages?: unknown[] }
        )
        .filter((payload) => payload.type === 'session_snapshot')
        .at(-1);

      expect(latestSnapshotPayload).toBeDefined();
      expect(latestSnapshotPayload).toMatchObject({
        type: 'session_snapshot',
        sessionRuntime: expect.objectContaining({
          phase: 'error',
          processState: 'stopped',
          activity: 'IDLE',
        }),
        messages: [
          expect.objectContaining({ source: 'user', text: 'before-exit' }),
          ...(preserveQueuedInput ? [expect.objectContaining({ id: 'q1', text: 'queued' })] : []),
        ],
      });
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 's1',
          requestId: 'r1',
          hasPending: false,
        })
      );
      expect(sessionDomainService.getPendingInteractiveRequest('s1')).toBeNull();
    }
  );

  it('keeps a human message queued behind a crashed turn recoverable instead of silently dropping it', () => {
    // The user queued a follow-up while the agent was working; then the agent
    // process crashed. The queue is discarded, but the typed text must come back
    // to the user as a failed message they can retry.
    sessionDomainService.enqueue('s1', {
      id: 'follow-up',
      text: 'also update the README',
      timestamp: '2026-02-14T00:00:00.000Z',
      settings: {
        selectedModel: null,
        reasoningEffort: null,
        thinkingEnabled: false,
        planModeEnabled: false,
      },
    });
    publishToSessionMock.mockClear();

    sessionDomainService.markProcessExit('s1', 1);

    expect(sessionDomainService.getQueueSnapshot('s1')).toEqual([]);
    expect(publishToSessionMock).toHaveBeenCalledWith('s1', {
      type: 'session_delta',
      data: expect.objectContaining({
        type: 'message_state_changed',
        id: 'follow-up',
        newState: 'FAILED',
        userMessage: expect.objectContaining({ text: 'also update the README' }),
      }),
    });
    // A reload within the rejection window still restores the text.
    const { replayEvents } = sessionDomainService.prepareLoad(
      's1',
      sessionDomainService.getRuntimeSnapshot('s1')
    );
    expect(replayEvents).toContainEqual(
      expect.objectContaining({
        type: 'message_state_changed',
        id: 'follow-up',
        newState: 'FAILED',
      })
    );
  });

  it('fails queued human messages without calling a clean exit unexpected', () => {
    sessionDomainService.enqueue('s1', {
      id: 'follow-up',
      text: 'also update the README',
      timestamp: '2026-02-14T00:00:00.000Z',
      settings: {
        selectedModel: null,
        reasoningEffort: null,
        thinkingEnabled: false,
        planModeEnabled: false,
      },
    });
    publishToSessionMock.mockClear();

    sessionDomainService.markProcessExit('s1', 0);

    expect(publishToSessionMock).toHaveBeenCalledWith('s1', {
      type: 'session_delta',
      data: expect.objectContaining({
        type: 'message_state_changed',
        id: 'follow-up',
        newState: 'FAILED',
        errorMessage: 'Message was not sent because the agent process exited.',
      }),
    });
  });

  it('returns transcript snapshot sorted by order', () => {
    sessionDomainService.commitSentUserMessageAtOrder(
      's1',
      {
        id: 'u2',
        text: 'second',
        timestamp: '2026-02-14T00:00:01.000Z',
        settings: {
          selectedModel: null,
          reasoningEffort: null,
          thinkingEnabled: false,
          planModeEnabled: false,
        },
      },
      2
    );

    sessionDomainService.commitSentUserMessageAtOrder(
      's1',
      {
        id: 'u1',
        text: 'first',
        timestamp: '2026-02-14T00:00:00.000Z',
        settings: {
          selectedModel: null,
          reasoningEffort: null,
          thinkingEnabled: false,
          planModeEnabled: false,
        },
      },
      1
    );

    const snapshot = sessionDomainService.getTranscriptSnapshot('s1');
    expect(snapshot.map((entry) => entry.id)).toEqual(['u1', 'u2']);
  });

  it('removes transcript entries by message id', () => {
    sessionDomainService.commitSentUserMessage('s1', {
      id: 'u1',
      text: 'hello',
      timestamp: '2026-02-14T00:00:00.000Z',
      settings: {
        selectedModel: null,
        reasoningEffort: null,
        thinkingEnabled: false,
        planModeEnabled: false,
      },
    });

    publishToSessionMock.mockClear();
    const removed = sessionDomainService.removeTranscriptMessageById('s1', 'u1');

    expect(removed).toBe(true);
    expect(sessionDomainService.getTranscriptSnapshot('s1')).toEqual([]);
    expect(publishToSessionMock).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({
        type: 'session_snapshot',
        messages: [],
        removedMessageIds: ['u1'],
      })
    );
  });
});

describe('SessionDomainService additional behavior', () => {
  const queuedMessage = (id: string, text: string, timestamp = '2026-02-14T00:00:00.000Z') => ({
    id,
    text,
    timestamp,
    settings: {
      selectedModel: null,
      reasoningEffort: null,
      thinkingEnabled: false,
      planModeEnabled: false,
    },
  });

  beforeEach(() => {
    vi.clearAllMocks();
    sessionDomainService.clearAllSessions();
  });

  it('stores and consumes initial messages once', () => {
    sessionDomainService.storeInitialMessage('s1', 'hello');

    expect(sessionDomainService.consumeInitialMessage('s1')).toBe('hello');
    expect(sessionDomainService.consumeInitialMessage('s1')).toBeNull();
  });

  it('keeps the answer across notification delivery until another human prompt', () => {
    const changed = vi.fn();
    sessionDomainService.on('action_source_changed', changed);
    try {
      const notification = queuedMessage('workspace-notification-1', 'New status');
      sessionDomainService.enqueue('s1', notification);
      sessionDomainService.commitSentUserMessage('s1', notification);
      expect(changed).not.toHaveBeenCalled();
      sessionDomainService.enqueue('s1', queuedMessage('human', 'Follow up'));
      expect(changed).toHaveBeenCalledExactlyOnceWith({ sessionId: 's1' });
    } finally {
      sessionDomainService.off('action_source_changed', changed);
    }
  });

  it('supports queue operations and manual snapshots', () => {
    const listener = vi.fn();
    sessionDomainService.on('pending_request_changed', listener);

    sessionDomainService.enqueue('s1', queuedMessage('q1', 'first'));
    sessionDomainService.enqueue('s1', queuedMessage('q2', 'second'));

    expect(sessionDomainService.getQueueLength('s1')).toBe(2);
    expect(sessionDomainService.peekNextMessage('s1')).toMatchObject({ id: 'q1' });

    const dequeued = sessionDomainService.dequeueNext('s1');
    expect(dequeued).toMatchObject({ id: 'q1' });

    sessionDomainService.requeueFront('s1', queuedMessage('q3', 'third'));
    expect(sessionDomainService.peekNextMessage('s1')).toMatchObject({ id: 'q3' });

    expect(sessionDomainService.removeQueuedMessage('s1', 'q2')).toBe(true);
    expect(sessionDomainService.removeQueuedMessage('s1', 'missing')).toBe(false);

    sessionDomainService.emitSessionSnapshot('s1', 'load-2');
    expect(publishToSessionMock).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({
        type: 'session_snapshot',
        loadRequestId: 'load-2',
      })
    );

    sessionDomainService.setPendingInteractiveRequest('s1', {
      requestId: 'r1',
      toolName: 'AskUserQuestion',
      toolUseId: 'tu1',
      input: { question: 'continue?' },
      planContent: null,
      timestamp: '2026-02-14T00:00:00.000Z',
    });
    listener.mockClear();

    sessionDomainService.clearQueuedWork('s1');
    expect(sessionDomainService.getQueueLength('s1')).toBe(0);
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 's1',
        requestId: 'r1',
        hasPending: false,
      })
    );
    expect(sessionDomainService.getPendingInteractiveRequest('s1')).toBeNull();
  });

  it('can count claimed messages alongside queued work', () => {
    const preparing = queuedMessage('q1', 'preparing');
    sessionDomainService.enqueue('s1', preparing);
    sessionDomainService.enqueue('s1', queuedMessage('q2', 'waiting'));
    expect(sessionDomainService.takeQueuedPrefix('s1', [preparing])).toBe(true);
    const release = sessionDomainService.trackDispatchBatch('s1', [preparing]);

    expect(sessionDomainService.getQueueLength('missing', { includeDispatching: true })).toBe(0);
    expect(sessionDomainService.getQueueLength('s1')).toBe(1);
    expect(sessionDomainService.getQueueLength('s1', { includeDispatching: true })).toBe(2);

    release();
    expect(sessionDomainService.getQueueLength('s1', { includeDispatching: true })).toBe(1);
  });

  it.each(['duplicate', 'reordered', 'removed', 'replaced', 'middle insertion'])(
    'rejects a %s dispatch prefix without consuming any queued message',
    (change) => {
      const first = queuedMessage('first', 'first');
      const second = queuedMessage('second', 'second');
      sessionDomainService.enqueue('s1', first);
      sessionDomainService.enqueue('s1', second);
      let selected = [first, second];
      switch (change) {
        case 'duplicate':
          sessionDomainService.requeueFront('s1', first);
          selected = [first, first];
          break;
        case 'reordered':
          selected = [second, first];
          break;
        case 'removed':
          sessionDomainService.removeQueuedMessage('s1', second.id);
          break;
        case 'replaced':
          sessionDomainService.removeQueuedMessage('s1', second.id);
          sessionDomainService.enqueue('s1', { ...second });
          break;
        case 'middle insertion':
          sessionDomainService.removeQueuedMessage('s1', second.id);
          sessionDomainService.enqueue('s1', queuedMessage('middle', 'middle'));
          sessionDomainService.enqueue('s1', second);
          break;
      }
      const before = sessionDomainService.getQueueSnapshot('s1');
      expect(sessionDomainService.takeQueuedPrefix('s1', selected)).toBe(false);
      const after = sessionDomainService.getQueueSnapshot('s1');
      expect(after).toHaveLength(before.length);
      after.forEach((message, index) => expect(message).toBe(before[index]));
    }
  );

  it('consumes an exact dispatch prefix while preserving a later append', () => {
    const first = queuedMessage('first', 'first');
    const second = queuedMessage('second', 'second');
    sessionDomainService.enqueue('s1', first);
    sessionDomainService.enqueue('s1', second);
    const selected = sessionDomainService.getQueueSnapshot('s1');
    const late = queuedMessage('late', 'late');
    sessionDomainService.enqueue('s1', late);

    expect(sessionDomainService.takeQueuedPrefix('s1', selected)).toBe(true);
    expect(sessionDomainService.getQueueSnapshot('s1')).toEqual([late]);
    expect(sessionDomainService.peekNextMessage('s1')).toBe(late);
  });

  it('retains nonhead membership consumption for confirmed steering', () => {
    const first = queuedMessage('first', 'first');
    const selected = queuedMessage('selected', 'selected');
    sessionDomainService.enqueue('s1', first);
    sessionDomainService.enqueue('s1', selected);

    expect(sessionDomainService.takeQueuedMessages('s1', [selected])).toBe(true);
    expect(sessionDomainService.peekNextMessage('s1')).toBe(first);
    expect(sessionDomainService.getQueueLength('s1')).toBe(1);
  });

  it('tracks and clears pending interactive requests with event emission', () => {
    const listener = vi.fn();
    sessionDomainService.on('pending_request_changed', listener);

    sessionDomainService.setPendingInteractiveRequest('s1', {
      requestId: 'r1',
      toolName: 'AskUserQuestion',
      toolUseId: 'tu1',
      input: { question: 'continue?' },
      planContent: null,
      timestamp: '2026-02-14T00:00:00.000Z',
    });
    expect(sessionDomainService.getPendingInteractiveRequest('s1')).toMatchObject({
      requestId: 'r1',
    });

    sessionDomainService.clearPendingInteractiveRequestIfMatches('s1', 'wrong-id');
    expect(sessionDomainService.getPendingInteractiveRequest('s1')).toMatchObject({
      requestId: 'r1',
    });

    sessionDomainService.clearPendingInteractiveRequestIfMatches('s1', 'r1');
    expect(sessionDomainService.getPendingInteractiveRequest('s1')).toBeNull();

    sessionDomainService.setPendingInteractiveRequest('s1', {
      requestId: 'r2',
      toolName: 'ExitPlanMode',
      toolUseId: 'tu2',
      input: { plan: 'abc' },
      planContent: 'abc',
      timestamp: '2026-02-14T00:00:01.000Z',
    });
    sessionDomainService.clearPendingInteractiveRequest('s1');

    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's1', hasPending: true })
    );
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's1', hasPending: false })
    );
  });

  it('updates runtime state transitions and transcript hydration markers', () => {
    sessionDomainService.markRunning('s1');
    sessionDomainService.markIdle('s1', 'alive');
    sessionDomainService.markError('s1');
    expect(sessionDomainService.getRuntimeSnapshot('s1').phase).toBe('error');

    expect(sessionDomainService.isHistoryHydrated('s1')).toBe(false);
    sessionDomainService.markHistoryHydrated('s1', 'jsonl');
    expect(sessionDomainService.isHistoryHydrated('s1')).toBe(true);
    expect(sessionDomainService.getHistoryHydrationSource('s1')).toBe('jsonl');

    sessionDomainService.replaceTranscript(
      's1',
      [
        {
          id: 'm2',
          source: 'user',
          text: 'second',
          timestamp: '2026-02-14T00:00:02.000Z',
          order: 2,
        },
        {
          id: 'm1',
          source: 'user',
          text: 'first',
          timestamp: '2026-02-14T00:00:01.000Z',
          order: 1,
        },
      ] as never,
      { historySource: 'acp_fallback' }
    );

    expect(sessionDomainService.getHistoryHydrationSource('s1')).toBe('acp_fallback');
    expect(sessionDomainService.getTranscriptSnapshot('s1').map((m) => m.id)).toEqual(['m1', 'm2']);

    const order = sessionDomainService.allocateOrder('s1');
    sessionDomainService.upsertClaudeEvent(
      's1',
      {
        type: 'assistant_message',
        text: 'agent message',
        timestamp: '2026-02-14T00:00:03.000Z',
      } as never,
      order
    );

    expect(sessionDomainService.getTranscriptSnapshot('s1').length).toBe(3);
  });
});

it('marks provider identity replacement as a complete transcript reset', () => {
  const notice = {
    id: 'retry',
    revision: 1,
    severity: 'warning',
    title: 'Reconnecting... 1/5',
  } as const;
  sessionDomainService.upsertProviderNotice('replacement-snapshot', {
    type: 'session_notice',
    notice: { ...notice, reconnect: 'retrying' },
  });
  sessionDomainService.resetProviderHistory('replacement-snapshot', 'replacement-provider');
  expect(
    sessionDomainService.upsertProviderNotice(
      'replacement-snapshot',
      {
        type: 'session_notice',
        notice: { ...notice, reconnect: 'ended' },
      },
      true
    )
  ).toBe(false);
  expect(sessionDomainService.getTranscriptSnapshot('replacement-snapshot')).toEqual([]);
  expect(publishToSessionMock).toHaveBeenCalledWith(
    'replacement-snapshot',
    expect.objectContaining({ type: 'session_snapshot', resetTranscript: true })
  );
});
