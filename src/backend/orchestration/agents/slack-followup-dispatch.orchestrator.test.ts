import { expect, it, vi } from 'vitest';
import { createSlackFollowupDispatch } from './slack-followup-dispatch.orchestrator';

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
    sessionId: item.sessionId,
    workspaceLink: { workspaceId: 'original-workspace' },
  };
  const binding = {
    id: item.bindingId,
    runId: item.runId,
    ffWorkspaceId: route.workspaceLink.workspaceId,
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
    readCurrent: vi.fn<() => Promise<typeof binding | null>>().mockResolvedValue(binding),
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
  return { ...ports, dispatcher, item, signal: new AbortController().signal };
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

it('rechecks the original binding after the prompt waits for the provider boundary', async () => {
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
