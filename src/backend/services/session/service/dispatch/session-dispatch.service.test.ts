import { afterEach, describe, expect, it, vi } from 'vitest';
import { AcpSteeringTimeoutError } from '@/backend/services/session/service/acp/acp-steering';
import { SessionNotificationDeliveryService } from '@/backend/services/session/service/delivery/session-notification-delivery.service';
import { sessionEventBus } from '@/backend/services/session/service/event-bus/session-event-bus';
import { sessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import { buildTranscriptFromHistory } from '@/backend/services/session/service/store/session-transcript';
import type { QueuedMessage } from '@/shared/acp-protocol';
import { deferred } from '@/test-utils/deferred';
import { enqueue, fakeClient, harness, pendingCall } from './session-dispatch-harness.test-helpers';
import { visibleIdsAfterEachEvent } from './session-dispatch-visibility.test-helpers';

const preparedDelivery = {
  status: 'ready' as const,
  delivery: {
    deliveryId: 'delivery',
    sessionId: 'session',
    bindingRevision: 1,
    eventIds: ['event'],
    text: 'PR facts',
    attempt: 1,
  },
  releaseOnRejection: async () => undefined,
};

afterEach(() => {
  sessionDomainService.clearAllSessions();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('session dispatcher queue and lifecycle coordination', () => {
  it.each([[['only']], [['first', 'second']]])(
    'keeps every batch message visible after each published delta during the queue-to-transcript handoff: %j',
    async (ids) => {
      const h = harness();
      for (const id of ids) {
        enqueue(id);
      }
      const publish = vi.spyOn(sessionEventBus, 'publishToSession');
      await h.dispatcher.tryDispatchNextMessage('session');
      const payloads = publish.mock.calls.map(([, payload]) => payload);
      const states = visibleIdsAfterEachEvent(payloads, ids);
      expect(states.length).toBeGreaterThan(0);
      for (const { visible } of states) {
        expect([...visible].sort()).toEqual([...ids].sort());
      }
      expect(states.at(-1)).toMatchObject({ queued: [], committed: ids });
    }
  );

  it('keeps a durable selection cancellable while preparing settings', async () => {
    const { dispatcher, configureQueuedMessage } = harness();
    const first = enqueue('first');
    first.durable = { revision: 0, generation: 'generation', groupId: null };
    const delay = pendingCall<QueuedMessage['settings']>();
    configureQueuedMessage.mockImplementationOnce(delay.invoke);
    const run = dispatcher.tryDispatchNextMessage('session');
    await delay.started;
    const cancellable = sessionDomainService.removeQueuedMessage('session', first.id);
    delay.resolve(first.settings);
    await run;
    expect(cancellable).toBe(true);
    expect(sessionDomainService.getTranscriptSnapshot('session')).toHaveLength(0);
  });

  it('sends all waiting human messages in one turn and retains their individual transcript entries', async () => {
    const { dispatcher, sendSessionMessage, configureQueuedMessage } = harness();
    const first = enqueue('first');
    const second = enqueue('second');
    second.settings.selectedModel = 'latest-model';
    const sending = pendingCall();
    sendSessionMessage.mockImplementationOnce(sending.invoke);

    const dispatch = dispatcher.tryDispatchNextMessage('session');
    await sending.started;
    expect(sendSessionMessage).toHaveBeenCalledExactlyOnceWith('session', 'first\n\nsecond', [
      { origin: 'HUMAN', sourceRef: first.id, text: 'first' },
      { origin: 'HUMAN', sourceRef: second.id, text: 'second' },
    ]);
    expect(configureQueuedMessage).toHaveBeenCalledWith('session', second);
    expect(sessionDomainService.getQueueLength('session')).toBe(0);
    expect(sessionDomainService.getTranscriptSnapshot('session').map(({ id }) => id)).toEqual([
      first.id,
      second.id,
    ]);
    const late = enqueue('late');
    sending.resolve();
    await dispatch;
    expect(sessionDomainService.peekNextMessage('session')).toBe(late);
    expect(sendSessionMessage).toHaveBeenCalledOnce();
  });

  it('includes a ready PR batch with queued human messages in the same prompt', async () => {
    const { dispatcher, sendSessionMessage, backgroundDelivery } = harness();
    const human = enqueue('please fix these');
    const pr: QueuedMessage = {
      ...human,
      id: 'pr-event-batch',
      source: { type: 'pr_event', request: { workspaceId: 'w', prId: 'p', bindingRevision: 1 } },
      text: 'PR update queued for the next turn',
    };
    sessionDomainService.enqueue('session', pr);
    backgroundDelivery.prepare.mockImplementation(() => {
      pr.text = '<!-- factory-factory-pr-event:batch -->\nPR #1 and PR #2 updates';
      return Promise.resolve(preparedDelivery);
    });
    await dispatcher.tryDispatchNextMessage('session');
    expect(sendSessionMessage).toHaveBeenCalledExactlyOnceWith(
      'session',
      'please fix these\n\n<!-- factory-factory-pr-event:batch -->\nPR #1 and PR #2 updates',
      [
        { origin: 'HUMAN', sourceRef: human.id, text: 'please fix these' },
        { origin: 'PR_EVENT', sourceRef: `pr-event-batch@${pr.timestamp}`, text: 'PR update' },
      ]
    );
    expect(backgroundDelivery.complete).toHaveBeenCalledExactlyOnceWith(pr);
    expect(sessionDomainService.getQueueLength('session')).toBe(0);
  });

  it('retries a batch displaced by a human during the final awaited guard', async () => {
    const h = harness();
    const first = enqueue('first');
    const pr: QueuedMessage = {
      ...first,
      id: 'pr',
      text: 'PR facts',
      source: { type: 'pr_event', request: { workspaceId: 'w', prId: 'p', bindingRevision: 1 } },
    };
    sessionDomainService.enqueue('session', pr);
    const reached = deferred();
    const release = deferred();
    let checksAfterPrepare = 0;
    h.backgroundDelivery.prepare.mockResolvedValue(preparedDelivery);
    const dispatch = h.dispatcher.tryDispatchNextMessage('session', {
      guard: {
        check: async () => {
          if (h.backgroundDelivery.prepare.mock.calls.length && ++checksAfterPrepare === 2) {
            reached.resolve();
            await release.promise;
          }
        },
        assertCurrent: () => undefined,
      },
    });
    await reached.promise;
    const late = enqueue('late');
    expect(sessionDomainService.getQueueSnapshot('session')).toEqual([first, late, pr]);
    const rejectedState: unknown[] = [];
    h.backgroundDelivery.fail.mockImplementationOnce(() => {
      rejectedState.push(
        sessionDomainService.getQueueSnapshot('session'),
        sessionDomainService.getTranscriptSnapshot('session'),
        h.sendSessionMessage.mock.calls.length,
        h.backgroundDelivery.complete.mock.calls.length
      );
      return Promise.resolve();
    });
    release.resolve();
    await dispatch;
    expect(rejectedState).toEqual([[first, late, pr], [], 0, 0]);
    expect(h.sendSessionMessage).toHaveBeenCalledExactlyOnceWith(
      'session',
      'first\n\nlate\n\nPR facts',
      expect.any(Array),
      expect.any(Object)
    );
    expect(h.backgroundDelivery.fail).toHaveBeenCalledOnce();
    expect(h.backgroundDelivery.complete).toHaveBeenCalledExactlyOnceWith(pr);
    expect(sessionDomainService.getQueueSnapshot('session')).toEqual([]);
    const transcriptIds = sessionDomainService.getTranscriptSnapshot('session').map(({ id }) => id);
    expect(transcriptIds).toEqual([first.id, late.id, pr.id]);
  });

  it('requeues every message in its original order when the provider is busy', async () => {
    vi.useFakeTimers();
    const { dispatcher, sendSessionMessage } = harness();
    const first = enqueue('first');
    const second = enqueue('second');
    sendSessionMessage.mockImplementationOnce(() => {
      enqueue('late');
      return Promise.reject(new Error('A turn is already in progress for this session'));
    });
    await dispatcher.tryDispatchNextMessage('session');
    expect(sessionDomainService.peekNextMessage('session')).toBe(first);
    expect(sessionDomainService.getQueueLength('session')).toBe(3);
    expect(sessionDomainService.getTranscriptSnapshot('session')).toEqual([]);
    sessionDomainService.dequeueNext('session');
    expect(sessionDomainService.peekNextMessage('session')).toBe(second);
    dispatcher.resetDispatchState('session');
  });

  it('sends each queued message with its own origin segment', async () => {
    const { dispatcher, sendSessionMessage } = harness();
    const first = enqueue('first typed message');
    const second = enqueue('second typed message');
    await dispatcher.tryDispatchNextMessage('session');
    expect(sendSessionMessage.mock.calls[0]?.[2]).toEqual([
      { origin: 'HUMAN', sourceRef: first.id, text: 'first typed message' },
      { origin: 'HUMAN', sourceRef: second.id, text: 'second typed message' },
    ]);
  });

  it('keeps slash commands as standalone turns between queued batches', async () => {
    const { dispatcher, sendSessionMessage } = harness();
    enqueue('first');
    enqueue('/compact');
    enqueue('second');
    await dispatcher.tryDispatchNextMessage('session');
    expect(sendSessionMessage).toHaveBeenCalledExactlyOnceWith(
      'session',
      'first',
      expect.any(Array)
    );
    expect(sessionDomainService.peekNextMessage('session')?.text).toBe('/compact');
    await dispatcher.tryDispatchNextMessage('session');
    expect(sendSessionMessage.mock.calls[1]).toEqual(['session', '/compact', expect.any(Array)]);
    expect(sessionDomainService.peekNextMessage('session')?.text).toBe('second');
  });

  it('preserves attachments from every queued message in the combined prompt', async () => {
    const { dispatcher, sendSessionMessage } = harness();
    const first = enqueue('inspect this image');
    first.attachments = [
      {
        id: 'image',
        name: 'image.png',
        type: 'image/png',
        size: 67,
        contentType: 'image',
        data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      },
    ];
    const second = enqueue('and these notes');
    second.attachments = [
      {
        id: 'notes',
        name: 'notes.txt',
        type: 'text/plain',
        size: 5,
        contentType: 'text',
        data: 'notes',
      },
    ];
    await dispatcher.tryDispatchNextMessage('session');
    expect(sendSessionMessage).toHaveBeenCalledExactlyOnceWith(
      'session',
      [
        { type: 'text', text: 'inspect this image' },
        {
          type: 'image',
          source: { type: 'base64', media_type: 'image/png', data: first.attachments[0]!.data },
        },
        { type: 'text', text: '\n\nand these notes\n\n[Pasted content: notes.txt]\nnotes' },
      ],
      expect.any(Array)
    );
    expect(
      sessionDomainService.getTranscriptSnapshot('session').map(({ attachments }) => attachments)
    ).toEqual([first.attachments, second.attachments]);
  });

  it('rejects an invalid attachment without discarding the other queued messages', async () => {
    const { dispatcher, sendSessionMessage } = harness();
    const invalid = enqueue('bad');
    invalid.attachments = [
      { id: 'bad', name: 'bad.png', type: 'image/png', size: 1, contentType: 'image', data: 'bad' },
    ];
    enqueue('good');
    await dispatcher.tryDispatchNextMessage('session');
    expect(sendSessionMessage).toHaveBeenCalledExactlyOnceWith(
      'session',
      'good',
      expect.any(Array)
    );
    expect(sessionDomainService.getTranscriptSnapshot('session').map(({ id }) => id)).toEqual([
      'good',
    ]);
  });

  it('replays human content after a PR update from the actual mixed text/image provider prompt', async () => {
    const { dispatcher, sendSessionMessage, backgroundDelivery } = harness();
    const human = enqueue('Human request\n\nSecond paragraph');
    human.attachments = [
      {
        id: 'image',
        name: 'image.png',
        type: 'image/png',
        size: 67,
        contentType: 'image',
        data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      },
    ];
    const pr: QueuedMessage = {
      ...human,
      id: 'pr-event-before-image',
      attachments: undefined,
      text: '<!-- factory-factory-pr-event:before-image -->\nPR failed',
      source: { type: 'pr_event', request: { workspaceId: 'w', prId: 'p', bindingRevision: 1 } },
    };
    // A busy PR-only send can be restored in front of a human message arriving mid-send.
    sessionDomainService.requeueFront('session', pr);
    backgroundDelivery.prepare.mockResolvedValue(preparedDelivery);
    await dispatcher.tryDispatchNextMessage('session');
    const content = sendSessionMessage.mock.calls[0]?.[1];
    if (!Array.isArray(content)) {
      throw new Error('Expected text/image provider blocks');
    }
    const restored = buildTranscriptFromHistory([
      {
        type: 'user',
        uuid: 'provider-id',
        content: content
          .filter((item) => item.type === 'text')
          .map((item) => item.text)
          .join('\n'),
        attachments: human.attachments,
        timestamp: human.timestamp,
      },
    ]);
    expect(restored).toHaveLength(2);
    expect(restored[0]).toMatchObject({
      source: 'agent',
      message: { type: 'pr_update', text: pr.text },
    });
    expect(restored[1]).toMatchObject({
      source: 'user',
      text: human.text,
      attachments: human.attachments,
    });
  });

  it('dispatches human messages while a PR batch is blocked', async () => {
    const { dispatcher, sendSessionMessage, backgroundDelivery } = harness();
    const first = enqueue('first');
    enqueue('second');
    const pr: QueuedMessage = {
      ...first,
      id: 'pr-event-blocked',
      source: { type: 'pr_event', request: { workspaceId: 'w', prId: 'p', bindingRevision: 1 } },
    };
    sessionDomainService.enqueue('session', pr);
    backgroundDelivery.prepare.mockResolvedValue({ status: 'blocked', reason: 'busy' });
    await dispatcher.tryDispatchNextMessage('session');
    expect(sendSessionMessage).toHaveBeenCalledExactlyOnceWith(
      'session',
      'first\n\nsecond',
      expect.any(Array)
    );
    expect(sessionDomainService.peekNextMessage('session')).toBe(pr);
    expect(backgroundDelivery.complete).not.toHaveBeenCalled();
  });

  it('does not send any member when the session stops during batch configuration', async () => {
    const { dispatcher, sendSessionMessage, configureQueuedMessage, stop } = harness();
    enqueue('first');
    enqueue('second');
    const fail = vi.spyOn(sessionDomainService, 'failMessage');
    configureQueuedMessage.mockImplementation((_id, message) => {
      stop();
      return Promise.resolve(message.settings);
    });
    await dispatcher.tryDispatchNextMessage('session');
    expect(sendSessionMessage).not.toHaveBeenCalled();
    expect(fail.mock.calls.map(([, message]) => message.id).sort()).toEqual(['first', 'second']);
    expect(sessionDomainService.getTranscriptSnapshot('session')).toEqual([]);
  });

  it('releases a validated PR claim when stop wins before the batch is submitted', async () => {
    const { dispatcher, sendSessionMessage, backgroundDelivery, stop } = harness();
    const human = enqueue('human');
    const pr: QueuedMessage = {
      ...human,
      id: 'pr-event-stop-after-validation',
      source: { type: 'pr_event', request: { workspaceId: 'w', prId: 'p', bindingRevision: 1 } },
    };
    sessionDomainService.enqueue('session', pr);
    backgroundDelivery.prepare.mockResolvedValue(preparedDelivery);
    backgroundDelivery.validate.mockImplementation(() => {
      // Stop after the individual validator returns true, before the batch resumes.
      queueMicrotask(() => queueMicrotask(stop));
      return Promise.resolve(true);
    });
    await dispatcher.tryDispatchNextMessage('session');
    expect(sendSessionMessage).not.toHaveBeenCalled();
    expect(backgroundDelivery.fail).toHaveBeenCalledExactlyOnceWith(
      pr,
      expect.any(Error),
      'cancelled'
    );
  });

  it('retries the surviving batch when a human message is cancelled during PR preparation', async () => {
    const { dispatcher, sendSessionMessage, backgroundDelivery } = harness();
    const first = enqueue('first');
    const cancelled = enqueue('cancelled');
    const pr: QueuedMessage = {
      ...first,
      id: 'pr-event-race',
      source: { type: 'pr_event', request: { workspaceId: 'w', prId: 'p', bindingRevision: 1 } },
    };
    sessionDomainService.enqueue('session', pr);
    const preparationStarted = deferred();
    const preparing = deferred();
    backgroundDelivery.prepare
      .mockImplementationOnce(async () => {
        preparationStarted.resolve();
        await preparing.promise;
        pr.text = 'PR facts';
        return preparedDelivery;
      })
      .mockResolvedValue(preparedDelivery);
    const dispatch = dispatcher.tryDispatchNextMessage('session');
    await preparationStarted.promise;
    expect(backgroundDelivery.prepare).toHaveBeenCalledOnce();
    sessionDomainService.removeQueuedMessage('session', cancelled.id);
    preparing.resolve();
    await dispatch;
    expect(sendSessionMessage).toHaveBeenCalledExactlyOnceWith(
      'session',
      'first\n\nPR facts',
      expect.any(Array)
    );
    expect(sessionDomainService.getQueueLength('session')).toBe(0);
    expect(backgroundDelivery.fail.mock.calls.every((call) => call[2] !== 'cancelled')).toBe(true);
  });

  it('dispatches the human batch even if refreshing PR facts throws', async () => {
    const { dispatcher, sendSessionMessage, backgroundDelivery } = harness();
    const first = enqueue('first');
    enqueue('second');
    const pr: QueuedMessage = {
      ...first,
      id: 'pr-event-refresh-error',
      source: { type: 'pr_event', request: { workspaceId: 'w', prId: 'p', bindingRevision: 1 } },
    };
    sessionDomainService.enqueue('session', pr);
    backgroundDelivery.prepare.mockRejectedValue(new Error('GitHub unavailable'));
    await dispatcher.tryDispatchNextMessage('session');
    expect(sendSessionMessage).toHaveBeenCalledExactlyOnceWith(
      'session',
      'first\n\nsecond',
      expect.any(Array)
    );
    expect(sessionDomainService.peekNextMessage('session')).toBe(pr);
  });

  it('retains successfully sent human messages if acknowledging the PR delivery fails', async () => {
    const { dispatcher, sendSessionMessage, backgroundDelivery } = harness();
    const first = enqueue('first');
    const pr: QueuedMessage = {
      ...first,
      id: 'pr-event-settlement-error',
      source: { type: 'pr_event', request: { workspaceId: 'w', prId: 'p', bindingRevision: 1 } },
      text: 'PR facts',
    };
    sessionDomainService.enqueue('session', pr);
    backgroundDelivery.prepare.mockResolvedValue(preparedDelivery);
    backgroundDelivery.complete.mockRejectedValue(new Error('database unavailable'));
    const fail = vi.spyOn(sessionDomainService, 'failMessage');
    await dispatcher.tryDispatchNextMessage('session');
    expect(sendSessionMessage).toHaveBeenCalledExactlyOnceWith(
      'session',
      'first\n\nPR facts',
      expect.any(Array)
    );
    expect(fail).not.toHaveBeenCalled();
    expect(backgroundDelivery.fail).not.toHaveBeenCalled();
    expect(sessionDomainService.getTranscriptSnapshot('session').map(({ id }) => id)).toEqual([
      first.id,
      pr.id,
    ]);
  });

  it('holds every notification claim until the combined turn is received and acknowledges each one', async () => {
    const delivered = new Set<string>();
    const notifications = new SessionNotificationDeliveryService({
      notificationPort: {
        listPendingForDelivery: async () => [],
        findForDelivery: async (id) => ({ deliveredAt: delivered.has(id) ? new Date() : null }),
        markDelivered: (ids) => {
          ids.forEach((id) => delivered.add(id));
          return Promise.resolve();
        },
      },
      queuePort: sessionDomainService,
      transcriptPort: {
        getTranscriptSnapshot: (id) => sessionDomainService.getTranscriptSnapshot(id),
        getHistoryHydrationSource: () => 'none',
        appendClaudeEvent: () => 0,
      },
      deltaPort: sessionDomainService,
    });
    const { dispatcher, sendSessionMessage } = harness('allowed', notifications);
    enqueue('human');
    enqueue('workspace-notification-one');
    enqueue('workspace-notification-two');
    const sending = pendingCall();
    sendSessionMessage.mockImplementationOnce(sending.invoke);
    const dispatch = dispatcher.tryDispatchNextMessage('session');
    await sending.started;
    expect(sendSessionMessage).toHaveBeenCalledOnce();
    expect(
      notifications.claimForDispatch('other-session', 'workspace-notification-one').status
    ).toBe('duplicate');
    expect(
      notifications.claimForDispatch('other-session', 'workspace-notification-two').status
    ).toBe('duplicate');
    expect(delivered.size).toBe(0);
    sending.resolve();
    await dispatch;
    expect([...delivered].sort()).toEqual(['one', 'two']);
    expect(sessionDomainService.getQueueLength('session')).toBe(0);
  });

  it('retains fresh background details already finalized by a failed prompt', async () => {
    const { dispatcher, sendSessionMessage } = harness();
    enqueue('follow-up');
    sendSessionMessage.mockImplementation(() => {
      sessionDomainService.setRuntimeSnapshot('session', {
        phase: 'error',
        processState: 'alive',
        activity: 'IDLE',
        errorMessage: 'Provider failed',
        updatedAt: '2026-10-28T00:00:00.000Z',
        work: {
          promptInFlight: false,
          backgroundTasks: [{ id: 'preview', name: 'pnpm storybook', kind: 'shell' }],
          runningSubagents: 0,
          activeGoals: 0,
        },
      });
      return Promise.reject(new Error('Provider failed'));
    });
    await dispatcher.tryDispatchNextMessage('session');
    expect(sessionDomainService.getRuntimeSnapshot('session')).toMatchObject({
      phase: 'error',
      errorMessage: 'Provider failed',
      work: { promptInFlight: false, backgroundTasks: [{ name: 'pnpm storybook' }] },
    });
  });

  it('dispatches a follow-up while background activity keeps the session working', async () => {
    // A long-lived shell, child agent, or goal must not own the parent's prompt slot.
    const { dispatcher, runtimeManager, sendSessionMessage } = harness();
    runtimeManager.isSessionWorking.mockReturnValue(true);
    const message = enqueue('follow-up');

    await dispatcher.tryDispatchNextMessage('session');

    expect(sendSessionMessage).toHaveBeenCalledExactlyOnceWith(
      'session',
      'follow-up',
      expect.any(Array)
    );
    expect(sessionDomainService.peekNextMessage('session')).toBeUndefined();
    expect(sessionDomainService.getTranscriptSnapshot('session')).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: message.id })])
    );
  });

  it('keeps a message queued until the active prompt finishes even if display activity is stale', async () => {
    const { dispatcher, runtimeManager, sendSessionMessage } = harness();
    runtimeManager.isSessionPromptInFlight.mockReturnValue(true);
    const message = enqueue('next-turn');

    await dispatcher.tryDispatchNextMessage('session');
    expect(sendSessionMessage).not.toHaveBeenCalled();
    expect(sessionDomainService.peekNextMessage('session')).toBe(message);

    runtimeManager.isSessionPromptInFlight.mockReturnValue(false);
    await dispatcher.tryDispatchNextMessage('session');
    expect(sendSessionMessage).toHaveBeenCalledExactlyOnceWith(
      'session',
      'next-turn',
      expect.any(Array)
    );
  });

  it('keeps the queued message visible until startup finishes across repeated dispatch requests', async () => {
    const { dispatcher, startup, sendSessionMessage } = harness();
    const message = enqueue('first');
    const starting = deferred();
    const started = deferred();
    startup.getSessionClient.mockReturnValue(undefined);
    startup.getOrCreateSessionClient.mockImplementation(async () => {
      starting.resolve();
      await started.promise;
      startup.getSessionClient.mockReturnValue(fakeClient);
      return fakeClient;
    });
    const pending = dispatcher.tryDispatchNextMessage('session');
    await starting.promise;
    expect(startup.getOrCreateSessionClient).toHaveBeenCalledOnce();
    await dispatcher.tryDispatchNextMessage('session');
    expect(sessionDomainService.peekNextMessage('session')).toBe(message);
    expect(sendSessionMessage).not.toHaveBeenCalled();
    started.resolve();
    await pending;
    expect(sendSessionMessage).toHaveBeenCalledExactlyOnceWith(
      'session',
      'first',
      expect.any(Array)
    );
    expect(sessionDomainService.peekNextMessage('session')).toBeUndefined();
  });

  it('uses newer accepted settings before starting a stopped session for an older queued turn', async () => {
    const { dispatcher, startup, resolveQueuedMessageSettings } = harness();
    enqueue('stopped-follow-up');
    startup.getSessionClient.mockReturnValue(undefined);
    startup.getOrCreateSessionClient.mockImplementation(() => {
      startup.getSessionClient.mockReturnValue(fakeClient);
      return Promise.resolve(fakeClient);
    });
    resolveQueuedMessageSettings.mockImplementation((_id, message) => ({
      ...message.settings,
      selectedModel: 'newer-model',
      reasoningEffort: 'high',
      planModeEnabled: true,
    }));
    await dispatcher.tryDispatchNextMessage('session');
    expect(startup.getOrCreateSessionClient).toHaveBeenCalledWith('session', {
      thinkingEnabled: false,
      planModeEnabled: true,
      model: 'newer-model',
      reasoningEffort: 'high',
    });
  });

  it('rechecks the prompt slot when another turn starts during auto-start', async () => {
    const { dispatcher, startup, runtimeManager, sendSessionMessage } = harness();
    const message = enqueue('follow-up');
    startup.getSessionClient.mockReturnValue(undefined);
    startup.getOrCreateSessionClient.mockImplementation(() => {
      startup.getSessionClient.mockReturnValue(fakeClient);
      runtimeManager.isSessionPromptInFlight.mockReturnValue(true);
      return Promise.resolve(fakeClient);
    });

    await dispatcher.tryDispatchNextMessage('session');

    expect(sessionDomainService.peekNextMessage('session')).toBe(message);
    expect(sendSessionMessage).not.toHaveBeenCalled();
    runtimeManager.isSessionPromptInFlight.mockReturnValue(false);
    await dispatcher.tryDispatchNextMessage('session');
    expect(sendSessionMessage).toHaveBeenCalledExactlyOnceWith(
      'session',
      'follow-up',
      expect.any(Array)
    );
  });

  it('does not let an old completion unlock a replacement dispatch after lifecycle reset', async () => {
    const { dispatcher, sendSessionMessage, stop } = harness();
    const first = pendingCall();
    const second = pendingCall();
    sendSessionMessage.mockImplementationOnce(first.invoke).mockImplementationOnce(second.invoke);
    enqueue('first');
    const oldDispatch = dispatcher.tryDispatchNextMessage('session');
    await first.started;
    expect(sendSessionMessage).toHaveBeenCalledTimes(1);
    stop();
    dispatcher.resetDispatchState('session');
    enqueue('second');
    const replacement = dispatcher.tryDispatchNextMessage('session');
    await second.started;
    expect(sendSessionMessage).toHaveBeenCalledTimes(2);
    first.resolve();
    await oldDispatch;
    const third = enqueue('third');
    await dispatcher.tryDispatchNextMessage('session');
    expect(sendSessionMessage).toHaveBeenCalledTimes(2);
    expect(sessionDomainService.peekNextMessage('session')).toBe(third);
    second.resolve();
    await replacement;
    await dispatcher.tryDispatchNextMessage('session');
    expect(sendSessionMessage.mock.calls).toEqual([
      ['session', 'first', expect.any(Array)],
      ['session', 'second', expect.any(Array)],
      ['session', 'third', expect.any(Array)],
    ]);
  });

  it('preserves manual resume across dispatch requests and preserves it when dispatch state resets', async () => {
    const { dispatcher, sendSessionMessage } = harness('manual_resume');
    const message = enqueue('first');
    await dispatcher.tryDispatchNextMessage('session');
    expect(sessionDomainService.peekNextMessage('session')).toBe(message);
    dispatcher.setManualDispatchResume('session', true);
    await dispatcher.tryDispatchNextMessage('session');
    dispatcher.resetDispatchState('session');
    enqueue('second');
    await dispatcher.tryDispatchNextMessage('session');
    dispatcher.setManualDispatchResume('session', false);
    const third = enqueue('third');
    await dispatcher.tryDispatchNextMessage('session');
    expect(sendSessionMessage.mock.calls).toEqual([
      ['session', 'first', expect.any(Array)],
      ['session', 'second', expect.any(Array)],
    ]);
    expect(sessionDomainService.peekNextMessage('session')).toBe(third);
  });

  it('shares busy backoff and cancels its retry timer through dispatch-state reset', async () => {
    vi.useFakeTimers();
    const { dispatcher, sendSessionMessage } = harness();
    sendSessionMessage.mockRejectedValueOnce(
      new Error('A turn is already in progress for this session')
    );
    const message = enqueue('first');
    await dispatcher.tryDispatchNextMessage('session');
    await dispatcher.tryDispatchNextMessage('session');
    expect(sendSessionMessage).toHaveBeenCalledOnce();
    expect(sessionDomainService.peekNextMessage('session')).toBe(message);
    await vi.advanceTimersByTimeAsync(999);
    expect(sendSessionMessage).toHaveBeenCalledOnce();
    dispatcher.resetDispatchState('session');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sendSessionMessage).toHaveBeenCalledOnce();
    await dispatcher.tryDispatchNextMessage('session');
    expect(sendSessionMessage).toHaveBeenCalledTimes(2);
  });
});

