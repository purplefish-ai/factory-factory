import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import type { WebSocket, WebSocketServer } from 'ws';
import type { AppContext } from '@/backend/app-context';
import { SessionEventBus, sessionCommandFactories } from '@/backend/services/session';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { disposeChatTransportForApplication } from './chat-connection-registry';
import { createChatRouterServices } from './chat-message-router.test-helpers';
import { createChatUpgradeHandler } from './chat.handler';
import { MockWebSocket } from './mock-websocket.test-helpers';

const applications: AppContext[] = [];
afterEach(() => {
  for (const app of applications.splice(0)) {
    disposeChatTransportForApplication(app);
  }
});

function setup(sendSessionMessage: (sessionId: string, content: unknown) => Promise<void>) {
  const ports = createChatRouterServices(sessionCommandFactories);
  const bus = new SessionEventBus();
  const publish = vi.spyOn(bus, 'publishToSession');
  const app = unsafeCoerce<AppContext>({
    services: {
      sessionCommandFactories,
      acpRuntimeManager: { isSessionRunning: () => true },
      sessionDomainService: ports.execution.domain,
      sessionLoadService: ports.load,
      sessionLifecycleService: ports.execution.lifecycle,
      sessionBackgroundDeliveryService: ports.execution.backgroundDelivery,
      sessionDispatchService: ports.dispatch,
      sessionService: { sendSessionMessage },
      sessionPermissionService: ports.permission,
      sessionConfigService: ports.config,
      sessionEventBus: bus,
      chatEventForwarderService: { setupWorkspaceNotifications: vi.fn() },
      sessionFileLogger: { initSession: vi.fn(), log: vi.fn(), closeSession: vi.fn() },
      createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
      configService: {
        getCorsConfig: () => ({ allowedOrigins: ['http://localhost:3000'] }),
        getDebugConfig: () => ({ chatWebSocket: false }),
        getWebSocketConfig: () => ({ maxFrameBytes: 33_554_432 }),
      },
    },
  });
  applications.push(app);
  const handler = createChatUpgradeHandler(app);
  const connect = (connectionId: string) => {
    const viewer = new MockWebSocket();
    const wss = unsafeCoerce<WebSocketServer>({
      handleUpgrade: (
        _request: IncomingMessage,
        _socket: Duplex,
        _head: Buffer,
        callback: (socket: WebSocket) => void
      ) => callback(unsafeCoerce(viewer)),
    });
    handler(
      unsafeCoerce({
        headers: { origin: 'http://localhost:3000' },
        socket: { remoteAddress: '127.0.0.1' },
      }),
      unsafeCoerce({ write: vi.fn(), destroy: vi.fn() }),
      Buffer.alloc(0),
      new URL(`http://localhost/chat?connectionId=${connectionId}&sessionId=shared-session`),
      wss,
      new WeakMap()
    );
    return viewer;
  };
  return { connect, publish };
}

it('rejects direct user input privately and asks the writer to upgrade before any effect', async () => {
  const sendSessionMessage = vi.fn();
  const { connect, publish } = setup(sendSessionMessage);
  const sender = connect('sender');
  const other = connect('other');
  sender.emit('message', JSON.stringify({ type: 'user_input', content: 'private draft' }));
  await sender.sent.waitForCount(1);
  expect(JSON.parse(sender.send.mock.calls[0]![0])).toEqual({
    type: 'error',
    message: expect.stringMatching(/upgrade/i),
  });
  expect(other.send).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
  expect(sendSessionMessage).not.toHaveBeenCalled();
});

it('drops frames from a replaced socket', async () => {
  const { connect } = setup(vi.fn());
  const old = connect('same');
  connect('same');
  old.emit('message', JSON.stringify({ type: 'user_input', text: 'stale draft' }));
  await new Promise((resolve) => setImmediate(resolve));
  expect(old.send).not.toHaveBeenCalled();
});
