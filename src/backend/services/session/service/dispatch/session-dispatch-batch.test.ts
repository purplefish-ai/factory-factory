import { afterEach, expect, it, vi } from 'vitest';
import { sessionEventBus } from '@/backend/services/session/service/event-bus/session-event-bus';
import { sessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import type { QueuedMessage } from '@/shared/acp-protocol';
import { collectDispatchBatch, dispatchCollectedBatch } from './session-dispatch-batch';
import { enqueue, harness, pendingCall } from './session-dispatch-harness.test-helpers';
import { visibleIdsAfterEachEvent } from './session-dispatch-visibility.test-helpers';
import type { SessionDispatchNotificationDeliveryService } from './session-dispatch.types';

afterEach(() => {
  sessionDomainService.clearAllSessions();
  vi.restoreAllMocks();
});

it.each(['hello', '/compact'])(
  'retries collection when the selected %s object is no longer the head',
  async (text) => {
    const first: QueuedMessage = {
      id: 'first',
      text,
      timestamp: '2026-11-02T00:00:00Z',
      settings: {
        selectedModel: null,
        reasoningEffort: null,
        thinkingEnabled: false,
        planModeEnabled: false,
      },
    };
    const replacement = { ...first };
    sessionDomainService.enqueue('session', replacement);
    const claimForDispatch = vi.fn(() => ({ status: 'not_notification' as const }));
    const notifications: SessionDispatchNotificationDeliveryService = {
      configureRetry: () => undefined,
      recoverSession: async () => undefined,
      captureMailSignalReceipt: () => null,
      isMailSignalQuarantined: () => false,
      isOwnedMailSignal: () => false,
      claimForDispatch,
      isAlreadyDelivered: async () => false,
      acknowledgeSuccessfulDispatch: async () => undefined,
      recoverPending: async () => ({ dispatchableCount: 0 }),
      resetSession: () => undefined,
      removeDuplicateFromQueue: () => false,
      isNotificationMessage: () => false,
    };
    const prepareBackground = vi.fn(async () => true);

    const batch = await collectDispatchBatch({
      sessionId: 'session',
      first,
      notifications,
      prepareBackground,
      isCurrent: () => true,
    });

    expect(batch).toMatchObject({ status: 'retry' });
    expect(prepareBackground).not.toHaveBeenCalled();
    expect(claimForDispatch).not.toHaveBeenCalled();
    expect(sessionDomainService.peekNextMessage('session')).toBe(replacement);
    expect(sessionDomainService.getQueueLength('session')).toBe(1);
    batch.release();
  }
);

it('shows the claimed batch in replay and queue updates while provider configuration is pending', async () => {
  const h = harness();
  const first = enqueue('first');
  const second = enqueue('second');
  const gate = pendingCall<QueuedMessage['settings']>();
  h.configureQueuedMessage.mockImplementationOnce(gate.invoke);
  const run = h.dispatcher.tryDispatchNextMessage('session');
  await gate.started;
  try {
    const publish = vi.spyOn(sessionEventBus, 'publishToSession');
    enqueue('late');
    const replay = sessionDomainService.prepareLoad(
      'session',
      sessionDomainService.getRuntimeSnapshot('session')
    );
    const ids = replay.replayEvents.flatMap((event) =>
      event.type === 'message_state_changed' && event.newState === 'ACCEPTED' ? [event.id] : []
    );
    expect(ids).toEqual(['first', 'second', 'late']);
    expect(
      visibleIdsAfterEachEvent(
        publish.mock.calls.map(([, frame]) => frame),
        ['first', 'second']
      ).at(-1)?.visible
    ).toEqual(['first', 'second', 'late']);
    expect(h.sendSessionMessage).not.toHaveBeenCalled();
  } finally {
    gate.resolve(second.settings);
    await run;
  }
  expect(h.sendSessionMessage).toHaveBeenCalledExactlyOnceWith(
    'session',
    'first\n\nsecond',
    expect.any(Array)
  );
  expect(sessionDomainService.getTranscriptSnapshot('session').map(({ id }) => id)).toEqual([
    first.id,
    second.id,
  ]);
});

it('keeps both preparing batches visible when a stopped generation overlaps its successor', async () => {
  const h = harness();
  const first = enqueue('old');
  const oldGate = pendingCall<QueuedMessage['settings']>();
  const newGate = pendingCall<QueuedMessage['settings']>();
  h.configureQueuedMessage
    .mockImplementationOnce(oldGate.invoke)
    .mockImplementationOnce(newGate.invoke);
  const oldRun = h.dispatcher.tryDispatchNextMessage('session');
  await oldGate.started;
  h.stop();
  h.dispatcher.resetDispatchState('session');
  const next = enqueue('new');
  const newRun = h.dispatcher.tryDispatchNextMessage('session');
  await newGate.started;
  const queuedIds = () =>
    sessionDomainService
      .prepareLoad('session', sessionDomainService.getRuntimeSnapshot('session'))
      .replayEvents.flatMap((event) =>
        event.type === 'message_state_changed' && event.newState === 'ACCEPTED' ? [event.id] : []
      );
  try {
    expect(queuedIds()).toEqual(['old', 'new']);
    oldGate.resolve(first.settings);
    await oldRun;
    expect(queuedIds()).toEqual(['new']);
  } finally {
    oldGate.resolve(first.settings);
    newGate.resolve(next.settings);
    await Promise.all([oldRun, newRun]);
  }
  expect(h.sendSessionMessage).toHaveBeenCalledExactlyOnceWith('session', 'new', expect.any(Array));
});

it('does not enter the provider after a durable selection disappears before claim', async () => {
  const h = harness();
  const message = enqueue('human');
  message.durable = { generation: 'g', revision: 0, groupId: null };
  const entered = vi.fn();
  h.sendSessionMessage.mockImplementationOnce(async (id, _content, _provenance, guard) => {
    sessionDomainService.takeQueuedMessages(id, [message]);
    guard?.onBeforePromptSend?.();
    entered();
  });
  await h.dispatcher.tryDispatchNextMessage('session');
  expect(h.sendSessionMessage).toHaveBeenCalledOnce();
  expect(entered).not.toHaveBeenCalled();
  expect(sessionDomainService.getTranscriptSnapshot('session')).toEqual([]);
});

it('cancels prepared PR delivery when a mixed durable send stops', async () => {
  const h = harness();
  const human = enqueue('human');
  human.durable = { generation: 'g', revision: 0, groupId: null };
  const pr = enqueue('pr');
  pr.source = { type: 'pr_event', request: { workspaceId: 'w', prId: 'p', bindingRevision: 1 } };
  let current = true;
  const error = new Error('stopped');
  await dispatchCollectedBatch({
    sessionId: 'session',
    batch: { messages: [human, pr], status: 'ready', release: vi.fn() },
    backgroundDelivery: h.backgroundDelivery,
    isCurrent: () => current,
    send: async () => {
      current = false;
      throw error;
    },
    onError: vi.fn(),
    onSuccess: vi.fn(),
  });
  expect(h.backgroundDelivery.fail).toHaveBeenCalledWith(pr, error, 'cancelled');
});