describe('explicit queued-message steering', () => {
  it('keeps the steered message visible after every published delta until committed', async () => {
    const h = harness();
    h.runtimeManager.isSessionPromptInFlight.mockReturnValue(true);
    enqueue('first');
    enqueue('selected');
    const publish = vi.spyOn(sessionEventBus, 'publishToSession');
    await h.dispatcher.steerQueuedMessage('session', 'selected');
    const payloads = publish.mock.calls.map(([, payload]) => payload);
    const states = visibleIdsAfterEachEvent(payloads, ['first', 'selected']);
    expect(states.length).toBeGreaterThan(0);
    for (const { visible } of states) {
      expect([...visible].sort()).toEqual(['first', 'selected']);
    }
    expect(states.at(-1)).toMatchObject({ queued: ['first'], committed: ['selected'] });
  });

  it('injects only the selected queued message while the original turn remains active', async () => {
    const h = harness();
    h.runtimeManager.isSessionPromptInFlight.mockReturnValue(true);
    const first = enqueue('first');
    const selected = enqueue('selected');
    await h.dispatcher.steerQueuedMessage('session', selected.id);
    expect(h.steerSessionMessage).toHaveBeenCalledWith('session', 'selected', expect.any(Array));
    expect(h.sendSessionMessage).not.toHaveBeenCalled();
    expect(h.configureQueuedMessage).not.toHaveBeenCalled();
    expect(sessionDomainService.getQueueSnapshot('session')).toEqual([first]);
    expect(sessionDomainService.getTranscriptSnapshot('session').map(({ id }) => id)).toEqual([
      selected.id,
    ]);
  });

  it('leaves failed steering queued and does not turn it into a message rejection', async () => {
    const h = harness();
    h.runtimeManager.isSessionPromptInFlight.mockReturnValue(true);
    const selected = enqueue('selected');
    h.steerSessionMessage.mockRejectedValueOnce(new Error('provider refused'));
    await expect(h.dispatcher.steerQueuedMessage('session', selected.id)).rejects.toThrow(
      'provider refused'
    );
    expect(sessionDomainService.getQueueSnapshot('session')).toEqual([selected]);
    expect(sessionDomainService.getTranscriptSnapshot('session')).toEqual([]);
  });

  it('keeps host ownership when the provider reports an idle race', async () => {
    const h = harness();
    h.runtimeManager.isSessionPromptInFlight.mockReturnValue(true);
    const selected = enqueue('selected');
    h.steerSessionMessage.mockResolvedValueOnce({ outcome: 'promptRequired' });
    const resuming = vi.spyOn(h.dispatcher, 'tryDispatchNextMessage');
    await h.dispatcher.steerQueuedMessage('session', selected.id);
    expect(sessionDomainService.getQueueSnapshot('session')).toEqual([selected]);
    expect(h.sendSessionMessage).not.toHaveBeenCalled();
    h.runtimeManager.isSessionPromptInFlight.mockReturnValue(false);
    await h.dispatcher.tryDispatchNextMessage('session');
    await resuming.mock.results[0]?.value;
    expect(h.sendSessionMessage).toHaveBeenCalledExactlyOnceWith(
      'session',
      'selected',
      expect.any(Array)
    );
  });

  it('blocks duplicate steering and normal dispatch until the steer settles', async () => {
    const h = harness();
    h.runtimeManager.isSessionPromptInFlight.mockReturnValue(true);
    const selected = enqueue('selected');
    const sending = pendingCall<{ outcome: 'injected' }>();
    h.steerSessionMessage.mockImplementationOnce(sending.invoke);
    const steer = h.dispatcher.steerQueuedMessage('session', selected.id);
    await sending.started;
    expect(h.steerSessionMessage).toHaveBeenCalledOnce();
    const duplicate = h.dispatcher.steerQueuedMessage('session', selected.id);
    h.runtimeManager.isSessionPromptInFlight.mockReturnValue(false);
    await h.dispatcher.tryDispatchNextMessage('session');
    expect(h.sendSessionMessage).not.toHaveBeenCalled();
    sending.resolve({ outcome: 'injected' });
    await Promise.all([steer, duplicate]);
    expect(h.steerSessionMessage).toHaveBeenCalledOnce();
    expect(sessionDomainService.getQueueSnapshot('session')).toEqual([]);
  });

  it('does not steer slash commands or background messages', async () => {
    const h = harness();
    h.runtimeManager.isSessionPromptInFlight.mockReturnValue(true);
    const command = enqueue('/compact');
    const background = enqueue('pr-event-hidden');
    const notification = enqueue('workspace-notification-hidden');
    for (const message of [command, background, notification]) {
      await expect(h.dispatcher.steerQueuedMessage('session', message.id)).rejects.toThrow(
        'Only ordinary queued human messages can be steered'
      );
    }
    expect(h.steerSessionMessage).not.toHaveBeenCalled();
    expect(sessionDomainService.getQueueLength('session')).toBe(3);
  });
});

