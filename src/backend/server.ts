/**
 * Backend Server Module
 *
 * Exports server creation and lifecycle functions for CLI/standalone mode
 * (index.ts).
 *
 * Configuration is passed via environment variables which must be set
 * BEFORE importing this module:
 * - DATABASE_PATH: SQLite database file path
 * - FRONTEND_STATIC_PATH: Path to frontend build (optional)
 * - BACKEND_PORT: Server port (default: 3001)
 * - NODE_ENV: Environment (development/production)
 */

import { existsSync } from 'node:fs';
import type { Server as HttpServer } from 'node:http';
import { createServer as createHttpServer } from 'node:http';
import { join } from 'node:path';
import { createExpressMiddleware } from '@trpc/server/adapters/express';
import express from 'express';
import { CHAT_IMAGE_ROUTE } from '@/shared/chat-image-ref';
import { WORKSPACE_FILE_DOWNLOAD_ROUTE } from '@/shared/workspace-file-download';
import type { Application } from './app-context';
import { createShutdownPlan, runShutdownPlan } from './application-shutdown';
import { toError } from './lib/error-utils';
import { eventLoopMonitor } from './lib/event-loop-monitor';
import { type CloseListeners, listenHttpServer } from './lib/http-listen';
import {
  createCorsMiddleware,
  createPrecompressedStatic,
  createRequestLoggerMiddleware,
  createResponseCompression,
  type PrecompressedDocument,
  readPrecompressedDocument,
  securityMiddleware,
  sendPrecompressedHtml,
} from './middleware';
import { createChatImageRouter } from './routers/chat-image.router';
import { createHealthRouter } from './routers/health.router';
import { createPortShareRouter } from './routers/port-share.router';
import {
  createChatUpgradeHandler,
  createDevLogsUpgradeHandler,
  createPostRunLogsUpgradeHandler,
  createSetupTerminalUpgradeHandler,
  createSnapshotsUpgradeHandler,
  createTerminalUpgradeHandler,
  createVoiceUpgradeHandler,
  createWebSocketServers,
  disposeChatTransportForApplication,
  disposeSnapshotsHandlerState,
} from './routers/websocket';
import { createWorkspaceFileDownloadRouter } from './routers/workspace-file-download.router';
import { appRouter, createContext } from './trpc/index';
import type { ServerInstance } from './types/server-instance';
const MAX_PORT = 65_535;

export { createApplication, disposeApplication } from './app-context';
export type { ServerInstance };

/**
 * Create and configure the backend server.
 * Environment variables must be set before calling this function.
 *
 * @param application - Fully composed application graph
 * @param requestedPort - Port to listen on (default: from BACKEND_PORT env or 3001)
 * @returns ServerInstance with start/stop methods
 */
