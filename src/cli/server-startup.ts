import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { DataOwner } from '@/backend/lib/data-directory-lock';
import { buildFactoryRuntimeEnv, type FactoryRuntimeEnv } from '@/backend/lib/user-process-env';
import { getBuildRecoveryGuidance } from './build-command';
import { stopChild } from './child-lifecycle';
import { waitForPort } from './runtime-utils';
import { styleErr } from './terminal-style';

const LOCAL_HOST = '127.0.0.1';

interface ServerStartupEnvParams {
  databasePath: string;
  requestedPort: number;
  tailscale?: { origin: string; httpsPort: number };
  frontendDist: string;
}

/** The backend's environment for `ff proxy` and `ff tailscale`. */
export function buildServerStartupEnv(
  params: ServerStartupEnvParams,
  baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const { tailscale } = params;
  // Present but empty without Tailscale, so neither the parent environment nor
  // a `.env` file can turn on port sharing for a non-Tailscale launch.
  const tailscaleEnv: FactoryRuntimeEnv = tailscale
    ? {
        CORS_ALLOWED_ORIGINS: tailscale.origin,
        FF_TAILSCALE_ORIGIN: tailscale.origin,
        FF_TAILSCALE_HTTPS_PORT: tailscale.httpsPort.toString(),
      }
    : { FF_TAILSCALE_ORIGIN: '', FF_TAILSCALE_HTTPS_PORT: '' };
  return buildFactoryRuntimeEnv(baseEnv, {
    NODE_ENV: 'production',
    DATABASE_PATH: params.databasePath,
    BACKEND_PORT: params.requestedPort.toString(),
    BACKEND_HOST: LOCAL_HOST,
    // Public tunnel traffic must never inherit a trusted reverse-proxy opt-in.
    TRUST_PROXY_HEADERS: tailscale ? 'true' : 'false',
    // Keep browser trust checks enabled for every remote-access launch.
    DISABLE_CORS_CHECKS: 'false',
    ...tailscaleEnv,
    FF_EMIT_BACKEND_PORT: '1',
    // Private Tailscale sessions share run-script ports through Serve, never a
    // public cloudflared tunnel.
    FF_RUN_SCRIPT_PROXY_ENABLED: tailscale ? '0' : '1',
    FRONTEND_STATIC_PATH: params.frontendDist,
  });
}

export async function startFactoryFactoryServer(params: {
  projectRoot: string;
  owner?: DataOwner;
  databasePath: string;
  requestedPort: number;
  /** `ff tailscale` access; trusts its reverse proxy and enables port sharing. */
  tailscale?: { origin: string; httpsPort: number };
  signal?: AbortSignal;
}): Promise<{ process: ChildProcess; port: number }> {
  const frontendDist = join(params.projectRoot, 'dist', 'client');
  const backendDist = join(params.projectRoot, 'dist', 'src', 'backend', 'index.js');

  if (!(existsSync(frontendDist) && existsSync(backendDist))) {
    throw new Error(
      `Frontend or backend not built. ${getBuildRecoveryGuidance(params.projectRoot)}`
    );
  }

  const env = buildServerStartupEnv({ ...params, frontendDist });
  if (params.owner) {
    env.WORKTREE_BASE_DIR = params.owner.worktreeRoot;
    env.FF_DATA_OWNER = params.owner.handoff();
  }
  const backend = spawn('node', [backendDist], {
    cwd: params.projectRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    signal: params.signal,
  });

  backend.stderr?.on('data', (chunk: Buffer) => {
    const message = chunk.toString().trim();
    if (!message) {
      return;
    }
    process.stderr.write(styleErr('red', `  [server] ${message}\n`));
  });

  let startupBuffer = '';
  let actualPort: number;
  let cleanupStartup: (() => void) | undefined;
  try {
    actualPort = await new Promise<number>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('Timed out waiting for server startup signal'));
      }, 30_000);
      timeout.unref?.();

      const cleanup = () => {
        clearTimeout(timeout);
        backend.stdout?.off('data', onStdoutData);
        backend.off('exit', onExit);
        backend.off('error', onError);
      };

      cleanupStartup = cleanup;

      const onStdoutData = (chunk: Buffer) => {
        startupBuffer += chunk.toString();
        const match = startupBuffer.match(/BACKEND_PORT:(\d+)\r?\n/);
        if (match?.[1]) {
          const parsed = Number.parseInt(match[1], 10);
          if (Number.isNaN(parsed)) {
            cleanup();
            reject(new Error('Received invalid backend port from server startup'));
            return;
          }
          clearTimeout(timeout);
          backend.stdout?.off('data', onStdoutData);
          resolve(parsed);
          return;
        }

        if (startupBuffer.length > 4096) {
          startupBuffer = startupBuffer.slice(-2048);
        }
      };

      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        cleanup();
        reject(
          new Error(
            `Server exited before startup completed (code: ${code ?? 'null'}, signal: ${signal ?? 'null'})`
          )
        );
      };

      const onError = (error: Error) => {
        cleanup();
        reject(new Error(`Failed to start backend server: ${error.message}`));
      };

      backend.stdout?.on('data', onStdoutData);
      backend.once('exit', onExit);
      backend.once('error', onError);
    });

    await waitForPort(actualPort, LOCAL_HOST, 30_000, 500, params.signal);
  } catch (error) {
    await stopChild(backend);
    throw error;
  } finally {
    cleanupStartup?.();
  }

  return { process: backend, port: actualPort };
}