it('does not resend accepted steering after a stop-generation change', async () => {
  const h = harness();
  h.runtimeManager.isSessionPromptInFlight.mockReturnValue(true);
  const selected = enqueue('selected');
  const sending = pendingCall<{ outcome: 'injected' }>();
  h.steerSessionMessage.mockImplementationOnce(sending.invoke);
  const steer = h.dispatcher.steerQueuedMessage('session', selected.id);
  await sending.started;
  expect(h.steerSessionMessage).toHaveBeenCalledOnce();
  h.stop();
  sending.resolve({ outcome: 'injected' });
  await steer;
  expect(sessionDomainService.hasQueuedMessage('session', selected.id)).toBe(false);
  expect(h.sendSessionMessage).not.toHaveBeenCalled();
});

it('preserves validated attachments when steering a selected message', async () => {
  const h = harness();
  h.runtimeManager.isSessionPromptInFlight.mockReturnValue(true);
  const selected = enqueue('selected');
  selected.attachments = [
    {
      id: 'a',
      name: 'notes.txt',
      type: 'text/plain',
      size: 7,
      data: 'context',
      contentType: 'text',
    },
  ];
  await h.dispatcher.steerQueuedMessage('session', selected.id);
  expect(h.steerSessionMessage).toHaveBeenCalledWith(
    'session',
    expect.stringContaining('[Pasted content: notes.txt]\ncontext'),
    expect.any(Array)
  );
});

