import { unlinkSync } from 'node:fs';
import { styleOut } from './terminal-style';

export function removeServePortFile(portFilePath: string): void {
  try {
    unlinkSync(portFilePath);
  } catch {
    // Startup may fail before creating the port file.
  }
}

export function registerServeShutdownHandlers(controller: AbortController, portFilePath: string) {
  const shutdown = (signal: string) => {
    if (!controller.signal.aborted) {
      console.log(styleOut('yellow', `\n  🛑 ${signal} received, shutting down...`));
      // Stop advertising the service before the child shutdown grace period.
      removeServePortFile(portFilePath);
      controller.abort();
    }
  };
  const onInterrupt = () => shutdown('SIGINT');
  const onTerminate = () => shutdown('SIGTERM');
  // A closed terminal hangs up: stop the server so it stops the agents it started.
  const onHangup = () => shutdown('SIGHUP');
  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onTerminate);
  process.on('SIGHUP', onHangup);
  return () => {
    process.off('SIGINT', onInterrupt);
    process.off('SIGTERM', onTerminate);
    process.off('SIGHUP', onHangup);
  };
}
