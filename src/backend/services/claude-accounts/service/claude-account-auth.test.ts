import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SERVICE_TIMEOUT_MS } from '@/backend/services/constants';
import { readClaudeAuthStatus } from './claude-account-auth';

const mocks = vi.hoisted(() => ({
  command: vi.fn(),
  spawn: vi.fn(),
  terminate: vi.fn(async () => undefined),
}));
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }));
vi.mock('@/backend/lib/claude-cli-command', () => ({ getOwnedClaudeCommand: mocks.command }));
vi.mock('@/backend/lib/owned-process-cleanup', () => ({
  terminateDisposableProcessTree: mocks.terminate,
}));

const context = { accountId: null, configDir: '/profile', env: {} };
const unavailable = {
  code: 'PRECONDITION_FAILED',
  message: 'Could not verify the Claude Code profile.',
};

function childProcess() {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough() });
  mocks.spawn.mockReturnValue(child);
  return child;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.command.mockReturnValue({ command: 'claude', args: ['auth', 'status', '--json'] });
});

afterEach(() => {
  vi.useRealTimers();
});

it.each([
  [0, true, 'claude.ai'],
  [1, false, 'none'],
] as const)(
  'accepts a consistent auth status for exit %d and drains the process tree',
  async (code, loggedIn, authMethod) => {
    const child = childProcess();
    const reading = readClaudeAuthStatus(context);
    child.stdout.write(JSON.stringify({ loggedIn, authMethod }));
    child.emit('close', code);
    await expect(reading).resolves.toMatchObject({ loggedIn, authMethod });
    expect(mocks.terminate).toHaveBeenCalledExactlyOnceWith(child);
  }
);

it.each([2, null])(
  'rejects failed or signaled exit %s and drains the process tree',
  async (code) => {
    const child = childProcess();
    const reading = readClaudeAuthStatus(context);
    child.emit('close', code);
    await expect(reading).rejects.toMatchObject(unavailable);
    expect(mocks.terminate).toHaveBeenCalledExactlyOnceWith(child);
  }
);

it('bounds auth output in bytes and terminates a child exceeding the limit', async () => {
  const child = childProcess();
  const reading = readClaudeAuthStatus(context);
  child.stdout.write(
    JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', extra: 'é'.repeat(8193) })
  );
  child.emit('close', 0);
  await expect(reading).rejects.toMatchObject(unavailable);
  expect(mocks.terminate).toHaveBeenCalledExactlyOnceWith(child);
});

it('terminates auth probes that time out', async () => {
  vi.useFakeTimers();
  const child = childProcess();
  const result = expect(readClaudeAuthStatus(context)).rejects.toMatchObject(unavailable);
  await vi.advanceTimersByTimeAsync(SERVICE_TIMEOUT_MS.claudeCliAuthCheck);
  await result;
  expect(mocks.terminate).toHaveBeenCalledExactlyOnceWith(child);
});

it.each(['command', 'spawn'] as const)(
  'normalizes an error thrown by %s before a child exists',
  async (method) => {
    mocks[method].mockImplementation(() => {
      throw Error('private path');
    });
    await expect(readClaudeAuthStatus(context)).rejects.toMatchObject(unavailable);
    expect(mocks.terminate).not.toHaveBeenCalled();
  }
);
