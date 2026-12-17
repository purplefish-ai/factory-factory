import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket, WebSocketServer } from 'ws';
import type { AppContext } from '@/backend/app-context';
import { WS_READY_STATE } from '@/backend/constants/websocket';
import {
  SessionEventBus,
  sessionEventBus,
  sessionCommandFactories,
} from '@/backend/services/session';
import type { SessionDeltaEvent } from '@/shared/acp-protocol';
import type { SessionConfigOption } from '@/shared/acp-protocol/sdk-types';
import { EMPTY_CHAT_BAR_CAPABILITIES } from '@/shared/chat-capabilities';
import { deferred } from '@/test-utils/deferred';
import {
  type ChatConnectionRegistry,
  disposeChatTransportForApplication,
  getChatConnectionRegistryForApplication,
} from './chat-connection-registry';
import { createChatUpgradeHandler } from './chat.handler';
import { MockWebSocket } from './mock-websocket.test-helpers';

const allowedOrigin = 'http://localhost:3000';
const testApplications = new Set<AppContext>();
let chatConnectionRegistry: ChatConnectionRegistry;

function createLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

/** The idle check the handler handed over with its last release. */
function releasedIdleCheck(
  domain: Pick<AppContext['services']['sessionDomainService'], 'releaseViewerless'>
) {
  const isIdle = vi.mocked(domain.releaseViewerless).mock.calls.at(-1)?.[1];
  if (!isIdle) {
    throw new Error('The session was not released');
  }
  return isIdle;
}

function createTestContext(worktreeBaseDir: string, eventBus: SessionEventBus = sessionEventBus) {
  const logger = createLogger();

  const appContext = {
    services: {
      sessionCommandFactories,
      chatEventForwarderService: {
        setupClientEvents: vi.fn(),
        setupWorkspaceNotifications: vi.fn(),
      },
      acpRuntimeManager: {
        isSessionRunning: vi.fn(() => false),
      },
      sessionLoadService: {
        prepareLoad: vi.fn(async () => ({ status: 'error', outcome: { replies: [] } })),
        captureReplay: vi.fn(),
        completeLoad: vi.fn(),
      },
      sessionLifecycleService: {},
      sessionBackgroundDeliveryService: {},
      sessionDispatchService: {},
      sessionService: {},
      sessionPermissionService: {},
      sessionConfigService: {
        reader: { getChatBarCapabilities: vi.fn(async () => EMPTY_CHAT_BAR_CAPABILITIES) },
        mutations: {
          setSessionModel: vi.fn(async () => undefined),
          setSessionConfigOption: vi.fn(async () => undefined),
        },
      },
      configService: {
        getCorsConfig: vi.fn(() => ({ allowedOrigins: [allowedOrigin] })),
        getDebugConfig: vi.fn(() => ({ chatWebSocket: false })),
        getWebSocketConfig: () => ({ maxFrameBytes: 33_554_432 }),
        getWorktreeBaseDir: vi.fn(() => worktreeBaseDir),
      },
      createLogger: vi.fn(() => logger),
      sessionFileLogger: {
        initSession: vi.fn(),
        log: vi.fn(),
        closeSession: vi.fn(),
      },
      sessionEventBus: eventBus,
      sessionDomainService: {
        releaseViewerless: vi.fn(),
        emitDelta: vi.fn((sessionId: string, data: SessionDeltaEvent) =>
          eventBus.publishToSession(sessionId, { type: 'session_delta', data })
        ),
      },
    },
  } as unknown as AppContext;
  testApplications.add(appContext);
  chatConnectionRegistry = getChatConnectionRegistryForApplication(appContext);

  return {
    appContext,
    sessionLoadService: appContext.services.sessionLoadService,
    chatEventForwarderService: appContext.services.chatEventForwarderService,
    logger,
    sessionFileLogger: appContext.services.sessionFileLogger,
    sessionDomainService: appContext.services.sessionDomainService,
    acpRuntimeManager: appContext.services.acpRuntimeManager,
  };
}

