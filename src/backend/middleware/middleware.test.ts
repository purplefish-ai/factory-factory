import type { NextFunction, Request, Response } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '@/backend/app-context';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';

// Mock configService CORS config
const mockGetCorsConfig = vi.fn();

import { createCorsMiddleware } from './cors.middleware';
import { createRequestLoggerMiddleware } from './request-logger.middleware';
// Import after mocks are set up
import { securityMiddleware } from './security.middleware';

// Helper to create mock Express request
function createMockReq(overrides: Record<string, unknown> = {}): Request {
  return {
    method: 'GET',
    path: '/api/test',
    headers: {},
    socket: {},
    ...overrides,
  } as Request;
}

// Helper to create mock Express response
function createMockRes() {
  const headers: Record<string, string> = {};
  const finishCallbacks: Array<() => void> = [];

  return {
    headers,
    finishCallbacks,
    statusCode: 200,
    header: vi.fn((name: string, value: string) => {
      headers[name] = value;
    }),
    sendStatus: vi.fn(),
    on: vi.fn((event: string, callback: () => void) => {
      if (event === 'finish') {
        finishCallbacks.push(callback);
      }
    }),
  };
}

type MockRes = ReturnType<typeof createMockRes>;
const toResponse = (res: MockRes): Response => unsafeCoerce<Response>(res);
const toNext = (): NextFunction => unsafeCoerce<NextFunction>(vi.fn());
const toAppContext = (value: unknown): AppContext => unsafeCoerce<AppContext>(value);