export function createServer(application: Application, requestedPort?: number): ServerInstance {
  const { lifecycle, services } = application;
  const {
    acpTraceLogger,
    cleanupOldLogFiles,
    configService,
    createLogger,
    periodicTaskService,
    portShareService,
    ratchetService,
    reconciliationService,
    runScriptStateMachine,
    schedulerService,
    sessionFileLogger,
    sessionLifecycleService,
  } = services;
  const { archiveRecovery, idleSessionSuspension, interceptors, snapshotReconciliation } =
    lifecycle;

  const logger = createLogger('server');
  const REQUESTED_PORT = requestedPort ?? configService.getBackendPort();
  const REQUESTED_HOST = configService.getBackendHost();
  const ENDPOINT_HOST = REQUESTED_HOST ?? 'localhost';
  const PORT_BIND_MAX_ATTEMPTS = 10;
  let actualPort: number = REQUESTED_PORT;
  let explicitStartupStarted = false;
  let startupComplete = false;
  let cleanupStarted = false;
  let eventLoopMonitorStarted = false;
  let cleanupPromise: Promise<void> | null = null;

  const app = express();

  // Create HTTP server and WebSocket server
  const server = createHttpServer(app);
  const websocketServers = createWebSocketServers();
  const chatUpgradeHandler = createChatUpgradeHandler(application);
  const terminalUpgradeHandler = createTerminalUpgradeHandler(application);
  const setupTerminalUpgradeHandler = createSetupTerminalUpgradeHandler(application);
  const devLogsUpgradeHandler = createDevLogsUpgradeHandler(application);
  const postRunLogsUpgradeHandler = createPostRunLogsUpgradeHandler(application);
  const snapshotsUpgradeHandler = createSnapshotsUpgradeHandler(application);
  const voiceUpgradeHandler = createVoiceUpgradeHandler(application);
  const websocketUpgradeHandlers = new Map<string, typeof chatUpgradeHandler>([
    ['/chat', chatUpgradeHandler],
    ['/terminal', terminalUpgradeHandler],
    ['/setup-terminal', setupTerminalUpgradeHandler],
    ['/dev-logs', devLogsUpgradeHandler],
    ['/post-run-logs', postRunLogsUpgradeHandler],
    ['/snapshots', snapshotsUpgradeHandler],
    ['/voice', voiceUpgradeHandler],
  ]);

  const isAddressInUseError = (error: unknown): error is NodeJS.ErrnoException =>
    error instanceof Error && (error as NodeJS.ErrnoException).code === 'EADDRINUSE';

  // Closes the `::1` listener when BACKEND_HOST is unset (see listenHttpServer).
  let closeExtraListeners: CloseListeners = () => Promise.resolve();

  const listenOnPort = async (port: number): Promise<void> => {
    closeExtraListeners = await listenHttpServer(server, port, REQUESTED_HOST, {
      onIpv6Unavailable: (errorCode) => {
        logger.info('IPv6 loopback unavailable; listening on 127.0.0.1 only', { errorCode });
      },
    });
  };

  const bindServerWithPortFallback = async (): Promise<void> => {
    let lastAddressInUseError: NodeJS.ErrnoException | undefined;

    for (let attempt = 0; attempt < PORT_BIND_MAX_ATTEMPTS; attempt++) {
      const candidatePort = REQUESTED_PORT + attempt;
      if (candidatePort > MAX_PORT) {
        break;
      }

      try {
        await listenOnPort(candidatePort);
        actualPort = candidatePort;

        if (actualPort !== REQUESTED_PORT) {
          logger.warn('Requested port in use, using alternative', {
            requestedPort: REQUESTED_PORT,
            actualPort,
          });
        }

        return;
      } catch (error) {
        if (!isAddressInUseError(error)) {
          throw error;
        }

        lastAddressInUseError = error;
      }
    }

    const error = new Error(
      `Could not bind server to an available port starting from ${REQUESTED_PORT}`
    );
    error.cause = lastAddressInUseError;
    throw error;
  };

  const closeBoundServer = async (): Promise<void> => {
    // Close both listeners together: `server.close()` also ends idle
    // connections accepted on `::1`, which the companion close waits for.
    await Promise.all([
      closeExtraListeners(),
      server.listening
        ? new Promise<void>((resolve, reject) => {
            server.close((error) => {
              if (error) {
                reject(error);
                return;
              }
              resolve();
            });
          })
        : undefined,
    ]);
  };

  const closeWebSocketServer = (): Promise<void> => websocketServers.close();

  // ============================================================================
  // WebSocket Heartbeat - Detect zombie connections
  // ============================================================================
  const HEARTBEAT_INTERVAL_MS = 30_000;
  const wsAliveMap = new WeakMap<import('ws').WebSocket, boolean>();

  const heartbeatInterval = setInterval(() => {
    websocketServers.clients().forEach((ws) => {
      if (wsAliveMap.get(ws) === false) {
        logger.info('Terminating unresponsive WebSocket connection');
        ws.terminate();
        return;
      }
      wsAliveMap.set(ws, false);
      ws.ping();
    });
  }, HEARTBEAT_INTERVAL_MS);

  // ============================================================================
  // Middleware
  // ============================================================================
  app.use(securityMiddleware);
  app.use(createCorsMiddleware(application));
  app.use(createRequestLoggerMiddleware(application));
  app.use(express.json({ limit: '10mb' }));
  app.use((_req, res, next) => {
    if (!explicitStartupStarted || startupComplete) {
      next();
      return;
    }

    res.set('Retry-After', '1');
    res.status(503).json({
      error: 'Service starting',
      message: 'Backend startup is still completing. Please retry shortly.',
    });
  });

  // ============================================================================
  // Initialize Interceptors
  // ============================================================================
  interceptors.register();

  // ============================================================================
  // Mount HTTP Routes
  // ============================================================================
  app.use('/health', createHealthRouter(application));
  // Before the SPA fallback, which would otherwise answer every GET.
  app.use('/proxy', createPortShareRouter(application));
  app.use(CHAT_IMAGE_ROUTE, createChatImageRouter(application));
  app.use(WORKSPACE_FILE_DOWNLOAD_ROUTE, createWorkspaceFileDownloadRouter(application));
  app.use(
    '/api/trpc',
    createResponseCompression(),
    createExpressMiddleware({
      router: appRouter,
      createContext: createContext(application),
    })
  );

  // ============================================================================
  // Static File Serving (Production Mode)
  // ============================================================================
  const frontendStaticPath = configService.getFrontendStaticPath();
  let indexHtmlReloadInterval: NodeJS.Timeout | null = null;
  if (frontendStaticPath && existsSync(frontendStaticPath)) {
    logger.info('Serving static files from', { path: frontendStaticPath });
    const indexHtmlPath = join(frontendStaticPath, 'index.html');
    let indexHtml: PrecompressedDocument | null = null;
    const loadStaticIndexHtml = (message: string) => {
      try {
        indexHtml = readPrecompressedDocument(indexHtmlPath);
        if (indexHtmlReloadInterval !== null) {
          clearInterval(indexHtmlReloadInterval);
          indexHtmlReloadInterval = null;
        }
      } catch (error) {
        logger.debug(message, {
          path: indexHtmlPath,
          error: toError(error).message,
        });
      }
    };
    loadStaticIndexHtml('Failed to load static index.html for SPA fallback');
    if (indexHtml === null) {
      indexHtmlReloadInterval = setInterval(() => {
        loadStaticIndexHtml('Failed to reload static index.html for SPA fallback');
      }, 5000);
      indexHtmlReloadInterval.unref?.();
    }

    // Serve hashed assets (JS, CSS in /assets/) with long cache - they have content hashes.
    // Both static handlers prefer the build's .br/.gz siblings when the client accepts them.
    app.use(
      '/assets',
      createPrecompressedStatic(join(frontendStaticPath, 'assets'), {
        maxAge: '1y',
        immutable: true,
        etag: false, // Not needed with immutable content-hashed files
      })
    );
    // A missing hashed asset is usually a chunk from a build that has since been
    // replaced. Answer 404 rather than letting the SPA fallback return index.html
    // as a 200, which the browser would try to run as the module.
    app.use('/assets', (_req, res) => {
      res.set('Cache-Control', 'no-store');
      res.status(404).send('Not found');
    });

    // Serve other static files (favicon, images, etc.) with moderate cache
    app.use(
      createPrecompressedStatic(frontendStaticPath, {
        maxAge: '1d',
        etag: true,
        index: false, // Don't serve index.html from here - handle it separately below
        setHeaders: (res, filePath) => {
          // Override cache for index.html if accessed directly via /index.html
          if (filePath.endsWith('index.html')) {
            res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.set('Pragma', 'no-cache');
            res.set('Expires', '0');
          }
        },
      })
    );

    // SPA fallback - serve index.html with no-cache so browsers always get fresh version
    app.get('/{*splat}', (req, res, next) => {
      if (
        req.path.startsWith('/api') ||
        req.path.startsWith('/health') ||
        req.path === '/chat' ||
        req.path === '/terminal' ||
        req.path === '/setup-terminal' ||
        req.path === '/dev-logs' ||
        req.path === '/post-run-logs' ||
        req.path === '/snapshots'
      ) {
        return next();
      }
      // Set no-cache headers for index.html so browsers always check for updates
      res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.set('Pragma', 'no-cache');
      res.set('Expires', '0');
      if (indexHtml === null) {
        logger.debug('Failed to serve index.html for SPA fallback', {
          path: req.path,
          error: 'index.html was not loaded at startup',
        });
        res.status(503).send('Service temporarily unavailable. Please refresh the page.');
        return;
      }
      sendPrecompressedHtml(req, res, indexHtml);
    });
  }

  // ============================================================================
  // Error Handling
  // ============================================================================
  app.use(
    (err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      logger.error('Unhandled error', err);
      res.status(500).json({
        error: 'Internal server error',
        message: configService.isDevelopment() ? err.message : 'An unexpected error occurred',
      });
    }
  );

  // ============================================================================
  // WebSocket Upgrade Handler
  // ============================================================================
  server.on('upgrade', (request, socket, head) => {
    let url: URL;
    try {
      url = new URL(request.url || '', `http://${request.headers.host}`);
    } catch {
      socket.destroy();
      return;
    }

    if (explicitStartupStarted && !startupComplete) {
      socket.write(
        'HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nRetry-After: 1\r\n\r\n'
      );
      socket.destroy();
      return;
    }

    const upgradeHandler = websocketUpgradeHandlers.get(url.pathname);
    if (upgradeHandler) {
      upgradeHandler(
        request,
        socket,
        head,
        url,
        websocketServers.forPath(url.pathname),
        wsAliveMap
      );
      return;
    }

    socket.destroy();
  });

  // ============================================================================
  // Cleanup Logic
  // ============================================================================
  const runStartupTask = async (errorMessage: string, task: () => Promise<void>): Promise<void> => {
    try {
      await task();
    } catch (error) {
      logger.error(errorMessage, toError(error));
    }
  };

  /**
   * Cleanup stops every background job as soon as it begins, so a start issued
   * after that would revive a job that nothing stops again before the database
   * disconnects. Re-check after each await.
   */
  const startBackgroundWork = async (): Promise<void> => {
    if (cleanupStarted) {
      return;
    }
    reconciliationService.startPeriodicCleanup();
    services.activityLedger?.startMaintenance();
    schedulerService.start();
    await ratchetService.start();
    if (cleanupStarted) {
      return;
    }
    periodicTaskService.start();
    services.worktreeTrashReclaimer.start();
    services.agentRuntime?.start();
    services.humanPrompts?.start();
    // Provisioning (git, startup script, agent session) can take minutes, so it
    // must not hold back readiness. `stopPeriodicCleanup` drains it.
    reconciliationService.startNewWorkspaceInitialization();
  };

  const assertStartupNotInterrupted = (): void => {
    if (cleanupStarted) {
      throw new Error('Server startup interrupted by shutdown');
    }
  };

  /** Readiness work that must not run once shutdown has begun. */
  const startRuntimeWork = async (): Promise<void> => {
    // Before readiness, so a crashed backend's leftover Serve listener cannot
    // make the first share of that port fail as already configured.
    await portShareService.stopStaleShares();
    assertStartupNotInterrupted();
    await interceptors.start();
    await startBackgroundWork();
    assertStartupNotInterrupted();
  };

  const performCleanup = (): Promise<void> => {
    if (cleanupPromise !== null) {
      return cleanupPromise;
    }

    cleanupStarted = true;
    // Release the shared monitor first so a failing cleanup step cannot leak it.
    if (eventLoopMonitorStarted) {
      eventLoopMonitorStarted = false;
      eventLoopMonitor.stop();
    }
    logger.info('Starting graceful cleanup');
    // The shared plan signals every background job now so none starts new
    // work during teardown, and lets their in-flight runs drain concurrently
    // with it and with each other: shutdown then waits for the slowest drain
    // rather than the sum of them. Drains are awaited only after sessions and
    // processes are torn down: reconciliation's includes startup workspace
    // initialization, whose in-flight startup script cannot be cancelled and
    // may outlast the stop budget, and new agent sessions fail fast once
    // clients are stopped. A failed drain is logged and blocks neither the
    // other drains nor the disconnect. A failed step is logged, the remaining
    // steps still run, and cleanup then rejects.
    const stepFailures: unknown[] = [];
    const plan = createShutdownPlan(application, {
      settleServerWork: () => {
        clearInterval(heartbeatInterval);
        if (indexHtmlReloadInterval !== null) {
          clearInterval(indexHtmlReloadInterval);
          indexHtmlReloadInterval = null;
        }
      },
      closeTransports: async () => {
        await closeWebSocketServer();
        disposeChatTransportForApplication(application);
        disposeSnapshotsHandlerState(application);
        await closeBoundServer();
      },
    });
    cleanupPromise = runShutdownPlan(plan, ({ kind, name, error }) => {
      if (kind === 'job') {
        logger.error('Failed to stop background job', toError(error), { job: name });
        return;
      }
      logger.error('Failed to stop application component', toError(error), { step: name });
      stepFailures.push(error);
    }).then(() => {
      if (stepFailures.length > 0) {
        throw new AggregateError(stepFailures, 'Graceful cleanup failed');
      }
      logger.info('Graceful cleanup completed');
    });

    return cleanupPromise;
  };

  // ============================================================================
  // Return Server Instance
  // ============================================================================
  return {
    async start(): Promise<string> {
      if (cleanupStarted) {
        throw new Error('Server has already been stopped');
      }

      if (explicitStartupStarted) {
        throw new Error('Server startup has already been initiated');
      }

      explicitStartupStarted = true;
      startupComplete = false;

      logger.info('Database path', {
        path: configService.getDatabasePath(),
        source: configService.getDatabasePathFromEnv() ? 'DATABASE_PATH env var' : 'default',
      });

      const runStartupReconciliation = async (): Promise<void> => {
        await runStartupTask('Failed to cleanup orphan sessions on startup', () =>
          reconciliationService.cleanupOrphans()
        );

        // Reset agent sessions that were persisted as RUNNING by a prior process.
        // Live ACP runtimes are in-memory only, so after a backend restart these
        // records must not drive workspace "Working" state.
        await runStartupTask('Failed to recover stale agent sessions on startup', async () => {
          const recoveredCount = await sessionLifecycleService.recoverStaleRunningSessions();
          if (recoveredCount > 0) {
            logger.info('Recovered stale agent session states on startup', {
              recoveredCount,
            });
          }
        });

        // Fail workspaces left stuck in PROVISIONING by a crash. NEW workspaces
        // are initialized in the background once startup completes.
        await runStartupTask('Failed to reconcile workspaces on startup', () =>
          reconciliationService.recoverStaleProvisioningWorkspaces()
        );

        // Reset run script states left in transient STARTING/STOPPING by a prior crash
        await runStartupTask('Failed to recover stale run script states on startup', () =>
          runScriptStateMachine.recoverStaleStates()
        );
      };

      try {
        eventLoopMonitor.start();
        eventLoopMonitorStarted = true;
        await bindServerWithPortFallback();
        await runStartupReconciliation();
        if (cleanupStarted) {
          throw new Error('Server startup interrupted by shutdown');
        }

        // Resuming interrupted archives can outlast the CLI startup deadline, so
        // the job's first run starts now without delaying readiness.
        archiveRecovery.start();

        snapshotReconciliation.start();
        services.workspaceMetadata?.start();
        idleSessionSuspension.start();

        logger.info('Backend server started', {
          port: actualPort,
          environment: configService.getEnvironment(),
        });
        if (configService.shouldEmitBackendPort()) {
          process.stdout.write(`BACKEND_PORT:${actualPort}\n`);
        }

        sessionFileLogger.cleanupOldLogs();
        acpTraceLogger.cleanupOldLogs();
        await runStartupTask('Failed to clean up old server logs', async () => {
          const deletedCount = await cleanupOldLogFiles();
          if (deletedCount > 0) {
            logger.info('Cleaned up old server log files', { deletedCount });
          }
        });
        await startRuntimeWork();
        startupComplete = true;
        // The built-in project whose agents manage work across projects. Creating
        // its repository runs Git, so it must not hold back readiness.
        void runStartupTask('Failed to set up the Chief of Staff project', async () => {
          await services.ensureChiefOfStaffProject();
        });
        // Restore launcher capabilities and warm the model lists and default
        // models without delaying readiness, so the launcher opens from cache.
        void runStartupTask('Failed to warm launcher options', () =>
          services.sessionConfigService.warmLaunchOptions()
        );
        // Each provider warms independently; failures are still reported.
        for (const [provider, catalog] of [
          ['Claude', services.claudeModelCatalogService],
          ['Codex', services.codexModelCatalogService],
        ] as const) {
          void runStartupTask(`Failed to warm ${provider} model catalog`, async () => {
            await catalog.getModels();
          });
        }

        logger.info('Server endpoints available', {
          server: `http://${ENDPOINT_HOST}:${actualPort}`,
          health: `http://${ENDPOINT_HOST}:${actualPort}/health`,
          healthAll: `http://${ENDPOINT_HOST}:${actualPort}/health/all`,
          trpc: `http://${ENDPOINT_HOST}:${actualPort}/api/trpc`,
          wsChat: `ws://${ENDPOINT_HOST}:${actualPort}/chat`,
          wsTerminal: `ws://${ENDPOINT_HOST}:${actualPort}/terminal`,
          wsSnapshots: `ws://${ENDPOINT_HOST}:${actualPort}/snapshots`,
        });

        return `http://${ENDPOINT_HOST}:${actualPort}`;
      } catch (error) {
        startupComplete = false;
        await performCleanup();
        throw error;
      }
    },

    async stop(): Promise<void> {
      await performCleanup();
    },

    getPort(): number {
      return actualPort;
    },

    getHttpServer(): HttpServer {
      return server;
    },
  };
}
