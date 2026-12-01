import { beforeEach, expect, it, vi } from 'vitest';
import { createSlackFollowupDispatch } from './slack-followup-dispatch.orchestrator';

const warn = vi.hoisted(() => vi.fn());
vi.mock('@/backend/services/logger.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/backend/services/logger.service')>();
  return {
    ...actual,
    createLogger: (component: string) => {
      const logger = actual.createLogger(component);
      return component === 'slack-followup-dispatch' ? Object.assign(logger, { warn }) : logger;
    },
  };
});

beforeEach(() => {
  warn.mockClear();
});

function fixture() {
  const item = {
    id: 'reply-inbox-id',
    bindingId: 'thread-binding-id',
    runId: 'original-run',
    sessionId: 'original-session',
    actorId: 'U123',
    sourceUrl: 'https://app.slack.com/archives/C123/p1700000000000001',
    text: '/review\nCan you check the retry?',
  };
  const handle = {};
  const route = {
    id: item.bindingId,
    runId: item.runId,
    sessionId: item.sessionId,
  };
  const inbox = {
    claimNext: vi
      .fn<() => Promise<typeof item | null>>()
      .mockResolvedValueOnce(item)
      .mockResolvedValue(null),
    authorize: vi.fn<() => Promise<typeof route | null>>().mockResolvedValue(route),
    renew: vi.fn().mockResolvedValue(true),
    settle: vi.fn().mockResolvedValue(undefined),
  };
  const ports = {
    inbox,
    readyRuntime: vi.fn<() => object | null>().mockReturnValue(handle),
    send: vi
      .fn<
        (
          sessionId: string,
          text: string,
          guard: {
            check(): Promise<void>;
            assertCurrent(): void;
            onBeforePromptSend(): void;
          }
        ) => Promise<void>
      >()
      .mockImplementation(async (_sessionId, _text, guard) => {
        await guard.check();
        guard.assertCurrent();
        guard.onBeforePromptSend();
      }),
  };
  const dispatcher = createSlackFollowupDispatch(ports);
  return { ...ports, dispatcher, item, route, signal: new AbortController().signal };
}