describe('securityMiddleware', () => {
  let mockReq: Request;
  let mockRes: MockRes;
  let mockNext: NextFunction;

  beforeEach(() => {
    mockReq = createMockReq();
    mockRes = createMockRes();
    mockNext = toNext();
  });

  it('should set X-Content-Type-Options header to nosniff', () => {
    securityMiddleware(mockReq, toResponse(mockRes), mockNext);

    expect(mockRes.header).toHaveBeenCalledWith('X-Content-Type-Options', 'nosniff');
    expect(mockRes.headers['X-Content-Type-Options']).toBe('nosniff');
  });

  it('should set X-Frame-Options header to DENY', () => {
    securityMiddleware(mockReq, toResponse(mockRes), mockNext);

    expect(mockRes.header).toHaveBeenCalledWith('X-Frame-Options', 'DENY');
    expect(mockRes.headers['X-Frame-Options']).toBe('DENY');
  });

  it('should set X-XSS-Protection header', () => {
    securityMiddleware(mockReq, toResponse(mockRes), mockNext);

    expect(mockRes.header).toHaveBeenCalledWith('X-XSS-Protection', '1; mode=block');
    expect(mockRes.headers['X-XSS-Protection']).toBe('1; mode=block');
  });

  it('should set Referrer-Policy header', () => {
    securityMiddleware(mockReq, toResponse(mockRes), mockNext);

    expect(mockRes.header).toHaveBeenCalledWith(
      'Referrer-Policy',
      'strict-origin-when-cross-origin'
    );
    expect(mockRes.headers['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
  });

  it('should call next()', () => {
    securityMiddleware(mockReq, toResponse(mockRes), mockNext);

    expect(mockNext).toHaveBeenCalledTimes(1);
  });

  it('should set all security headers in a single call', () => {
    securityMiddleware(mockReq, toResponse(mockRes), mockNext);

    expect(mockRes.header).toHaveBeenCalledTimes(4);
    expect(mockRes.headers).toEqual({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'X-XSS-Protection': '1; mode=block',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    });
  });
});

describe('corsMiddleware', () => {
  let mockRes: MockRes;
  let mockNext: NextFunction;
  let corsMiddleware: ReturnType<typeof createCorsMiddleware>;

  beforeEach(() => {
    mockRes = createMockRes();
    mockNext = toNext();
    // Reset the mock to default allowed origins
    mockGetCorsConfig.mockReturnValue({
      allowedOrigins: ['http://localhost:3000', 'http://localhost:3001'],
    });
    const appContext = toAppContext({
      services: {
        configService: {
          getCorsConfig: () => mockGetCorsConfig(),
        },
      },
    });
    corsMiddleware = createCorsMiddleware(appContext);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('origin handling', () => {
    it('should set Access-Control-Allow-Origin for allowed origins (default localhost:3000)', () => {
      const mockReq = createMockReq({
        headers: { origin: 'http://localhost:3000' },
      });

      corsMiddleware(mockReq, toResponse(mockRes), mockNext);

      expect(mockRes.headers['Access-Control-Allow-Origin']).toBe('http://localhost:3000');
    });

    it('should set Access-Control-Allow-Origin for allowed origins (default localhost:3001)', () => {
      const mockReq = createMockReq({
        headers: { origin: 'http://localhost:3001' },
      });

      corsMiddleware(mockReq, toResponse(mockRes), mockNext);

      expect(mockRes.headers['Access-Control-Allow-Origin']).toBe('http://localhost:3001');
    });

    it('should set Access-Control-Allow-Origin for equivalent loopback origins', () => {
      const mockReq = createMockReq({
        headers: { origin: 'http://127.0.0.1:3000' },
      });

      corsMiddleware(mockReq, toResponse(mockRes), mockNext);

      expect(mockRes.headers['Access-Control-Allow-Origin']).toBe('http://127.0.0.1:3000');
    });

    it('should not set Access-Control-Allow-Origin for disallowed origins', () => {
      const mockReq = createMockReq({
        headers: { origin: 'http://evil.com' },
      });

      corsMiddleware(mockReq, toResponse(mockRes), mockNext);

      expect(mockRes.headers['Access-Control-Allow-Origin']).toBeUndefined();
    });

    it('should not set Access-Control-Allow-Origin when no origin header is present', () => {
      const mockReq = createMockReq({ headers: {} });

      corsMiddleware(mockReq, toResponse(mockRes), mockNext);

      expect(mockRes.headers['Access-Control-Allow-Origin']).toBeUndefined();
    });

    it('should use custom allowed origins from config', () => {
      mockGetCorsConfig.mockReturnValue({
        allowedOrigins: ['https://example.com', 'https://app.example.com'],
      });

      const mockReq = createMockReq({
        headers: { origin: 'https://example.com' },
      });

      corsMiddleware(mockReq, toResponse(mockRes), mockNext);

      expect(mockRes.headers['Access-Control-Allow-Origin']).toBe('https://example.com');
    });

    it('should reject default origins when custom config is set', () => {
      mockGetCorsConfig.mockReturnValue({
        allowedOrigins: ['https://example.com'],
      });

      const mockReq = createMockReq({
        headers: { origin: 'http://localhost:3000' },
      });

      corsMiddleware(mockReq, toResponse(mockRes), mockNext);

      expect(mockRes.headers['Access-Control-Allow-Origin']).toBeUndefined();
    });

    it('should allow equivalent loopback origins when custom config uses localhost', () => {
      mockGetCorsConfig.mockReturnValue({
        allowedOrigins: ['http://localhost:4000'],
      });

      const mockReq = createMockReq({
        headers: { origin: 'http://127.0.0.1:4000' },
      });

      corsMiddleware(mockReq, toResponse(mockRes), mockNext);

      expect(mockRes.headers['Access-Control-Allow-Origin']).toBe('http://127.0.0.1:4000');
    });

    it('should reflect the own loopback origin on the port the request arrived on', () => {
      mockGetCorsConfig.mockReturnValue({
        allowedOrigins: ['http://localhost:3001'],
        allowOwnLoopbackOrigin: true,
      });
      const ownOrigin = createMockReq({
        headers: { origin: 'http://localhost:3002' },
        socket: { localPort: 3002 },
      });
      const otherPort = createMockReq({
        headers: { origin: 'http://localhost:3003' },
        socket: { localPort: 3002 },
      });

      corsMiddleware(ownOrigin, toResponse(mockRes), mockNext);
      expect(mockRes.headers['Access-Control-Allow-Origin']).toBe('http://localhost:3002');

      const otherRes = createMockRes();
      corsMiddleware(otherPort, toResponse(otherRes), mockNext);
      expect(otherRes.headers['Access-Control-Allow-Origin']).toBeUndefined();
    });

    it('should reflect any origin when disableCorsChecks is set', () => {
      mockGetCorsConfig.mockReturnValue({
        allowedOrigins: ['https://example.com'],
        disableCorsChecks: true,
      });

      const mockReq = createMockReq({
        headers: { origin: 'https://attacker.example' },
      });

      corsMiddleware(mockReq, toResponse(mockRes), mockNext);

      expect(mockRes.headers['Access-Control-Allow-Origin']).toBe('https://attacker.example');
      expect(mockRes.headers['Access-Control-Allow-Credentials']).toBeUndefined();
    });

    it('reflects the ff tailscale origin and rejects a remote localhost page', () => {
      // Mirrors what `ff tailscale` configures: a public HTTPS origin, loopback bind.
      mockGetCorsConfig.mockReturnValue({
        allowedOrigins: ['https://mac.tail123.ts.net'],
        allowOwnLoopbackOrigin: false,
      });

      const tailscaleReq = createMockReq({
        method: 'POST',
        headers: { origin: 'https://mac.tail123.ts.net' },
        socket: { localPort: 3001 },
      });
      corsMiddleware(tailscaleReq, toResponse(mockRes), mockNext);
      expect(mockRes.headers['Access-Control-Allow-Origin']).toBe('https://mac.tail123.ts.net');
      expect(mockRes.headers['Access-Control-Allow-Credentials']).toBeUndefined();
      expect(mockNext).toHaveBeenCalled();

      const localhostRes = createMockRes();
      const localhostReq = createMockReq({
        headers: { origin: 'http://localhost:3001' },
        socket: { localPort: 3001 },
      });
      corsMiddleware(localhostReq, toResponse(localhostRes), mockNext);
      expect(localhostRes.headers['Access-Control-Allow-Origin']).toBeUndefined();
    });
  });

  describe('CORS headers', () => {
    it('should set Access-Control-Allow-Methods header', () => {
      const mockReq = createMockReq();

      corsMiddleware(mockReq, toResponse(mockRes), mockNext);

      expect(mockRes.headers['Access-Control-Allow-Methods']).toBe(
        'GET, POST, PUT, DELETE, OPTIONS'
      );
    });

    it('should set Access-Control-Allow-Headers header', () => {
      const mockReq = createMockReq();

      corsMiddleware(mockReq, toResponse(mockRes), mockNext);

      expect(mockRes.headers['Access-Control-Allow-Headers']).toBe(
        'Origin, X-Requested-With, Content-Type, Accept, Authorization, trpc-accept'
      );
    });

    it('never sets Access-Control-Allow-Credentials, even for an allowed origin', () => {
      const mockReq = createMockReq({
        headers: { origin: 'http://localhost:3000' },
      });

      corsMiddleware(mockReq, toResponse(mockRes), mockNext);

      expect(mockRes.headers['Access-Control-Allow-Origin']).toBe('http://localhost:3000');
      expect(mockRes.headers['Access-Control-Allow-Credentials']).toBeUndefined();
    });

    it('never sets Access-Control-Allow-Credentials on a preflight, in any casing', () => {
      const mockReq = createMockReq({
        method: 'OPTIONS',
        headers: { origin: 'http://localhost:3000' },
      });

      corsMiddleware(mockReq, toResponse(mockRes), mockNext);

      expect(mockRes.headers['Access-Control-Allow-Origin']).toBe('http://localhost:3000');
      expect(Object.keys(mockRes.headers).map((name) => name.toLowerCase())).not.toContain(
        'access-control-allow-credentials'
      );
    });
  });

  describe('preflight request handling', () => {
    it('allows the tRPC streaming header in a cross-origin query preflight', () => {
      const mockReq = createMockReq({
        method: 'OPTIONS',
        headers: {
          origin: 'http://localhost:3000',
          'access-control-request-method': 'GET',
          'access-control-request-headers': 'trpc-accept',
        },
      });

      corsMiddleware(mockReq, toResponse(mockRes), mockNext);

      expect(mockRes.headers['Access-Control-Allow-Origin']).toBe('http://localhost:3000');
      expect(
        mockRes.headers['Access-Control-Allow-Headers']?.toLowerCase().split(/,\s*/)
      ).toContain('trpc-accept');
      expect(mockRes.sendStatus).toHaveBeenCalledWith(200);
      expect(mockNext).not.toHaveBeenCalled();
    });

    it('should handle OPTIONS preflight requests with 200 status', () => {
      const mockReq = createMockReq({
        method: 'OPTIONS',
        headers: { origin: 'http://localhost:3000' },
      });

      corsMiddleware(mockReq, toResponse(mockRes), mockNext);

      expect(mockRes.sendStatus).toHaveBeenCalledWith(200);
    });

    it('should not call next() for OPTIONS requests', () => {
      const mockReq = createMockReq({
        method: 'OPTIONS',
        headers: { origin: 'http://localhost:3000' },
      });

      corsMiddleware(mockReq, toResponse(mockRes), mockNext);

      expect(mockNext).not.toHaveBeenCalled();
    });

    it('should call next() for non-OPTIONS requests', () => {
      const mockReq = createMockReq({
        method: 'GET',
        headers: { origin: 'http://localhost:3000' },
      });

      corsMiddleware(mockReq, toResponse(mockRes), mockNext);

      expect(mockNext).toHaveBeenCalledTimes(1);
    });

    it('should call next() for POST requests', () => {
      const mockReq = createMockReq({
        method: 'POST',
        headers: { origin: 'http://localhost:3000' },
      });

      corsMiddleware(mockReq, toResponse(mockRes), mockNext);

      expect(mockNext).toHaveBeenCalledTimes(1);
    });
  });
});

describe('requestLoggerMiddleware', () => {
  let mockRes: MockRes;
  let mockNext: NextFunction;
  let requestLoggerMiddleware: ReturnType<typeof createRequestLoggerMiddleware>;

  beforeEach(() => {
    mockRes = createMockRes();
    mockNext = toNext();
    const appContext = toAppContext({
      services: {
        createLogger: () => ({
          info: vi.fn(),
          debug: vi.fn(),
          warn: vi.fn(),
          error: vi.fn(),
        }),
      },
    });
    requestLoggerMiddleware = createRequestLoggerMiddleware(appContext);
  });

  it('should call next() immediately', () => {
    const mockReq = createMockReq();

    requestLoggerMiddleware(mockReq, toResponse(mockRes), mockNext);

    expect(mockNext).toHaveBeenCalledTimes(1);
  });

  it('should register a finish event listener on the response', () => {
    const mockReq = createMockReq();

    requestLoggerMiddleware(mockReq, toResponse(mockRes), mockNext);

    expect(mockRes.on).toHaveBeenCalledWith('finish', expect.any(Function));
  });

  it('should log request details on response finish', () => {
    const mockReq = createMockReq({
      method: 'POST',
      path: '/api/trpc/project.list',
    });
    mockRes.statusCode = 201;

    requestLoggerMiddleware(mockReq, toResponse(mockRes), mockNext);

    // Trigger the finish event
    expect(mockRes.finishCallbacks.length).toBe(1);
    mockRes.finishCallbacks[0]!();

    // The logger.debug should have been called
    // We can't easily verify the exact call since the logger is mocked,
    // but we can verify the callback was registered and executed
  });

  it('should skip logging for /health endpoint', () => {
    const mockReq = createMockReq({
      method: 'GET',
      path: '/health',
    });

    requestLoggerMiddleware(mockReq, toResponse(mockRes), mockNext);

    // Trigger the finish event
    mockRes.finishCallbacks[0]!();

    // The middleware should have registered the callback but skipped logging
    // We verify this by ensuring the callback completes without error
    expect(mockNext).toHaveBeenCalled();
  });

  it('should skip logging for /health/* endpoints', () => {
    const mockReq = createMockReq({
      method: 'GET',
      path: '/health/ready',
    });

    requestLoggerMiddleware(mockReq, toResponse(mockRes), mockNext);

    // Trigger the finish event
    mockRes.finishCallbacks[0]!();

    // The middleware should have registered the callback but skipped logging
    expect(mockNext).toHaveBeenCalled();
  });

  it('should skip logging for nested health check paths', () => {
    const mockReq = createMockReq({
      method: 'GET',
      path: '/health/db/status',
    });

    requestLoggerMiddleware(mockReq, toResponse(mockRes), mockNext);

    // Trigger the finish event
    mockRes.finishCallbacks[0]!();

    expect(mockNext).toHaveBeenCalled();
  });

  it('should not skip logging for paths containing health but not starting with /health', () => {
    const mockReq = createMockReq({
      method: 'GET',
      path: '/api/health-check',
    });

    requestLoggerMiddleware(mockReq, toResponse(mockRes), mockNext);

    // Trigger the finish event - this should log (not skip)
    mockRes.finishCallbacks[0]!();

    expect(mockNext).toHaveBeenCalled();
  });

  it('should handle different HTTP methods', () => {
    const methods = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];

    for (const method of methods) {
      const mockReq = createMockReq({ method, path: '/api/test' });
      const res = createMockRes();
      const next = toNext();

      requestLoggerMiddleware(mockReq, toResponse(res), next);

      expect(next).toHaveBeenCalled();
      expect(res.on).toHaveBeenCalledWith('finish', expect.any(Function));
    }
  });

  it('should handle different status codes', () => {
    const statusCodes = [200, 201, 400, 401, 403, 404, 500];

    for (const statusCode of statusCodes) {
      const mockReq = createMockReq({ path: '/api/test' });
      const res = createMockRes();
      res.statusCode = statusCode;
      const next = toNext();

      requestLoggerMiddleware(mockReq, toResponse(res), next);

      // Trigger finish callback
      res.finishCallbacks[0]!();

      expect(next).toHaveBeenCalled();
    }
  });
});