it('wakes normal queue delivery if the turn completes before a failed steer settles', async () => {
  const h = harness();
  h.runtimeManager.isSessionPromptInFlight.mockReturnValue(true);
  const selected = enqueue('selected');
  const sending = deferred();
  const pending = deferred();
  h.steerSessionMessage.mockImplementationOnce(async () => {
    sending.resolve();
    await pending.promise;
    throw new Error('steer refused');
  });
  const steer = h.dispatcher.steerQueuedMessage('session', selected.id);
  await sending.promise;
  expect(h.steerSessionMessage).toHaveBeenCalledOnce();
  h.runtimeManager.isSessionPromptInFlight.mockReturnValue(false);
  await h.dispatcher.tryDispatchNextMessage('session');
  const resume = vi.spyOn(h.dispatcher, 'tryDispatchNextMessage');
  pending.resolve();
  await expect(steer).rejects.toThrow('steer refused');
  expect(resume).toHaveBeenCalledExactlyOnceWith('session');
  await resume.mock.results[0]?.value;
  expect(h.sendSessionMessage).toHaveBeenCalledExactlyOnceWith(
    'session',
    'selected',
    expect.any(Array)
  );
});

it('releases stale steering ownership on stop so a replacement turn can dispatch', async () => {
  const h = harness();
  h.runtimeManager.isSessionPromptInFlight.mockReturnValue(true);
  const selected = enqueue('selected');
  const sending = pendingCall<{ outcome: 'injected' }>();
  h.steerSessionMessage.mockImplementationOnce(sending.invoke);
  const steer = h.dispatcher.steerQueuedMessage('session', selected.id);
  await sending.started;
  expect(h.steerSessionMessage).toHaveBeenCalledOnce();
  h.stop();
  sessionDomainService.clearQueuedWork('session');
  enqueue('new-input');
  h.dispatcher.resetDispatchState('session');
  h.runtimeManager.isSessionPromptInFlight.mockReturnValue(false);
  await h.dispatcher.tryDispatchNextMessage('session');
  const dispatched = h.sendSessionMessage.mock.calls.length;
  sending.resolve({ outcome: 'injected' });
  await steer;
  expect(dispatched).toBe(1);
  expect(h.sendSessionMessage).toHaveBeenCalledExactlyOnceWith(
    'session',
    'new-input',
    expect.any(Array)
  );
  expect(sessionDomainService.getTranscriptSnapshot('session').map(({ id }) => id)).toEqual([
    'new-input',
  ]);
});

