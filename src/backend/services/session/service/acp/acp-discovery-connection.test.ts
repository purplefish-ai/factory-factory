import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { deferred } from '@/test-utils/deferred';
import { withAcpDiscoveryConnection } from './acp-discovery-connection';

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  connection: vi.fn(),
  stop: vi.fn(),
}));

vi.mock('node:child_process', () => ({ spawn: mocks.spawn }));
vi.mock('./acp-connection', () => ({ createAcpConnection: mocks.connection }));
vi.mock('./acp-runtime-spawn', () => ({
  validateAcpWorkingDir: vi.fn(),
  resolveProviderAcpSpawnCommand: () => ({
    command: 'provider',
    args: [],
    commandLabel: 'provider',
  }),
  terminateCatalogProcess: mocks.stop,
  withTimeout: ({ promise }: { promise: Promise<unknown> }) => promise,
}));

it.each(['child', 'connection'] as const)(
  'keeps discovery live until the %s and its counterpart are both closed',
  async (first) => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    const sdkClosed = deferred<void>();
    const close = vi.fn();
    mocks.spawn.mockReturnValueOnce(child);
    mocks.stop.mockImplementationOnce(() => {
      child.emit('exit');
      return Promise.resolve();
    });
    mocks.connection.mockReturnValueOnce({
      initialize: () => Promise.resolve({ agentCapabilities: {} }),
      close,
      closed: sdkClosed.promise,
    });
    const settled = vi.fn();
    const discovery = withAcpDiscoveryConnection({ provider: 'CLAUDE', cwd: tmpdir() }, () =>
      Promise.resolve('result')
    ).then(settled);
    try {
      await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
      if (first === 'child') {
        child.emit('close');
      } else {
        sdkClosed.resolve();
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(settled).not.toHaveBeenCalled();
    } finally {
      child.emit('close');
      sdkClosed.resolve();
    }
    await discovery;
    expect(settled).toHaveBeenCalledExactlyOnceWith('result');
  }
);
