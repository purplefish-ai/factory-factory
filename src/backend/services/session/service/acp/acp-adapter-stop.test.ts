import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanupFailedAcpClientCreation } from './acp-client-factory';
import type { AcpConnection } from './acp-connection';
import { AcpProcessHandle } from './acp-process-handle';
import {
  defaultContext,
  defaultHandlers,
  defaultOptions,
} from './acp-runtime-manager.test-helpers';
import { AcpRuntimeSupervisor } from './acp-runtime-supervisor';

// A real adapter stand-in that leads its own group, as the factory spawns it, and starts a
// provider CLI stand-in. The adapter dies on SIGTERM, and exits by itself on SIGUSR2; the CLI
// gets neither signal.

const groups: number[] = [];
afterEach(() => {
  for (const group of groups.splice(0)) {
    try {
      process.kill(-group, 'SIGKILL');
    } catch {
      /* Already gone. */
    }
  }
});

async function startAdapter(cli: { ignoresSigterm: boolean }) {
  const cliScript = `${cli.ignoresSigterm ? "process.on('SIGTERM', () => {});" : ''}
    process.stdout.write(String(process.pid)); setInterval(() => {}, 60000);`;
  const adapter = spawn(
    process.execPath,
    [
      '-e',
      `process.on('SIGUSR2', () => process.exit(0));
        require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(cliScript)}],
        { stdio: ['ignore', 'inherit', 'ignore'] }); setInterval(() => {}, 60000);`,
    ],
    { detached: true, stdio: ['ignore', 'pipe', 'ignore'] }
  );
  const group = adapter.pid;
  if (group === undefined) {
    throw new Error('adapter did not start');
  }
  groups.push(group);
  const [output] = await once(adapter.stdout, 'data');
  const cliPid = Number(String(output));
  expect(isAlive(cliPid)).toBe(true);
  return { adapter, group, cliPid };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function handleFor(adapter: ChildProcess, group: number): AcpProcessHandle {
  const handle = new AcpProcessHandle({
    connection: {} as AcpConnection,
    child: adapter,
    provider: 'CLAUDE',
    providerSessionId: 'provider-session-1',
    agentCapabilities: {},
  });
  handle.processGroup = group;
  return handle;
}

/** Makes the adapter exit by itself and waits for its exit. */
async function exitAdapter(adapter: ChildProcess) {
  const exited = once(adapter, 'exit');
  adapter.kill('SIGUSR2');
  await exited;
}

async function install(
  handle: AcpProcessHandle,
  options: { cancelPrompt?: () => Promise<boolean>; onRuntimeExit?: () => Promise<void> } = {}
) {
  const supervisor = new AcpRuntimeSupervisor({
    clientFactory: { createClient: vi.fn(() => Promise.resolve(handle)) },
    cancelPrompt: vi.fn(options.cancelPrompt ?? (() => Promise.resolve(false))),
  });
  const handlers = defaultHandlers();
  if (options.onRuntimeExit) {
    handlers.onRuntimeExit = options.onRuntimeExit;
  }
  await supervisor.getOrCreateClient('session-1', defaultOptions(), handlers, defaultContext());
  return supervisor;
}

async function stopThroughSupervisor(handle: AcpProcessHandle) {
  await (await install(handle)).stopClient('session-1');
}

describe.skipIf(process.platform === 'win32')('stopping an adapter waits for its group', () => {
  it('resolves a session stop only after the CLI the adapter started has exited', async () => {
    const { adapter, group, cliPid } = await startAdapter({ ignoresSigterm: false });

    await stopThroughSupervisor(handleFor(adapter, group));

    expect(adapter.exitCode !== null || adapter.signalCode !== null).toBe(true);
    expect(isAlive(cliPid)).toBe(false);
  }, 15_000);

  it('escalates to SIGKILL for a CLI that ignores SIGTERM, within the bound', async () => {
    const { adapter, group, cliPid } = await startAdapter({ ignoresSigterm: true });
    const startedAt = Date.now();

    await stopThroughSupervisor(handleFor(adapter, group));

    expect(isAlive(cliPid)).toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(6000);
  }, 15_000);

  it('stops the group when the adapter exits by itself while the stop cancels a prompt', async () => {
    const { adapter, group, cliPid } = await startAdapter({ ignoresSigterm: false });
    const handle = handleFor(adapter, group);
    const supervisor = await install(handle, {
      cancelPrompt: async () => {
        await exitAdapter(adapter);
        return true;
      },
    });
    handle.isPromptInFlight = true;

    await supervisor.stopClient('session-1');

    expect(isAlive(cliPid)).toBe(false);
  }, 15_000);

  it('stops the group of an adapter that exited unexpectedly before reporting the exit', async () => {
    const { adapter, group, cliPid } = await startAdapter({ ignoresSigterm: false });
    const cliAliveAtExitReport = Promise.withResolvers<boolean>();
    await install(handleFor(adapter, group), {
      onRuntimeExit: async () => cliAliveAtExitReport.resolve(isAlive(cliPid)),
    });

    adapter.kill('SIGUSR2');

    expect(await cliAliveAtExitReport.promise).toBe(false);
  }, 15_000);

  it('stops the group of an adapter that had already exited when a failed creation is cleaned up', async () => {
    const { adapter, group, cliPid } = await startAdapter({ ignoresSigterm: false });
    await exitAdapter(adapter);
    expect(isAlive(cliPid)).toBe(true);

    await cleanupFailedAcpClientCreation(adapter, 'session-1', group);

    expect(isAlive(cliPid)).toBe(false);
  }, 15_000);

  it('waits for the group when cleaning up a failed creation', async () => {
    const { adapter, group, cliPid } = await startAdapter({ ignoresSigterm: false });

    await cleanupFailedAcpClientCreation(adapter, 'session-1', group);

    expect(isAlive(cliPid)).toBe(false);
  }, 15_000);
});
