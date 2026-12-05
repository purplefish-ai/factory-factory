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
// provider CLI stand-in. The adapter dies on SIGTERM; the CLI does not get that signal.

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
      `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(cliScript)}],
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

async function stopThroughSupervisor(handle: AcpProcessHandle) {
  const supervisor = new AcpRuntimeSupervisor({
    clientFactory: { createClient: vi.fn(() => Promise.resolve(handle)) },
    cancelPrompt: vi.fn(() => Promise.resolve(false)),
  });
  await supervisor.getOrCreateClient(
    'session-1',
    defaultOptions(),
    defaultHandlers(),
    defaultContext()
  );
  await supervisor.stopClient('session-1');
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

  it('waits for the group when cleaning up a failed creation', async () => {
    const { adapter, group, cliPid } = await startAdapter({ ignoresSigterm: false });

    await cleanupFailedAcpClientCreation(adapter, 'session-1', group);

    expect(isAlive(cliPid)).toBe(false);
  }, 15_000);
});
