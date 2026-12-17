import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import type { Command } from 'commander';
import type { DataOwner } from '@/backend/lib/data-directory-lock';
import { runMigrationsWithBackup } from '@/backend/migrate-with-backup';
import { getCurrentProcessEnv } from '@/backend/services/logger.service';
import { stopChild, watchChild } from './child-lifecycle';
import { acquireCliOwner, resolveDatabasePath } from './database-path';
import { forwardDiagnosticOutput } from './diagnostic-output';
import { describeMigrationFailure, resolveUnknownMigrationPolicy } from './migration-policy';
import { ensureDataDir, findAvailablePort } from './runtime-utils';
import { startFactoryFactoryServer } from './server-startup';
import { discoverTailscale, parsePort } from './tailscale-client';
import { supportsTerminalQrRendering, tryRenderTerminalQrCode } from './terminal-qr';
import { styleErr, styleOut } from './terminal-style';

interface TailscaleOptions {
  backendPort: number;
  httpsPort: number;
  databasePath?: string;
}

export async function runTailscaleSession(params: {
  projectRoot: string;
  options: TailscaleOptions;
  signal: AbortSignal;
}): Promise<void> {
  const { projectRoot, options, signal } = params;
  let owner: DataOwner | undefined;
  const children: ChildProcess[] = [];
  const watchers: ReturnType<typeof watchChild>[] = [];
  const outputDisposers: (() => void)[] = [];
  let onAbort = () => {
    /* No abort listener exists before children start. */
  };
  try {
    signal.throwIfAborted();
    const origin = await discoverTailscale(options.httpsPort, signal);
    signal.throwIfAborted();
    const databasePath = resolveDatabasePath({ databasePath: options.databasePath });
    owner = await acquireCliOwner(databasePath);
    ensureDataDir(databasePath);
    try {
      await runMigrationsWithBackup({
        databasePath,
        migrationsPath: join(projectRoot, 'prisma', 'migrations'),
        log: console.log,
        unknownMigrations: resolveUnknownMigrationPolicy({ env: getCurrentProcessEnv() }),
      });
    } catch (error) {
      // Worded like every other command's migration failure.
      throw new Error(describeMigrationFailure(error), { cause: error });
    }
    const requestedPort = await findAvailablePort(options.backendPort, { maxAttempts: 50, signal });
    signal.throwIfAborted();
    const backend = await startFactoryFactoryServer({
      projectRoot,
      databasePath,
      owner,
      requestedPort,
      tailscale: { origin, httpsPort: options.httpsPort },
      signal,
    });
    children.push(backend.process);
    signal.throwIfAborted();
    watchers.push(watchChild(backend.process, 'Factory Factory'));

    console.log(styleOut('cyan', `\nFactory Factory URL: ${origin}`));
    console.log('Access follows your tailnet access rules. Press Ctrl+C to stop.');
    console.log('If Tailscale prints a setup link, open it to enable HTTPS/Serve.\n');
    const serve = spawn(
      'tailscale',
      ['serve', `--https=${options.httpsPort}`, `http://127.0.0.1:${backend.port}`],
      {
        stdio: ['inherit', 'pipe', 'pipe'],
      }
    );
    children.push(serve);
    watchers.push(watchChild(serve, 'Tailscale Serve'));
    outputDisposers.push(
      forwardDiagnosticOutput(serve.stdout, process.stdout),
      forwardDiagnosticOutput(serve.stderr, process.stderr)
    );

    const aborted = new Promise<undefined>((resolve) => {
      onAbort = () => resolve(undefined);
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) {
        onAbort();
      }
    });
    // QR rendering is optional and synchronous; the printed URL remains if it fails.
    const qr = supportsTerminalQrRendering() ? tryRenderTerminalQrCode(origin) : null;
    if (qr) {
      console.log(qr);
    }
    const failure = await Promise.race([aborted, ...watchers.map((watcher) => watcher.exited)]);
    if (failure) {
      throw failure;
    }
  } catch (error) {
    if (!signal.aborted) {
      throw error;
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    await Promise.all(children.map(stopChild));
    await owner?.release();
    for (const dispose of outputDisposers) {
      dispose();
    }
    for (const watcher of watchers) {
      watcher.dispose();
    }
  }
}

export function registerTailscaleCommand(program: Command, projectRoot: string): void {
  program
    .command('tailscale')
    .description('Start Factory Factory with private HTTPS access through Tailscale')
    .option('--backend-port <port>', 'First local backend port to try', parsePort, 3001)
    .option('--https-port <port>', 'Tailscale HTTPS port (must be unused)', parsePort, 443)
    .option('-d, --database-path <path>', 'SQLite database file path (or set DATABASE_PATH env)')
    .action(async (options: TailscaleOptions) => {
      const controller = new AbortController();
      const onSignal = () => controller.abort();
      process.once('SIGINT', onSignal);
      process.once('SIGTERM', onSignal);
      try {
        await runTailscaleSession({ projectRoot, options, signal: controller.signal });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(styleErr('red', `Tailscale session failed: ${message}`));
        process.exitCode = 1;
      } finally {
        process.off('SIGINT', onSignal);
        process.off('SIGTERM', onSignal);
      }
    });
}