it('sends Slack text as attributed input to the original ready session', async () => {
  const h = fixture();
  await h.dispatcher.run(h.signal);
  await vi.waitFor(() =>
    expect(h.inbox.settle).toHaveBeenCalledWith(
      h.item,
      {
        status: 'DELIVERED',
        reason: null,
      },
      expect.any(Date)
    )
  );
  expect(h.send).toHaveBeenCalledExactlyOnceWith(
    h.item.sessionId,
    expect.stringContaining('U123'),
    expect.anything()
  );
  const text = h.send.mock.calls[0]?.[1];
  expect(text).toContain(h.item.sourceUrl);
  expect(text).toContain(JSON.stringify(h.item.text));
  expect(text).not.toMatch(/^\s*\//);
});

it('holds the durable reply when the original session cannot accept the next turn', async () => {
  const h = fixture();
  h.readyRuntime.mockReturnValue(null);
  await h.dispatcher.run(h.signal);
  await vi.waitFor(() =>
    expect(h.inbox.settle).toHaveBeenCalledWith(
      h.item,
      expect.objectContaining({
        status: 'RETRY',
        retryAt: expect.any(Date),
      }),
      expect.any(Date)
    )
  );
  expect(h.send).not.toHaveBeenCalled();
});

it('discards a revoked route of a stopped session without holding it for resume', async () => {
  const h = fixture();
  h.inbox.authorize.mockResolvedValue(null);
  h.readyRuntime.mockReturnValue(null);
  await h.dispatcher.run(h.signal);
  await vi.waitFor(() =>
    expect(h.inbox.settle).toHaveBeenCalledWith(
      h.item,
      { status: 'SKIPPED', reason: 'ROUTE_UNAVAILABLE' },
      expect.any(Date)
    )
  );
  expect(h.send).not.toHaveBeenCalled();
});

it('defers when a local turn becomes ready just before the provider call', async () => {
  const h = fixture();
  h.send.mockImplementation(async (_sessionId, _text, guard) => {
    await guard.check();
    h.readyRuntime.mockReturnValue(null);
    guard.assertCurrent();
    throw new Error('The prompt boundary should have deferred the send');
  });
  await h.dispatcher.run(h.signal);
  await vi.waitFor(() =>
    expect(h.inbox.settle).toHaveBeenCalledWith(
      h.item,
      expect.objectContaining({ status: 'RETRY', reason: 'SESSION_NOT_READY' }),
      expect.any(Date)
    )
  );
});

it('skips a thread revoked while its reply waits to reach the provider', async () => {
  const h = fixture();
  h.send.mockImplementation(async (_id, _text, guard) => {
    h.inbox.authorize.mockResolvedValue(null);
    await guard.check();
    throw new Error('The revoked guard should have rejected first');
  });
  await h.dispatcher.run(h.signal);
  await vi.waitFor(() =>
    expect(h.inbox.settle).toHaveBeenCalledWith(
      h.item,
      expect.objectContaining({
        status: 'SKIPPED',
      }),
      expect.any(Date)
    )
  );
});

it.each(['id', 'runId'] as const)('rejects an authorization for another %s', async (key) => {
  const h = fixture();
  h.inbox.authorize.mockResolvedValue({ ...h.route, [key]: 'different' });
  await h.dispatcher.run(h.signal);
  await vi.waitFor(() =>
    expect(h.inbox.settle).toHaveBeenCalledWith(
      h.item,
      { status: 'SKIPPED', reason: 'ROUTE_UNAVAILABLE' },
      expect.any(Date)
    )
  );
  expect(h.send).not.toHaveBeenCalled();
});

it('retries if a pre-provider authorization check cannot complete', async () => {
  const h = fixture();
  h.send.mockImplementation(async (_id, _text, guard) => {
    await guard.check();
    guard.assertCurrent();
    h.inbox.authorize.mockRejectedValueOnce(new Error('Storage temporarily unavailable'));
    await guard.check();
  });
  await h.dispatcher.run(h.signal);
  await vi.waitFor(() =>
    expect(h.inbox.settle).toHaveBeenCalledWith(
      h.item,
      expect.objectContaining({ status: 'RETRY', reason: 'AUTHORITY_UNAVAILABLE' }),
      expect.any(Date)
    )
  );
  expect(warn).toHaveBeenCalledWith('Slack follow-up authorization deferred', {
    followupId: h.item.id,
    reason: 'AUTHORITY_UNAVAILABLE',
  });
  expect(JSON.stringify(warn.mock.calls)).not.toContain('Storage temporarily unavailable');
});

it('leaves an ambiguous provider failure for review', async () => {
  const h = fixture();
  h.send.mockImplementation(async (_id, _text, guard) => {
    await guard.check();
    guard.assertCurrent();
    guard.onBeforePromptSend();
    throw new Error('opaque provider failure');
  });
  await h.dispatcher.run(h.signal);
  await vi.waitFor(() =>
    expect(h.inbox.settle).toHaveBeenCalledWith(
      h.item,
      expect.objectContaining({
        status: 'UNCERTAIN',
      }),
      expect.any(Date)
    )
  );
  expect(JSON.stringify(h.inbox.settle.mock.calls)).not.toContain('opaque provider failure');
});

it('continues polling and renews an active claim while a provider turn is running', async () => {
  const h = fixture();
  let finishTurn!: () => void;
  const inFlight = new Promise<void>((resolve) => {
    finishTurn = resolve;
  });
  h.send.mockImplementation(async (_id, _text, guard) => {
    await guard.check();
    guard.assertCurrent();
    guard.onBeforePromptSend();
    await inFlight;
  });
  try {
    await h.dispatcher.run(h.signal);
    await vi.waitFor(() => expect(h.send).toHaveBeenCalledOnce());
    await h.dispatcher.run(h.signal);
    expect(h.inbox.renew).toHaveBeenCalledWith(h.item, expect.any(Date));
    expect(h.inbox.settle).not.toHaveBeenCalled();
  } finally {
    finishTurn();
  }
  await vi.waitFor(() => expect(h.inbox.settle).toHaveBeenCalledOnce());
});

it('logs a classified settlement failure without including the error or Slack text', async () => {
  const h = fixture();
  h.inbox.settle.mockRejectedValue(new Error('Local receipt failure'));
  await h.dispatcher.run(h.signal);
  await vi.waitFor(() =>
    expect(warn).toHaveBeenCalledWith('Slack follow-up settlement deferred', {
      followupId: h.item.id,
      reason: 'SETTLEMENT_FAILED',
    })
  );
  expect(JSON.stringify(warn.mock.calls)).not.toContain('Local receipt failure');
  expect(JSON.stringify(warn.mock.calls)).not.toContain('Can you check the retry?');
});

it('returns an unsent claim to the inbox if it completes during shutdown', async () => {
  const h = fixture();
  const claim = Promise.withResolvers<typeof h.item>();
  h.inbox.claimNext.mockReset().mockReturnValueOnce(claim.promise);
  const poll = h.dispatcher.run(h.signal);
  await vi.waitFor(() => expect(h.inbox.claimNext).toHaveBeenCalledOnce());

  const drained = h.dispatcher.drain();
  claim.resolve(h.item);
  await Promise.all([poll, drained]);

  expect(h.send).not.toHaveBeenCalled();
  expect(h.inbox.settle).toHaveBeenCalledExactlyOnceWith(
    h.item,
    expect.objectContaining({ status: 'RETRY', reason: 'SESSION_NOT_READY' }),
    expect.any(Date)
  );
});

it('drains the active turn and its receipt without claiming new work', async () => {
  const h = fixture();
  const entered = Promise.withResolvers<void>();
  const provider = Promise.withResolvers<void>();
  h.send.mockImplementation(async (_id, _text, guard) => {
    await guard.check();
    guard.assertCurrent();
    guard.onBeforePromptSend();
    entered.resolve();
    await provider.promise;
  });

  await h.dispatcher.run(h.signal);
  await entered.promise;
  const settled = vi.fn();
  const drain = h.dispatcher.drain().then(settled);
  await Promise.resolve();
  expect(settled).not.toHaveBeenCalled();
  h.inbox.claimNext.mockClear();
  await h.dispatcher.run(h.signal);
  expect(h.inbox.claimNext).not.toHaveBeenCalled();

  provider.resolve();
  await drain;
  expect(h.inbox.settle).toHaveBeenCalledWith(
    h.item,
    { status: 'DELIVERED', reason: null },
    expect.any(Date)
  );
});

it('bounds the drain of a hung provider and drops a result that arrives after it returns', async () => {
  const h = fixture();
  const entered = Promise.withResolvers<void>();
  const provider = Promise.withResolvers<void>();
  h.send.mockImplementation(async (_id, _text, guard) => {
    await guard.check();
    guard.assertCurrent();
    guard.onBeforePromptSend();
    entered.resolve();
    await provider.promise;
  });

  vi.useFakeTimers();
  try {
    await h.dispatcher.run(h.signal);
    await entered.promise;
    const drain = h.dispatcher.drain();
    await vi.advanceTimersToNextTimerAsync();
    await drain;

    provider.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.inbox.settle).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('waits for an SQLite settlement already in progress when the provider deadline expires', async () => {
  const h = fixture();
  const entered = Promise.withResolvers<void>();
  const receipt = Promise.withResolvers<void>();
  h.inbox.settle.mockImplementation(() => {
    entered.resolve();
    return receipt.promise;
  });

  vi.useFakeTimers();
  try {
    await h.dispatcher.run(h.signal);
    await entered.promise;
    const settled = vi.fn();
    const drain = h.dispatcher.drain().then(settled);
    await vi.advanceTimersToNextTimerAsync();
    expect(settled).not.toHaveBeenCalled();

    receipt.resolve();
    await drain;
    expect(settled).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
