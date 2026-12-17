import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { expect, type Mock, vi } from 'vitest';
import type { WebSocketServer } from 'ws';
import type { AppContext } from '@/backend/app-context';
import type { WebSocketUpgradeHandler } from './upgrade-utils';

export const allowedOrigin = 'http://localhost:3000';

export const unauthorizedOrigin = {
  name: 'unauthorized origin',
  request: { headers: { origin: 'https://evil-attacker.com' } },
  expected: ['400 Bad Request', 'Unauthorized origin'],
};

export const missingOrigin = {
  name: 'missing Origin header',
  request: {},
  expected: ['400 Bad Request', 'Missing Origin header'],
};

export const rejectedOrigins = [unauthorizedOrigin, missingOrigin];

export const rejectedAddresses = [
  {
    name: 'untrusted remote address',
    request: {
      headers: { origin: allowedOrigin },
      socket: { remoteAddress: '203.0.113.10' },
    },
    expected: ['403 Forbidden', 'Untrusted remote address'],
  },
  {
    name: 'forwarded local upgrade',
    request: {
      headers: { origin: allowedOrigin, 'x-forwarded-for': '203.0.113.10' },
      socket: { remoteAddress: '127.0.0.1' },
    },
    expected: ['403 Forbidden', 'Forwarded WebSocket upgrades are not trusted'],
  },
];

export const missingWorkspaceId = {
  request: { headers: { origin: allowedOrigin }, socket: { remoteAddress: '127.0.0.1' } },
  expected: ['400 Bad Request'],
};

export const workspaceUpgradeRejections = [
  ...rejectedOrigins.map((test) => ({ ...test, query: '' })),
  ...rejectedAddresses.map((test) => ({ ...test, query: '?workspaceId=workspace-1' })),
];

interface UpgradeRejection {
  request: {
    headers?: IncomingMessage['headers'];
    socket?: Pick<IncomingMessage['socket'], 'remoteAddress'>;
  };
  expected: string[];
}

export function expectUpgradeRejected(
  handler: WebSocketUpgradeHandler,
  path: string,
  { request, expected }: UpgradeRejection
) {
  const socket = { write: vi.fn(), destroy: vi.fn() } as unknown as Duplex;
  const wss = { handleUpgrade: vi.fn() } as unknown as WebSocketServer;
  handler(
    request as IncomingMessage,
    socket,
    Buffer.alloc(0),
    new URL(path, 'http://localhost'),
    wss,
    new WeakMap()
  );

  for (const text of expected) {
    expect(socket.write).toHaveBeenCalledWith(expect.stringContaining(text));
  }
  expect(socket.destroy).toHaveBeenCalledTimes(1);
  expect(wss.handleUpgrade).not.toHaveBeenCalled();
}

export function createRejectionContext(services: Record<string, unknown> = {}): {
  appContext: AppContext;
  logger: { warn: Mock };
} {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const appContext = {
    services: {
      ...services,
      createLogger: () => logger,
      configService: {
        getCorsConfig: () => ({ allowedOrigins: [allowedOrigin], trustedLocalCidrs: [] }),
      },
    },
  } as unknown as AppContext;
  return { appContext, logger };
}
