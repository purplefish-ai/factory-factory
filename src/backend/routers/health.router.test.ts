import express from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { AppContext } from '@/backend/app-context';
import { eventLoopMonitor } from '@/backend/lib/event-loop-monitor';
import { sendTestRequest } from '@/backend/testing/http-test-utils';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';

const mockQueryRaw = vi.fn();
const mockGetEnvironment = vi.fn();
const mockGetAppVersion = vi.fn();
const mockGetApiUsageStats = vi.fn();
const mockGetRuntimeCombinationReport = vi.fn();

import { createHealthRouter } from './health.router';

describe('healthRouter', () => {
  let app: express.Express;

  beforeEach(() => {
    vi.clearAllMocks();
    app = express();
    const appContext = unsafeCoerce<AppContext>({
      services: {
        settingsHealthService: {
          checkDatabaseConnection: () => mockQueryRaw(),
        },
        configService: {
          getEnvironment: () => mockGetEnvironment(),
          getAppVersion: () => mockGetAppVersion(),
        },
        createLogger: () => ({
          info: vi.fn(),
          debug: vi.fn(),
          warn: vi.fn(),
          error: vi.fn(),
        }),
        rateLimiter: {
          getApiUsageStats: () => mockGetApiUsageStats(),
        },
        sessionDomainService: {
          runtimeCombinations: { counts: () => mockGetRuntimeCombinationReport() },
        },
      },
    });

    app.use('/health', createHealthRouter(appContext));

    // Set default mock returns
    mockGetEnvironment.mockReturnValue('development');
    mockGetAppVersion.mockReturnValue('0.1.0');
    mockQueryRaw.mockResolvedValue([{ '1': 1 }]);
    mockGetApiUsageStats.mockReturnValue({
      requestsLastMinute: 10,
      requestsLastHour: 100,
      totalRequests: 500,
      queueDepth: 0,
      isRateLimited: false,
    });
  });

  describe('GET / (basic health)', () => {
    it('returns status ok', async () => {
      const response = await sendTestRequest(app, { path: '/health' });

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('status', 'ok');
    });

    it('returns timestamp', async () => {
      const beforeTime = new Date().toISOString();
      const response = await sendTestRequest(app, { path: '/health' });
      const afterTime = new Date().toISOString();

      expect(response.status).toBe(200);
      const { timestamp } = z.object({ timestamp: z.string() }).parse(response.body);
      expect(timestamp >= beforeTime).toBe(true);
      expect(timestamp <= afterTime).toBe(true);
    });

    it('returns service name', async () => {
      const response = await sendTestRequest(app, { path: '/health' });

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('service', 'factoryfactory-backend');
    });

    it('returns environment', async () => {
      mockGetEnvironment.mockReturnValue('production');

      const response = await sendTestRequest(app, { path: '/health' });

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('environment', 'production');
    });

    it('returns version', async () => {
      const response = await sendTestRequest(app, { path: '/health' });

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('version');
    });
  });

  describe('GET /database', () => {
    it('returns status ok when database is connected', async () => {
      mockQueryRaw.mockResolvedValue([{ '1': 1 }]);

      const response = await sendTestRequest(app, { path: '/health/database' });

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('status', 'ok');
      expect(response.body).toHaveProperty('database', 'connected');
      expect(response.body).toHaveProperty('timestamp');
    });

    it('returns status 503 when database query fails', async () => {
      mockQueryRaw.mockRejectedValue(new Error('Connection refused'));

      const response = await sendTestRequest(app, { path: '/health/database' });

      expect(response.status).toBe(503);
      expect(response.body).toHaveProperty('status', 'error');
      expect(response.body).toHaveProperty('database', 'disconnected');
      expect(response.body).toHaveProperty('error', 'Connection refused');
      expect(response.body).toHaveProperty('timestamp');
    });

    it('handles unknown error types', async () => {
      mockQueryRaw.mockRejectedValue('Unknown error string');

      const response = await sendTestRequest(app, { path: '/health/database' });

      expect(response.status).toBe(503);
      expect(response.body).toHaveProperty('status', 'error');
      expect(response.body).toHaveProperty('error', 'Unknown error');
    });
  });

  describe('GET /all (comprehensive)', () => {
    it('returns overall status ok when all checks pass', async () => {
      mockQueryRaw.mockResolvedValue([{ '1': 1 }]);
      mockGetApiUsageStats.mockReturnValue({
        requestsLastMinute: 10,
        requestsLastHour: 100,
        totalRequests: 500,
        queueDepth: 0,
        isRateLimited: false,
      });

      const response = await sendTestRequest(app, { path: '/health/all' });

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('status', 'ok');
      expect(response.body).toHaveProperty('timestamp');
      expect(response.body).toHaveProperty('checks');
      expect(response.body).toHaveProperty('checks.database.status', 'ok');
      expect(response.body).toHaveProperty('checks.rateLimiter.status', 'ok');
    });

    it('includes event-loop lag without affecting the overall status', async () => {
      mockQueryRaw.mockResolvedValue([{ '1': 1 }]);
      mockGetApiUsageStats.mockReturnValue({
        requestsLastMinute: 10,
        requestsLastHour: 100,
        totalRequests: 500,
        queueDepth: 0,
        isRateLimited: false,
      });
      eventLoopMonitor.start();

      try {
        const response = await sendTestRequest(app, { path: '/health/all' });

        expect(response.status).toBe(200);
        expect(response.body).toHaveProperty('status', 'ok');
        expect(response.body).toMatchObject({
          eventLoop: {
            windowMs: expect.any(Number),
            utilization: expect.any(Number),
            delayMs: {
              mean: expect.any(Number),
              p50: expect.any(Number),
              p99: expect.any(Number),
              max: expect.any(Number),
            },
          },
        });
      } finally {
        eventLoopMonitor.stop();
      }
    });

    it('reports session runtime combination counts without affecting the overall status', async () => {
      const counts = {
        combinations: { 'error/alive/WORKING': 1 },
        transitions: { 'running/alive/WORKING -> error/alive/WORKING': 1 },
        flagged: [
          {
            combination: 'error/alive/WORKING',
            verdict: 'meaningless',
            caller: 'markError',
            count: 1,
          },
        ],
      };
      mockGetRuntimeCombinationReport.mockReturnValueOnce(counts);

      const response = await sendTestRequest(app, { path: '/health/all' });

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('status', 'ok');
      expect(response.body).toHaveProperty('sessionRuntimeCombinations', counts);
    });

    it('returns status degraded when rate limited', async () => {
      mockQueryRaw.mockResolvedValue([{ '1': 1 }]);
      mockGetApiUsageStats.mockReturnValue({
        requestsLastMinute: 60,
        requestsLastHour: 1000,
        totalRequests: 5000,
        queueDepth: 10,
        isRateLimited: true,
      });

      const response = await sendTestRequest(app, { path: '/health/all' });

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('status', 'degraded');
      expect(response.body).toHaveProperty('checks.database.status', 'ok');
      expect(response.body).toHaveProperty('checks.rateLimiter.status', 'degraded');
      expect(response.body).toHaveProperty('checks.rateLimiter.details.isRateLimited', true);
    });

    it('returns status error when database fails', async () => {
      mockQueryRaw.mockRejectedValue(new Error('Database connection lost'));
      mockGetApiUsageStats.mockReturnValue({
        requestsLastMinute: 10,
        requestsLastHour: 100,
        totalRequests: 500,
        queueDepth: 0,
        isRateLimited: false,
      });

      const response = await sendTestRequest(app, { path: '/health/all' });

      expect(response.status).toBe(503);
      expect(response.body).toHaveProperty('status', 'error');
      expect(response.body).toHaveProperty('checks.database.status', 'error');
      expect(response.body).toHaveProperty('checks.database.details', 'Database connection lost');
      expect(response.body).toHaveProperty('checks.rateLimiter.status', 'ok');
    });

    it('returns error status over degraded when both database fails and rate limited', async () => {
      mockQueryRaw.mockRejectedValue(new Error('Database error'));
      mockGetApiUsageStats.mockReturnValue({
        requestsLastMinute: 60,
        requestsLastHour: 1000,
        totalRequests: 5000,
        queueDepth: 10,
        isRateLimited: true,
      });

      const response = await sendTestRequest(app, { path: '/health/all' });

      expect(response.status).toBe(503);
      expect(response.body).toHaveProperty('status', 'error');
      expect(response.body).toHaveProperty('checks.database.status', 'error');
      expect(response.body).toHaveProperty('checks.rateLimiter.status', 'degraded');
    });

    it('includes rate limiter stats', async () => {
      mockQueryRaw.mockResolvedValue([{ '1': 1 }]);
      mockGetApiUsageStats.mockReturnValue({
        requestsLastMinute: 25,
        requestsLastHour: 200,
        totalRequests: 1000,
        queueDepth: 5,
        isRateLimited: false,
      });

      const response = await sendTestRequest(app, { path: '/health/all' });

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('checks.rateLimiter.details', {
        requestsLastMinute: 25,
        isRateLimited: false,
      });
    });

    it('handles unknown database error types', async () => {
      mockQueryRaw.mockRejectedValue('String error');
      mockGetApiUsageStats.mockReturnValue({
        requestsLastMinute: 10,
        requestsLastHour: 100,
        totalRequests: 500,
        queueDepth: 0,
        isRateLimited: false,
      });

      const response = await sendTestRequest(app, { path: '/health/all' });

      expect(response.status).toBe(503);
      expect(response.body).toHaveProperty('checks.database.details', 'Unknown error');
    });
  });
});
