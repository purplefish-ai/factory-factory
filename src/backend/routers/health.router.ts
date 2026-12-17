import { Router } from 'express';
import type { AppContext } from '@/backend/app-context';
import { HTTP_STATUS } from '@/backend/constants/http';
import { toError } from '@/backend/lib/error-utils';
import { eventLoopMonitor } from '@/backend/lib/event-loop-monitor';

// ============================================================================
// Health Check Routes
// ============================================================================

export function createHealthRouter(appContext: AppContext): Router {
  const router = Router();
  const { configService, createLogger, settingsHealthService, sessionDomainService } =
    appContext.services;
  const logger = createLogger('health-route');

  /**
   * GET /health
   * Basic health check - returns service status and metadata
   */
  router.get('/', (_req, res) => {
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      service: 'factoryfactory-backend',
      version: configService.getAppVersion(),
      environment: configService.getEnvironment(),
    });
  });

  /**
   * GET /health/database
   * Database connectivity health check
   */
  router.get('/database', async (_req, res) => {
    try {
      await settingsHealthService.checkDatabaseConnection();
      res.json({
        status: 'ok',
        timestamp: new Date().toISOString(),
        database: 'connected',
      });
    } catch (error) {
      logger.error('Database health check failed', toError(error));
      res.status(HTTP_STATUS.SERVICE_UNAVAILABLE).json({
        status: 'error',
        timestamp: new Date().toISOString(),
        database: 'disconnected',
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  /**
   * GET /health/all
   * Comprehensive health check - database status, plus
   * event-loop lag since the previous call and the session runtime
   * combinations counted since start (observation for the runtime redesign)
   */
  router.get('/all', async (_req, res) => {
    let database: { status: 'ok' | 'error'; details?: string };

    try {
      await settingsHealthService.checkDatabaseConnection();
      database = { status: 'ok' };
    } catch (error) {
      database = {
        status: 'error',
        details: error instanceof Error ? error.message : 'Unknown error',
      };
    }

    // Informational only: lag does not change the overall status.
    const eventLoop = eventLoopMonitor.read();

    const overallStatus = database.status;
    res.status(overallStatus === 'error' ? HTTP_STATUS.SERVICE_UNAVAILABLE : HTTP_STATUS.OK).json({
      status: overallStatus,
      timestamp: new Date().toISOString(),
      checks: { database },
      ...(eventLoop ? { eventLoop } : {}),
      sessionRuntimeCombinations: sessionDomainService.runtimeCombinations.counts(),
    });
  });

  return router;
}
