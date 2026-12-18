/**
 * Backend Server Entry Point (CLI/Standalone Mode)
 *
 * This is the entry point for running the backend as a standalone server
 * (via CLI or direct node execution).
 *
 * Configuration is read from environment variables:
 * - DATABASE_PATH: SQLite database file path
 * - FRONTEND_STATIC_PATH: Path to frontend build (optional)
 * - BACKEND_PORT: Server port (default: 3001)
 * - NODE_ENV: Environment (development/production)
 */

import './load-env';
import { resolve } from 'node:path';
import type { UpdateSupervisorMessage } from '@/shared/application-updates';
import { createApplication } from './app-context';
import { registerFatalErrorHandlers } from './fatal-error-handlers';
import { acquireDataOwner } from './lib/data-directory-lock';
import { consumeDataOwnerHandoff } from './lib/env';
import { toError } from './lib/error-utils';
import { initializeRestoredPrompts } from './lib/prompt-snapshot';
import { assertSharedSqliteDriver, resolveSqliteDrivers } from './lib/sqlite-runtime.mjs';
import { createServer } from './server';
import { configService } from './services/config.service';
import { prepareRuntimeOwnership } from './services/session';
import { registerShutdownSignalHandlers } from './shutdown-signal-handlers';

// Direct backend launches bypass the CLI probe. Check the adapter this entry point uses.
const source = import.meta.filename.endsWith('.ts');
const packageRoot = resolve(import.meta.dirname, source ? '../..' : '../../..');
assertSharedSqliteDriver(resolveSqliteDrivers(packageRoot, source));

// Standalone backends (including launches by pre-lock CLIs) claim both paths
// themselves. Keep the claim through shutdown, until the process really exits.
const owner = await acquireDataOwner(
  configService.getDatabasePath(),
  configService.getWorktreeBaseDir(),
  consumeDataOwnerHandoff()
);
initializeRestoredPrompts(configService.getDatabasePath());
const application = createApplication();
application.services.acpRuntimeManager.configureDataOwner(await prepareRuntimeOwnership(owner));
const logger = application.services.createLogger('server');

// Create and start the server
const serverInstance = createServer(application);

// Register the server instance globally for access by tRPC endpoints
application.services.serverInstanceService.setInstance(serverInstance);

serverInstance
  .start()
  .then((url) => {
    owner.publish(url);
    if (process.connected && process.send) {
      process.send({ type: 'update-backend-ready' } satisfies UpdateSupervisorMessage, (error) => {
        if (error) {
          logger.warn('Failed to notify update supervisor that backend is ready', {
            error: error.message,
          });
        }
      });
    }
  })
  .catch(async (error) => {
    logger.error('Failed to start server', toError(error));
    // Publication can fail after startup has already launched agent processes.
    try {
      await serverInstance.stop();
    } catch (stopError) {
      logger.error('Failed to stop server after startup failure', toError(stopError));
    }
    process.exit(1);
  });

registerShutdownSignalHandlers({ logger, process, server: serverInstance });

registerFatalErrorHandlers({ logger, process, server: serverInstance });
