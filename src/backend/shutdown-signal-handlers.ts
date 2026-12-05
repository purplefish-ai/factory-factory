import { toError } from './lib/error-utils';

type ShutdownSignal = 'SIGTERM' | 'SIGINT' | 'SIGHUP';
/** After a hangup no one is left to escalate a stuck shutdown, so it ends the process. */
const HANGUP_SHUTDOWN_TIMEOUT_MS = 30_000;

interface ShutdownDependencies {
  process: {
    on(event: ShutdownSignal, listener: () => void): unknown;
    exit(code: number): void;
  };
  logger: {
    info(message: string): void;
    error(message: string, error: unknown): void;
  };
  server: { stop(): Promise<void> };
}

export function registerShutdownSignalHandlers({
  process,
  logger,
  server,
}: ShutdownDependencies): void {
  let shuttingDown = false;
  const shutdown = (signal: ShutdownSignal): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info(`${signal} received, shutting down gracefully`);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const stopped =
      signal === 'SIGHUP'
        ? Promise.race([
            server.stop(),
            new Promise<never>((_resolve, reject) => {
              timeout = setTimeout(
                () => reject(new Error('Shutdown after SIGHUP timed out')),
                HANGUP_SHUTDOWN_TIMEOUT_MS
              );
            }),
          ])
        : server.stop();
    void stopped.then(
      () => {
        clearTimeout(timeout);
        process.exit(0);
      },
      (error: unknown) => {
        clearTimeout(timeout);
        logger.error('Failed to shut down server', toError(error));
        process.exit(1);
      }
    );
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  // A closed terminal: agent adapters lead their own process groups and do not get its hangup,
  // so the server must stop them rather than die by the default action.
  process.on('SIGHUP', () => shutdown('SIGHUP'));
}