it('reports a conflicting steer for another queued message instead of silently ignoring it', async () => {
  const h = harness();
  h.runtimeManager.isSessionPromptInFlight.mockReturnValue(true);
  const selected = enqueue('selected');
  const other = enqueue('other');
  const sending = pendingCall<{ outcome: 'injected' }>();
  h.steerSessionMessage.mockImplementationOnce(sending.invoke);
  const steer = h.dispatcher.steerQueuedMessage('session', selected.id);
  await sending.started;
  expect(h.steerSessionMessage).toHaveBeenCalledOnce();
  const conflicting = h.dispatcher.steerQueuedMessage('session', other.id);
  sending.resolve({ outcome: 'injected' });
  await expect(conflicting).rejects.toThrow('Another queued message is being steered');
  await steer;
  expect(sessionDomainService.hasQueuedMessage('session', other.id)).toBe(true);
});

it('does not dispatch an earlier message when a stale steer selects a later queued message', async () => {
  const h = harness();
  const first = enqueue('first');
  const selected = enqueue('selected');
  await expect(h.dispatcher.steerQueuedMessage('session', selected.id)).rejects.toThrow(
    'No active turn to steer'
  );
  expect(h.sendSessionMessage).not.toHaveBeenCalled();
  expect(sessionDomainService.getQueueSnapshot('session')).toEqual([first, selected]);
});