describe('createChatUpgradeHandler', () => {
  let tempRootDir: string;

  beforeEach(() => {
    tempRootDir = mkdtempSync(join(tmpdir(), 'chat-handler-test-'));
  });

  afterEach(() => {
    for (const application of testApplications) {
      disposeChatTransportForApplication(application);
    }
    testApplications.clear();
    vi.restoreAllMocks();
  });

  it('returns independent command replies after a replay exceeds the configured ceiling', async () => {
    const { appContext, sessionLoadService } = createTestContext(tempRootDir);
    vi.spyOn(appContext.services.configService, 'getWebSocketConfig').mockReturnValue({
      maxFrameBytes: 1024 * 1024,
    });
    vi.mocked(sessionLoadService.prepareLoad).mockImplementation(async (input) => ({
      status: 'ready',
      ...input,
      provider: 'CODEX',
      worktreePath: null,
    }));
    vi.mocked(sessionLoadService.captureReplay).mockReturnValue({
      replayEvents: [
        {
          type: 'assistant_text_delta',
          messageId: 'm1',
          order: 1,
          offset: 0,
          text: 'x'.repeat(2 * 1024 * 1024),
        },
      ],
      sessionRuntime: {
        phase: 'idle',
        processState: 'stopped',
        activity: 'IDLE',
        updatedAt: '2026-11-02T12:00:00Z',
      },
    });
    const loadRequestId = '\u0000'.repeat(128);
    const handler = createChatUpgradeHandler(appContext);
    const ws = new MockWebSocket();
    const wss = {
      handleUpgrade: (
        _request: IncomingMessage,
        _socket: Duplex,
        _head: Buffer,
        callback: (ws: WebSocket) => void
      ) => callback(ws as unknown as WebSocket),
    } as unknown as WebSocketServer;
    handler(
      {
        headers: { origin: allowedOrigin },
        socket: { remoteAddress: '127.0.0.1' },
      } as unknown as IncomingMessage,
      { write: vi.fn(), destroy: vi.fn() } as unknown as Duplex,
      Buffer.alloc(0),
      new URL('http://localhost/chat?connectionId=requester&sessionId=s1'),
      wss,
      new WeakMap<WebSocket, boolean>()
    );
    ws.emit('message', JSON.stringify({ type: 'load_session', loadRequestId }));
    await ws.sent.waitForCount(1);
    expect(ws.send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(ws.send.mock.calls[0]?.[0] ?? '')).toMatchObject({
      type: 'error',
      code: 413,
      loadRequestId,
    });
    expect(Buffer.byteLength(ws.send.mock.calls[0]?.[0] ?? '')).toBeLessThan(1024);
    ws.emit('message', JSON.stringify({ type: 'set_model', model: 'model-1' }));
    await ws.sent.waitForCount(2);
    expect(ws.send).toHaveBeenCalledTimes(2);
    expect(JSON.parse(ws.send.mock.calls[1]?.[0] ?? '')).toMatchObject({
      type: 'chat_capabilities',
    });
    expect(ws.close).not.toHaveBeenCalled();
  });

  it.each(['invalid-json', 'set-model'])(
    'retires a pressured requester for %s replies',
    async (kind) => {
      const { appContext } = createTestContext(tempRootDir);
      const handler = createChatUpgradeHandler(appContext);
      const ws = new MockWebSocket();
      ws.bufferedAmount = 1024 * 1024;
      const wss = {
        handleUpgrade: (
          _request: IncomingMessage,
          _socket: Duplex,
          _head: Buffer,
          callback: (ws: WebSocket) => void
        ) => callback(ws as unknown as WebSocket),
      } as unknown as WebSocketServer;
      handler(
        {
          headers: { origin: allowedOrigin },
          socket: { remoteAddress: '127.0.0.1' },
        } as unknown as IncomingMessage,
        { write: vi.fn(), destroy: vi.fn() } as unknown as Duplex,
        Buffer.alloc(0),
        new URL('http://localhost/chat?connectionId=requester&sessionId=s1'),
        wss,
        new WeakMap<WebSocket, boolean>()
      );
      const closed = deferred();
      ws.close.mockImplementationOnce(() => closed.resolve());
      ws.emit(
        'message',
        kind === 'invalid-json'
          ? '{invalid-json'
          : JSON.stringify({ type: 'set_model', model: 'model-1' })
      );
      await closed.promise;
      expect(ws.close).toHaveBeenCalledWith(1013, expect.any(String));
      expect(ws.send).not.toHaveBeenCalled();
      ws.emit('close');
    }
  );

  it('rejects invalid workingDir with 400 response before upgrade', () => {
    const { appContext } = createTestContext(tempRootDir);
    const handler = createChatUpgradeHandler(appContext);

    const request = {
      headers: { origin: allowedOrigin },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as IncomingMessage;
    const socket = { write: vi.fn(), destroy: vi.fn() } as unknown as Duplex;
    const wss = { handleUpgrade: vi.fn() } as unknown as WebSocketServer;
    const wsAliveMap = new WeakMap<WebSocket, boolean>();
    const url = new URL('http://localhost/chat?workingDir=../outside');

    handler(request, socket, Buffer.alloc(0), url, wss, wsAliveMap);

    expect(socket.write).toHaveBeenCalledWith(expect.stringContaining('400 Bad Request'));
    expect(socket.destroy).toHaveBeenCalledTimes(1);
    expect(wss.handleUpgrade).not.toHaveBeenCalled();
  });

  it('rejects unauthorized origins before validating workingDir', () => {
    const workingDir = join(tempRootDir, 'workspace-1');
    mkdirSync(workingDir, { recursive: true });

    const { appContext } = createTestContext(tempRootDir);
    const handler = createChatUpgradeHandler(appContext);

    const request = { headers: { origin: 'https://evil.example' } } as IncomingMessage;
    const socket = { write: vi.fn(), destroy: vi.fn() } as unknown as Duplex;
    const wss = { handleUpgrade: vi.fn() } as unknown as WebSocketServer;
    const wsAliveMap = new WeakMap<WebSocket, boolean>();
    const url = new URL(`http://localhost/chat?workingDir=${encodeURIComponent(workingDir)}`);

    handler(request, socket, Buffer.alloc(0), url, wss, wsAliveMap);

    expect(socket.write).toHaveBeenCalledWith(expect.stringContaining('Unauthorized origin'));
    expect(appContext.services.configService.getWorktreeBaseDir).not.toHaveBeenCalled();
    expect(socket.destroy).toHaveBeenCalledTimes(1);
    expect(wss.handleUpgrade).not.toHaveBeenCalled();
  });

  it('rejects untrusted remote addresses before opening a WebSocket', () => {
    const { appContext } = createTestContext(tempRootDir);
    const handler = createChatUpgradeHandler(appContext);

    const request = {
      headers: { origin: allowedOrigin },
      socket: { remoteAddress: '203.0.113.10' },
    } as unknown as IncomingMessage;
    const socket = { write: vi.fn(), destroy: vi.fn() } as unknown as Duplex;
    const wss = { handleUpgrade: vi.fn() } as unknown as WebSocketServer;
    const wsAliveMap = new WeakMap<WebSocket, boolean>();
    const url = new URL('http://localhost/chat');

    handler(request, socket, Buffer.alloc(0), url, wss, wsAliveMap);

    expect(socket.write).toHaveBeenCalledWith(expect.stringContaining('403 Forbidden'));
    expect(socket.write).toHaveBeenCalledWith(expect.stringContaining('Untrusted remote address'));
    expect(socket.destroy).toHaveBeenCalledTimes(1);
    expect(wss.handleUpgrade).not.toHaveBeenCalled();
  });

  it('rejects forwarded local upgrades before opening a WebSocket', () => {
    const { appContext } = createTestContext(tempRootDir);
    const handler = createChatUpgradeHandler(appContext);

    const request = {
      headers: { origin: allowedOrigin, 'x-forwarded-for': '203.0.113.10' },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as IncomingMessage;
    const socket = { write: vi.fn(), destroy: vi.fn() } as unknown as Duplex;
    const wss = { handleUpgrade: vi.fn() } as unknown as WebSocketServer;
    const wsAliveMap = new WeakMap<WebSocket, boolean>();
    const url = new URL('http://localhost/chat');

    handler(request, socket, Buffer.alloc(0), url, wss, wsAliveMap);

    expect(socket.write).toHaveBeenCalledWith(expect.stringContaining('403 Forbidden'));
    expect(socket.write).toHaveBeenCalledWith(
      expect.stringContaining('Forwarded WebSocket upgrades are not trusted')
    );
    expect(socket.destroy).toHaveBeenCalledTimes(1);
    expect(wss.handleUpgrade).not.toHaveBeenCalled();
  });

  it('registers a connection, dispatches valid messages, and cleans up on close', async () => {
    const workingDir = join(tempRootDir, 'workspace-1');
    mkdirSync(workingDir, { recursive: true });

    const {
      appContext,
      sessionLoadService,
      chatEventForwarderService,
      sessionFileLogger,
      sessionDomainService,
    } = createTestContext(tempRootDir);
    const handler = createChatUpgradeHandler(appContext);

    const ws = new MockWebSocket();
    const wss = {
      handleUpgrade: vi.fn(
        (
          _request: IncomingMessage,
          _socket: Duplex,
          _head: Buffer,
          callback: (socket: WebSocket) => void
        ) => callback(ws as unknown as WebSocket)
      ),
    } as unknown as WebSocketServer;

    const request = {
      headers: { origin: allowedOrigin },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as IncomingMessage;
    const socket = { write: vi.fn(), destroy: vi.fn() } as unknown as Duplex;
    const wsAliveMap = new WeakMap<WebSocket, boolean>();
    const url = new URL(
      `http://localhost/chat?connectionId=conn-1&sessionId=session-1&workingDir=${encodeURIComponent(workingDir)}`
    );

    handler(request, socket, Buffer.alloc(0), url, wss, wsAliveMap);
    expect(chatEventForwarderService.setupWorkspaceNotifications).toHaveBeenCalledTimes(1);
    expect(sessionFileLogger.initSession).toHaveBeenCalledWith('session-1');
    expect(chatConnectionRegistry.get('conn-1')).toMatchObject({ dbSessionId: 'session-1' });
    expect(chatConnectionRegistry.countViewers('session-1')).toBe(1);

    vi.mocked(sessionLoadService.prepareLoad).mockResolvedValueOnce({
      status: 'error',
      outcome: { replies: [{ type: 'error', error: { kind: 'session_not_found' } }] },
    });
    ws.emit('message', JSON.stringify({ type: 'load_session' }));
    await ws.sent.waitForCount(1);
    expect(ws.send).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({ type: 'error', message: 'Session not found' }),
      expect.any(Function)
    );

    expect(sessionLoadService.prepareLoad).toHaveBeenCalledWith({
      sessionId: 'session-1',
      loadRequestId: undefined,
    });
    expect(chatConnectionRegistry.get('conn-1')?.workingDir).toBe(realpathSync(workingDir));
    expect(sessionFileLogger.log).toHaveBeenCalledWith('session-1', 'IN_FROM_CLIENT', {
      type: 'load_session',
    });

    ws.emit('close');
    expect(chatConnectionRegistry.has('conn-1')).toBe(false);
    expect(chatConnectionRegistry.countViewers('session-1')).toBe(0);
    expect(sessionFileLogger.closeSession).toHaveBeenCalledWith('session-1');
    expect(sessionDomainService.releaseViewerless).toHaveBeenCalledExactlyOnceWith(
      'session-1',
      expect.any(Function)
    );
    expect(releasedIdleCheck(sessionDomainService)()).toBe(true);
  });

  it.each([false, true])(
    'corrects every viewer when requester disconnects: %s',
    async (disconnect) => {
      const bus = new SessionEventBus();
      const { appContext, sessionDomainService, acpRuntimeManager } = createTestContext(
        tempRootDir,
        bus
      );
      const handler = createChatUpgradeHandler(appContext);
      const requester = new MockWebSocket();
      const second = new MockWebSocket();
      const sockets = [requester, second];
      const wss = {
        handleUpgrade: (
          _request: IncomingMessage,
          _socket: Duplex,
          _head: Buffer,
          callback: (socket: WebSocket) => void
        ) => callback(sockets.shift() as unknown as WebSocket),
      } as unknown as WebSocketServer;
      for (const connectionId of ['requester', 'second']) {
        handler(
          {
            headers: { origin: allowedOrigin },
            socket: { remoteAddress: '127.0.0.1' },
          } as unknown as IncomingMessage,
          { write: vi.fn(), destroy: vi.fn() } as unknown as Duplex,
          Buffer.alloc(0),
          new URL(`http://localhost/chat?connectionId=${connectionId}&sessionId=session-1`),
          wss,
          new WeakMap<WebSocket, boolean>()
        );
      }
      requester.emit('message', JSON.stringify({ type: 'set_model', model: 'model-1' }));
      await requester.sent.waitForCount(1);
      expect(requester.send).toHaveBeenCalledTimes(1);
      expect(requester.send).toHaveBeenLastCalledWith(
        JSON.stringify({ type: 'chat_capabilities', capabilities: EMPTY_CHAT_BAR_CAPABILITIES }),
        expect.any(Function)
      );
      expect(second.send).not.toHaveBeenCalled();

      requester.send.mockClear();
      const disconnectedRequestSettled = deferred();
      if (disconnect) {
        vi.mocked(acpRuntimeManager.isSessionRunning).mockImplementationOnce(() => {
          disconnectedRequestSettled.resolve();
          return false;
        });
        requester.send.mockImplementationOnce(() => {
          requester.readyState = WS_READY_STATE.CLOSED;
          requester.emit('close');
          throw new Error('requester disconnected');
        });
      }
      const configOptions: [SessionConfigOption, ...SessionConfigOption[]] = [
        { id: 'model', name: 'Model', type: 'select', currentValue: 'old', options: [] },
      ];
      vi.mocked(
        appContext.services.sessionConfigService.mutations.setSessionConfigOption
      ).mockImplementationOnce(() => {
        sessionDomainService.emitDelta('session-1', {
          type: 'config_options_update',
          configOptions,
        });
        return Promise.reject(new Error('rejected'));
      });
      requester.emit(
        'message',
        JSON.stringify({ type: 'set_config_option', configId: 'model', value: 'bad' })
      );
      await second.sent.waitForCount(1);
      expect(second.send).toHaveBeenCalledTimes(1);
      const error = JSON.stringify({
        type: 'error',
        message: 'Failed to set config option: rejected',
      });
      const correction = JSON.stringify({
        type: 'session_delta',
        data: { type: 'config_options_update', configOptions },
      });
      await (disconnect ? disconnectedRequestSettled.promise : requester.sent.waitForCount(3));
      expect(requester.send.mock.calls).toEqual(
        disconnect
          ? [[correction, expect.any(Function)]]
          : [
              [correction, expect.any(Function)],
              [error, expect.any(Function)],
            ]
      );
      expect(second.send.mock.calls).toEqual([[correction, expect.any(Function)]]);
      expect(sessionDomainService.emitDelta).toHaveBeenCalledWith('session-1', {
        type: 'config_options_update',
        configOptions,
      });
    }
  );

  it('delivers execution-command requester errors privately to one of two viewers', async () => {
    const { appContext, sessionDomainService } = createTestContext(
      tempRootDir,
      new SessionEventBus()
    );
    const handler = createChatUpgradeHandler(appContext);
    const requester = new MockWebSocket();
    const second = new MockWebSocket();
    const sockets = [requester, second];
    const wss = {
      handleUpgrade: (
        _request: IncomingMessage,
        _socket: Duplex,
        _head: Buffer,
        callback: (socket: WebSocket) => void
      ) => callback(sockets.shift() as unknown as WebSocket),
    } as unknown as WebSocketServer;
    for (const connectionId of ['requester', 'second']) {
      handler(
        {
          headers: { origin: allowedOrigin },
          socket: { remoteAddress: '127.0.0.1' },
        } as unknown as IncomingMessage,
        { write: vi.fn(), destroy: vi.fn() } as unknown as Duplex,
        Buffer.alloc(0),
        new URL(`http://localhost/chat?connectionId=${connectionId}&sessionId=session-1`),
        wss,
        new WeakMap<WebSocket, boolean>()
      );
    }
    requester.emit(
      'message',
      JSON.stringify({ type: 'remove_queued_message', messageId: 'pr-event-held' })
    );
    await requester.sent.waitForCount(1);
    expect(requester.send).toHaveBeenCalledTimes(1);
    expect(requester.send).toHaveBeenCalledWith(
      JSON.stringify({
        type: 'error',
        message: 'Disable PR updates to cancel background monitoring',
      }),
      expect.any(Function)
    );
    expect(second.send).not.toHaveBeenCalled();
    expect(sessionDomainService.emitDelta).not.toHaveBeenCalled();
  });

  it('keeps the session log open until the last viewer disconnects', () => {
    const { appContext, sessionFileLogger } = createTestContext(tempRootDir);
    const handler = createChatUpgradeHandler(appContext);
    const ws1 = new MockWebSocket();
    const ws2 = new MockWebSocket();
    const sockets = [ws1, ws2];
    const wss = {
      handleUpgrade: vi.fn(
        (
          _request: IncomingMessage,
          _socket: Duplex,
          _head: Buffer,
          callback: (socket: WebSocket) => void
        ) => callback(sockets.shift() as unknown as WebSocket)
      ),
    } as unknown as WebSocketServer;
    const request = {
      headers: { origin: allowedOrigin },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as IncomingMessage;
    const socket = { write: vi.fn(), destroy: vi.fn() } as unknown as Duplex;
    const wsAliveMap = new WeakMap<WebSocket, boolean>();

    handler(
      request,
      socket,
      Buffer.alloc(0),
      new URL('http://localhost/chat?connectionId=conn-1&sessionId=session-1'),
      wss,
      wsAliveMap
    );
    handler(
      request,
      socket,
      Buffer.alloc(0),
      new URL('http://localhost/chat?connectionId=conn-2&sessionId=session-1'),
      wss,
      wsAliveMap
    );
    expect(chatConnectionRegistry.countViewers('session-1')).toBe(2);

    ws1.emit('close');

    expect(chatConnectionRegistry.countViewers('session-1')).toBe(1);
    expect(sessionFileLogger.closeSession).not.toHaveBeenCalled();

    ws2.emit('close');

    expect(chatConnectionRegistry.countViewers('session-1')).toBe(0);
    expect(sessionFileLogger.closeSession).toHaveBeenCalledTimes(1);
    expect(sessionFileLogger.closeSession).toHaveBeenCalledWith('session-1');
  });

  it('keeps chat transport dependencies scoped to each application', () => {
    const eventBusA = new SessionEventBus();
    const eventBusB = new SessionEventBus();
    const contextA = createTestContext(tempRootDir, eventBusA);
    const contextB = createTestContext(tempRootDir, eventBusB);
    const handlerA = createChatUpgradeHandler(contextA.appContext);
    const handlerB = createChatUpgradeHandler(contextB.appContext);
    const wsA = new MockWebSocket();
    const wsB = new MockWebSocket();

    const open = (
      handler: ReturnType<typeof createChatUpgradeHandler>,
      ws: MockWebSocket,
      connectionId: string,
      sessionId: string
    ) => {
      const wss = {
        handleUpgrade: vi.fn(
          (
            _request: IncomingMessage,
            _socket: Duplex,
            _head: Buffer,
            callback: (socket: WebSocket) => void
          ) => callback(ws as unknown as WebSocket)
        ),
      } as unknown as WebSocketServer;
      handler(
        {
          headers: { origin: allowedOrigin },
          socket: { remoteAddress: '127.0.0.1' },
        } as unknown as IncomingMessage,
        { write: vi.fn(), destroy: vi.fn() } as unknown as Duplex,
        Buffer.alloc(0),
        new URL(`http://localhost/chat?connectionId=${connectionId}&sessionId=${sessionId}`),
        wss,
        new WeakMap<WebSocket, boolean>()
      );
    };

    open(handlerA, wsA, 'conn-a', 'session-a');
    open(handlerB, wsB, 'conn-b', 'session-b');
    wsA.send.mockClear();
    wsB.send.mockClear().mockImplementationOnce((payload) => wsB.sent.record(payload));

    eventBusB.publishToSession('session-b', {
      type: 'session_delta',
      data: {
        type: 'assistant_text_delta',
        messageId: 'message-b',
        order: 1,
        offset: 0,
        text: 'from-b',
      },
    });

    expect(wsB.send).toHaveBeenCalledTimes(1);
    expect(wsA.send).not.toHaveBeenCalled();
    expect(contextB.sessionFileLogger.log).not.toHaveBeenCalledWith(
      'session-b',
      'OUT_TO_CLIENT',
      expect.anything()
    );
    wsB.send.mock.calls[0]?.[1]?.();
    expect(contextB.sessionFileLogger.log).toHaveBeenCalledWith(
      'session-b',
      'OUT_TO_CLIENT',
      expect.objectContaining({ type: 'session_delta' })
    );
    expect(contextA.sessionFileLogger.log).not.toHaveBeenCalledWith(
      'session-b',
      'OUT_TO_CLIENT',
      expect.anything()
    );
  });

  it('releases the store, idle until a viewer or runtime returns, when the last viewer leaves a stopped session', () => {
    const { appContext, sessionDomainService, acpRuntimeManager } = createTestContext(tempRootDir);
    const handler = createChatUpgradeHandler(appContext);
    vi.mocked(acpRuntimeManager.isSessionRunning).mockReturnValue(false);

    const ws = new MockWebSocket();
    const wss = {
      handleUpgrade: vi.fn(
        (
          _request: IncomingMessage,
          _socket: Duplex,
          _head: Buffer,
          callback: (socket: WebSocket) => void
        ) => callback(ws as unknown as WebSocket)
      ),
    } as unknown as WebSocketServer;

    const request = {
      headers: { origin: allowedOrigin },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as IncomingMessage;
    const socket = { write: vi.fn(), destroy: vi.fn() } as unknown as Duplex;
    const wsAliveMap = new WeakMap<WebSocket, boolean>();
    const url = new URL('http://localhost/chat?connectionId=conn-1&sessionId=session-1');

    handler(request, socket, Buffer.alloc(0), url, wss, wsAliveMap);
    expect(chatConnectionRegistry.get('conn-1')).toMatchObject({ dbSessionId: 'session-1' });

    ws.emit('close');

    expect(sessionDomainService.releaseViewerless).toHaveBeenCalledWith(
      'session-1',
      expect.any(Function)
    );
    const isIdle = releasedIdleCheck(sessionDomainService);
    expect(isIdle()).toBe(true);
    chatConnectionRegistry.register('conn-2', {
      ws: new MockWebSocket() as unknown as WebSocket,
      dbSessionId: 'session-1',
      workingDir: null,
    });
    expect(isIdle()).toBe(false);
    chatConnectionRegistry.unregister('conn-2');
    vi.mocked(acpRuntimeManager.isSessionRunning).mockReturnValue(true);
    expect(isIdle()).toBe(false);
  });

  it('does not release the store when the disconnected session is still running', () => {
    const { appContext, sessionDomainService, acpRuntimeManager } = createTestContext(tempRootDir);
    const handler = createChatUpgradeHandler(appContext);
    vi.mocked(acpRuntimeManager.isSessionRunning).mockReturnValue(true);

    const ws = new MockWebSocket();
    const wss = {
      handleUpgrade: vi.fn(
        (
          _request: IncomingMessage,
          _socket: Duplex,
          _head: Buffer,
          callback: (socket: WebSocket) => void
        ) => callback(ws as unknown as WebSocket)
      ),
    } as unknown as WebSocketServer;

    const request = {
      headers: { origin: allowedOrigin },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as IncomingMessage;
    const socket = { write: vi.fn(), destroy: vi.fn() } as unknown as Duplex;
    const wsAliveMap = new WeakMap<WebSocket, boolean>();
    const url = new URL('http://localhost/chat?connectionId=conn-1&sessionId=session-1');

    handler(request, socket, Buffer.alloc(0), url, wss, wsAliveMap);
    ws.emit('close');

    expect(sessionDomainService.releaseViewerless).not.toHaveBeenCalled();
  });

  it('waits for in-flight message handling before releasing disconnected session state', async () => {
    const { appContext, sessionLoadService, sessionDomainService, acpRuntimeManager } =
      createTestContext(tempRootDir);
    const handler = createChatUpgradeHandler(appContext);
    vi.mocked(acpRuntimeManager.isSessionRunning).mockReturnValue(false);

    const loadStarted = deferred();
    const load = deferred();
    vi.mocked(sessionLoadService.prepareLoad).mockImplementation(async () => {
      loadStarted.resolve();
      await load.promise;
      return { status: 'error', outcome: { replies: [] } };
    });

    const ws = new MockWebSocket();
    const wss = {
      handleUpgrade: vi.fn(
        (
          _request: IncomingMessage,
          _socket: Duplex,
          _head: Buffer,
          callback: (socket: WebSocket) => void
        ) => callback(ws as unknown as WebSocket)
      ),
    } as unknown as WebSocketServer;

    const request = {
      headers: { origin: allowedOrigin },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as IncomingMessage;
    const socket = { write: vi.fn(), destroy: vi.fn() } as unknown as Duplex;
    const wsAliveMap = new WeakMap<WebSocket, boolean>();
    const url = new URL('http://localhost/chat?connectionId=conn-1&sessionId=session-1');

    handler(request, socket, Buffer.alloc(0), url, wss, wsAliveMap);

    const sessionCleared = deferred();
    vi.mocked(sessionDomainService.releaseViewerless).mockImplementationOnce(() =>
      sessionCleared.resolve()
    );
    ws.emit('message', JSON.stringify({ type: 'load_session' }));
    await loadStarted.promise;

    ws.emit('close');
    expect(sessionDomainService.releaseViewerless).not.toHaveBeenCalled();

    load.resolve();
    await sessionCleared.promise;
    expect(sessionDomainService.releaseViewerless).toHaveBeenCalledWith(
      'session-1',
      expect.any(Function)
    );
  });

  it('reports a failure in disconnected-session cleanup at the message boundary', async () => {
    const { appContext, sessionLoadService, sessionDomainService, acpRuntimeManager, logger } =
      createTestContext(tempRootDir);
    const cleanupError = new Error('session cleanup failed');
    vi.mocked(sessionDomainService.releaseViewerless).mockImplementation(() => {
      throw cleanupError;
    });
    const handler = createChatUpgradeHandler(appContext);
    vi.mocked(acpRuntimeManager.isSessionRunning).mockReturnValue(false);

    const loadStarted = deferred();
    const load = deferred();
    vi.mocked(sessionLoadService.prepareLoad).mockImplementation(async () => {
      loadStarted.resolve();
      await load.promise;
      return { status: 'error', outcome: { replies: [] } };
    });

    const ws = new MockWebSocket();
    const wss = {
      handleUpgrade: vi.fn(
        (
          _request: IncomingMessage,
          _socket: Duplex,
          _head: Buffer,
          callback: (socket: WebSocket) => void
        ) => callback(ws as unknown as WebSocket)
      ),
    } as unknown as WebSocketServer;

    const request = {
      headers: { origin: allowedOrigin },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as IncomingMessage;
    const socket = { write: vi.fn(), destroy: vi.fn() } as unknown as Duplex;
    const wsAliveMap = new WeakMap<WebSocket, boolean>();
    const url = new URL('http://localhost/chat?connectionId=conn-1&sessionId=session-1');

    handler(request, socket, Buffer.alloc(0), url, wss, wsAliveMap);

    const failureLogged = deferred();
    logger.error.mockImplementationOnce(() => failureLogged.resolve());
    ws.emit('message', JSON.stringify({ type: 'load_session' }));
    await loadStarted.promise;

    ws.emit('close');
    expect(sessionDomainService.releaseViewerless).not.toHaveBeenCalled();

    load.resolve();
    await failureLogged.promise;
    expect(logger.error).toHaveBeenCalledWith('Unhandled chat message failure', cleanupError);
  });

  it('replaces existing connection with the same id and avoids unregister race on stale close', () => {
    const { appContext, sessionFileLogger } = createTestContext(tempRootDir);
    const handler = createChatUpgradeHandler(appContext);

    const existingWs = new MockWebSocket();
    chatConnectionRegistry.register('conn-1', {
      ws: existingWs as unknown as WebSocket,
      dbSessionId: 'old',
      workingDir: null,
    });

    const ws = new MockWebSocket();
    const newerWs = new MockWebSocket();
    const wss = {
      handleUpgrade: vi.fn(
        (
          _request: IncomingMessage,
          _socket: Duplex,
          _head: Buffer,
          callback: (socket: WebSocket) => void
        ) => callback(ws as unknown as WebSocket)
      ),
    } as unknown as WebSocketServer;

    const request = {
      headers: { origin: allowedOrigin },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as IncomingMessage;
    const socket = { write: vi.fn(), destroy: vi.fn() } as unknown as Duplex;
    const wsAliveMap = new WeakMap<WebSocket, boolean>();
    const url = new URL('http://localhost/chat?connectionId=conn-1&sessionId=session-1');

    handler(request, socket, Buffer.alloc(0), url, wss, wsAliveMap);

    expect(existingWs.close).toHaveBeenCalledWith(1000, 'New connection replacing old one');
    expect(chatConnectionRegistry.get('conn-1')?.ws).toBe(ws as unknown as WebSocket);
    expect(chatConnectionRegistry.countViewers('old')).toBe(0);

    // Simulate a newer connection replacing this one before close event fires.
    chatConnectionRegistry.register('conn-1', {
      ws: newerWs as unknown as WebSocket,
      dbSessionId: 'session-1',
      workingDir: null,
    });
    ws.emit('close');

    expect(chatConnectionRegistry.get('conn-1')?.ws).toBe(newerWs as unknown as WebSocket);
    expect(sessionFileLogger.closeSession).not.toHaveBeenCalled();
  });

  it('sends chat errors for invalid JSON/schema messages and logs websocket errors', async () => {
    const { appContext, sessionLoadService, sessionFileLogger, logger } =
      createTestContext(tempRootDir);
    const handler = createChatUpgradeHandler(appContext);

    const ws = new MockWebSocket();
    const wss = {
      handleUpgrade: vi.fn(
        (
          _request: IncomingMessage,
          _socket: Duplex,
          _head: Buffer,
          callback: (socket: WebSocket) => void
        ) => callback(ws as unknown as WebSocket)
      ),
    } as unknown as WebSocketServer;

    const request = {
      headers: { origin: allowedOrigin },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as IncomingMessage;
    const socket = { write: vi.fn(), destroy: vi.fn() } as unknown as Duplex;
    const wsAliveMap = new WeakMap<WebSocket, boolean>();
    const url = new URL('http://localhost/chat?connectionId=conn-1&sessionId=session-1');

    handler(request, socket, Buffer.alloc(0), url, wss, wsAliveMap);

    const invalidMessage = { type: 'error', message: 'Invalid message format' };
    ws.send.mockImplementationOnce((payload) => ws.sent.record(payload));
    ws.emit('message', '{invalid-json');
    await ws.sent.waitForCount(1);
    expect(ws.send).toHaveBeenNthCalledWith(
      1,
      JSON.stringify(invalidMessage),
      expect.any(Function)
    );
    expect(sessionFileLogger.log).not.toHaveBeenCalledWith(
      'session-1',
      'OUT_TO_CLIENT',
      expect.anything()
    );
    ws.send.mock.calls[0]?.[1]?.();
    expect(sessionFileLogger.log).toHaveBeenCalledWith(
      'session-1',
      'OUT_TO_CLIENT',
      invalidMessage
    );

    const flushed = deferred();
    vi.mocked(sessionFileLogger.log)
      .mockClear()
      .mockImplementationOnce(() => flushed.resolve());
    ws.emit('message', JSON.stringify({ type: 'unknown_message_type' }));
    await flushed.promise;
    expect(ws.send).toHaveBeenNthCalledWith(
      2,
      JSON.stringify(invalidMessage),
      expect.any(Function)
    );
    expect(sessionFileLogger.log).toHaveBeenCalledWith(
      'session-1',
      'OUT_TO_CLIENT',
      invalidMessage
    );
    expect(sessionLoadService.prepareLoad).not.toHaveBeenCalled();

    ws.emit('error', new Error('socket failed'));
    expect(logger.error).toHaveBeenCalledWith('Chat WebSocket error', expect.any(Error));
    expect(sessionFileLogger.log).toHaveBeenCalledWith('session-1', 'INFO', {
      event: 'connection_error',
      connectionId: 'conn-1',
      error: 'socket failed',
    });
  });
});
