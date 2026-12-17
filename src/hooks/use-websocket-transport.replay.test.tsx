// @vitest-environment jsdom

import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RECONNECT_BASE_DELAY_MS } from '@/lib/websocket-config';
import { FakeWebSocket, installFakeWebSocket, lastSocket } from './fake-websocket.test-helpers';
import {
  type UseWebSocketTransportOptions,
  type UseWebSocketTransportReturn,
  useWebSocketTransport,
} from './use-websocket-transport';
import { LIVENESS_ABANDON_AFTER_MS, LIVENESS_PING_INTERVAL_MS } from './websocket-liveness';

function TransportHarness({
  transportRef,
  ...options
}: UseWebSocketTransportOptions & {
  transportRef: { current: UseWebSocketTransportReturn | null };
}) {
  transportRef.current = useWebSocketTransport(options);
  return null;
}

function createHarness(options: Partial<UseWebSocketTransportOptions> = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const transportRef = { current: null as UseWebSocketTransportReturn | null };
  const render = (overrides: Partial<UseWebSocketTransportOptions> = {}) => {
    flushSync(() => {
      root.render(
        createElement(TransportHarness, {
          url: 'ws://localhost:3000/chat',
          ...options,
          ...overrides,
          transportRef,
        })
      );
    });
  };
  render();

  return {
    get transport() {
      if (!transportRef.current) {
        throw new Error('Transport was not initialized');
      }
      return transportRef.current;
    },
    render,
    cleanup: () => {
      flushSync(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

async function flushEffects() {
  await Promise.resolve();
  await Promise.resolve();
}

function extractMessageIds(socket: FakeWebSocket): Array<number | string> {
  return socket.sent.map((raw) => {
    const parsed = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || !('id' in parsed)) {
      throw new Error('Missing id in sent message');
    }
    const id = parsed.id;
    if (typeof id !== 'number' && typeof id !== 'string') {
      throw new Error('Invalid id in sent message');
    }
    return id;
  });
}

describe('useWebSocketTransport replay queue', () => {
  beforeEach(() => {
    installFakeWebSocket();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('defers connecting until a URL is set and closes the socket when it is cleared', async () => {
    const harness = createHarness({ url: null });
    expect(FakeWebSocket.created).toHaveLength(0);
    harness.render({ url: '/chat' });
    const socket = lastSocket();
    flushSync(() => socket.open());
    expect(harness.transport.connected).toBe(true);

    harness.render({ url: null });
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    await vi.waitFor(() => expect(harness.transport.connected).toBe(false));
    expect(FakeWebSocket.created).toHaveLength(1);
    harness.cleanup();
  });

  it('ignores malformed frames and uses the latest callback without reconnecting', () => {
    const original = vi.fn();
    const harness = createHarness({ onMessage: original });
    const socket = lastSocket();
    flushSync(() => socket.open());
    const current = vi.fn();
    harness.render({ onMessage: current });
    socket.onmessage?.({ data: '{' });
    socket.onmessage?.({ data: new ArrayBuffer(1) });
    socket.receive({ text: 'hello' });

    expect(FakeWebSocket.created).toHaveLength(1);
    expect(original).not.toHaveBeenCalled();
    expect(current).toHaveBeenCalledExactlyOnceWith({ text: 'hello' });
    harness.cleanup();
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
  });

  it('cancels a scheduled reconnect on unmount', async () => {
    vi.useFakeTimers();
    const harness = createHarness();
    const socket = lastSocket();
    flushSync(() => socket.open());
    flushSync(() => socket.drop());
    harness.cleanup();

    await vi.advanceTimersByTimeAsync(RECONNECT_BASE_DELAY_MS * 2);
    expect(FakeWebSocket.created).toHaveLength(1);
  });

  it('does not replay disconnected sends under the drop policy', () => {
    const harness = createHarness({ queuePolicy: 'drop' });
    const socket = lastSocket();
    expect(harness.transport.send({ id: 'offline' })).toBe(false);
    flushSync(() => socket.open());
    expect(harness.transport.send({ id: 'live' })).toBe(true);
    expect(extractMessageIds(socket)).toEqual(['live']);
    harness.cleanup();
  });

  it('flushes all queued messages even when queue exceeds batch size', async () => {
    const harness = createHarness();
    await flushEffects();

    const transport = harness.transport;
    const socket = lastSocket();

    for (let id = 1; id <= 25; id += 1) {
      expect(transport.send({ id })).toBe(false);
    }

    flushSync(() => {
      socket.open();
    });

    expect(extractMessageIds(socket)).toEqual(Array.from({ length: 25 }, (_, index) => index + 1));

    harness.cleanup();
  });

  it('drops messages sent with a drop override instead of replaying them', async () => {
    const harness = createHarness();
    await flushEffects();

    const transport = harness.transport;
    const socket = lastSocket();

    expect(transport.send({ id: 'queued' })).toBe(false);
    expect(transport.send({ id: 'dropped' }, { queuePolicy: 'drop' })).toBe(false);
    flushSync(() => {
      socket.open();
    });

    expect(extractMessageIds(socket)).toEqual(['queued']);
    expect(transport.send({ id: 'sent' }, { queuePolicy: 'drop' })).toBe(true);
    expect(extractMessageIds(socket)).toEqual(['queued', 'sent']);

    harness.cleanup();
  });

  it('preserves FIFO ordering when onConnected sends after reconnect replay', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);

    let connectionCount = 0;

    const harness = createHarness({
      onConnected: () => {
        connectionCount += 1;
        if (connectionCount !== 2) {
          return;
        }
        harness.transport.send({ id: 'after-reconnect' });
      },
    });
    await flushEffects();

    const transport = harness.transport;
    const initialSocket = lastSocket();

    flushSync(() => {
      initialSocket.open();
    });

    flushSync(() => {
      initialSocket.close();
    });

    for (let id = 1; id <= 15; id += 1) {
      expect(transport.send({ id })).toBe(false);
    }

    await vi.advanceTimersByTimeAsync(1000);
    await flushEffects();

    const reconnectSocket = lastSocket();
    expect(reconnectSocket).not.toBe(initialSocket);

    flushSync(() => {
      reconnectSocket.open();
    });

    expect(extractMessageIds(reconnectSocket)).toEqual([
      ...Array.from({ length: 15 }, (_, index) => index + 1),
      'after-reconnect',
    ]);

    harness.cleanup();
  });

  it('skips non-serializable queued messages without blocking later replay', async () => {
    const harness = createHarness();
    await flushEffects();

    const transport = harness.transport;
    const socket = lastSocket();

    const circular: { id: string; self?: unknown } = { id: 'circular' };
    circular.self = circular;

    expect(transport.send({ id: 1 })).toBe(false);
    expect(transport.send(circular)).toBe(false);
    expect(transport.send({ id: 2 })).toBe(false);

    flushSync(() => {
      socket.open();
    });

    expect(extractMessageIds(socket)).toEqual([1, 2]);

    harness.cleanup();
  });

  it('does not drop fresh stop messages during live backlog flushes', async () => {
    const harness = createHarness();
    await flushEffects();

    const transport = harness.transport;
    const socket = lastSocket();

    flushSync(() => {
      socket.open();
    });

    const failSend = () => {
      throw new Error('Mock send failure');
    };
    vi.spyOn(socket, 'send').mockImplementationOnce(failSend).mockImplementationOnce(failSend);

    expect(transport.send({ id: 'queued-first' })).toBe(false);
    expect(socket.sent).toEqual([]);

    expect(transport.send({ type: 'stop', id: 'fresh-stop' })).toBe(false);
    expect(extractMessageIds(socket)).toEqual(['queued-first', 'fresh-stop']);

    harness.cleanup();
  });

  it('clears queued messages when the WebSocket URL changes', async () => {
    const harness = createHarness({
      url: 'ws://localhost:3000/chat?sessionId=one',
    });
    await flushEffects();

    const firstSocket = lastSocket();
    flushSync(() => {
      firstSocket.open();
      firstSocket.close();
    });

    const firstTransport = harness.transport;
    expect(firstTransport.send({ id: 'session-one-1' })).toBe(false);
    expect(firstTransport.send({ id: 'session-one-2' })).toBe(false);

    harness.render({ url: 'ws://localhost:3000/chat?sessionId=two' });
    await flushEffects();

    const secondSocket = lastSocket();
    expect(secondSocket).not.toBe(firstSocket);
    flushSync(() => {
      secondSocket.open();
    });

    expect(extractMessageIds(secondSocket)).toEqual([]);
    expect(harness.transport.send({ id: 'session-two' })).toBe(true);
    expect(extractMessageIds(secondSocket)).toEqual(['session-two']);

    harness.cleanup();
  });

  it('drops messages from sockets superseded by a URL change', async () => {
    const receivedMessages: unknown[] = [];
    const harness = createHarness({
      url: 'ws://localhost:3000/chat?sessionId=one',
      onMessage: (message) => {
        receivedMessages.push(message);
      },
    });
    await flushEffects();

    const firstSocket = lastSocket();
    flushSync(() => {
      firstSocket.open();
    });

    harness.render({ url: 'ws://localhost:3000/chat?sessionId=two' });
    await flushEffects();

    const secondSocket = lastSocket();
    expect(secondSocket).not.toBe(firstSocket);

    flushSync(() => {
      firstSocket.receive({ type: 'session_snapshot', session: 'old' });
      secondSocket.open();
      secondSocket.receive({ type: 'session_snapshot', session: 'new' });
    });

    expect(receivedMessages).toEqual([{ type: 'session_snapshot', session: 'new' }]);

    harness.cleanup();
  });

  it('reports disconnected while a URL-change replacement socket is still connecting', async () => {
    const harness = createHarness({ url: 'ws://localhost:3000/chat?sessionId=one' });
    await flushEffects();

    const firstSocket = lastSocket();
    flushSync(() => {
      firstSocket.open();
    });
    expect(harness.transport.connected).toBe(true);

    harness.render({ url: 'ws://localhost:3000/chat?sessionId=two' });
    await flushEffects();

    // The old socket is closed and the new one has not opened yet. The state
    // update from the effect cleanup lands on the next scheduler tick.
    await vi.waitFor(() => {
      expect(harness.transport.connected).toBe(false);
    });

    const secondSocket = lastSocket();
    expect(secondSocket).not.toBe(firstSocket);
    flushSync(() => {
      secondSocket.open();
    });
    expect(harness.transport.connected).toBe(true);

    harness.cleanup();
  });

  it('ignores open events from sockets superseded by a URL change', async () => {
    let connectedCount = 0;
    const harness = createHarness({
      url: 'ws://localhost:3000/chat?sessionId=one',
      onConnected: () => {
        connectedCount += 1;
      },
    });
    await flushEffects();

    const firstSocket = lastSocket();

    harness.render({ url: 'ws://localhost:3000/chat?sessionId=two' });
    await flushEffects();

    const secondSocket = lastSocket();
    expect(secondSocket).not.toBe(firstSocket);

    flushSync(() => {
      firstSocket.open();
      secondSocket.open();
    });

    expect(connectedCount).toBe(1);

    harness.cleanup();
  });

  it('fences stale messages and closes at the socket boundary after same-URL reconnect', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const onMessage = vi.fn();
    const onDisconnected = vi.fn();
    const harness = createHarness({ onMessage, onDisconnected });
    await flushEffects();
    const retired = lastSocket();
    flushSync(() => retired.open());
    retired.receive({ ffTransport: 'hello', version: '1.0.0' });
    let deliverClose: () => void = () => {
      throw new Error('Retired socket was not closed');
    };
    const close = vi.spyOn(retired, 'close').mockImplementationOnce(() => {
      retired.readyState = FakeWebSocket.CLOSING;
      const onClose = retired.onclose;
      deliverClose = () => {
        retired.readyState = FakeWebSocket.CLOSED;
        onClose?.({ type: 'close' });
      };
    });
    // The ping goes unanswered, so the transport abandons the socket and
    // reconnects to the same URL after the first backoff delay.
    await vi.advanceTimersByTimeAsync(LIVENESS_PING_INTERVAL_MS + LIVENESS_ABANDON_AFTER_MS);
    expect(close).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(RECONNECT_BASE_DELAY_MS);
    const current = lastSocket();
    expect(current).not.toBe(retired);
    flushSync(() => current.open());
    const disconnects = onDisconnected.mock.calls.length;
    retired.receive({ name: 'retired baseline' });
    flushSync(() => deliverClose());
    current.receive({ name: 'current baseline' });
    expect(onMessage).toHaveBeenCalledExactlyOnceWith({ name: 'current baseline' });
    expect(onDisconnected).toHaveBeenCalledTimes(disconnects);
    expect(harness.transport.connected).toBe(true);
    harness.cleanup();
    await flushEffects();
  });
});