it('retains timed-out steering without automatically restarting and resending it', async () => {
  const h = harness();
  h.runtimeManager.isSessionPromptInFlight.mockReturnValue(true);
  const selected = enqueue('selected');
  h.steerSessionMessage.mockImplementationOnce(() => {
    h.runtimeManager.isSessionPromptInFlight.mockReturnValue(false);
    return Promise.reject(new AcpSteeringTimeoutError());
  });
  await expect(h.dispatcher.steerQueuedMessage('session', selected.id)).rejects.toThrow(
    'timed out'
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(h.sendSessionMessage).not.toHaveBeenCalled();
  expect(sessionDomainService.getQueueSnapshot('session')).toEqual([selected]);
  // The claim is released so a later user-triggered delivery can proceed.
  await h.dispatcher.tryDispatchNextMessage('session');
  expect(h.sendSessionMessage).toHaveBeenCalledExactlyOnceWith(
    'session',
    'selected',
    expect.any(Array)
  );
});

it('a real busy retry timer rechecks the event fence before dequeue or startup', async () => {
  vi.useFakeTimers();
  let fenced = false;
  const h = harness('allowed', undefined, {
    assertOrdinary: () => (fenced ? Promise.reject(new Error('fenced')) : Promise.resolve()),
  });
  h.sendSessionMessage.mockRejectedValueOnce(
    new Error('A turn is already in progress for this session')
  );
  const message = enqueue('retry');
  await h.dispatcher.tryDispatchNextMessage('session');
  expect(h.sendSessionMessage).toHaveBeenCalledOnce();
  const dequeue = vi.spyOn(sessionDomainService, 'dequeueNext');
  fenced = true;
  h.startup.getSessionClient.mockReturnValue(undefined);
  await vi.advanceTimersByTimeAsync(1001);
  expect(dequeue).not.toHaveBeenCalled();
  expect(h.startup.getOrCreateSessionClient).not.toHaveBeenCalled();
  expect(h.sendSessionMessage).toHaveBeenCalledOnce();
  expect(sessionDomainService.peekNextMessage('session')).toBe(message);
});
