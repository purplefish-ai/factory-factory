import { join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { getBundledClaudeCommand, getOwnedClaudeCommand } from './claude-cli-command';

const resolve = vi.hoisted(() => vi.fn());
const readFileSync = vi.hoisted(() => vi.fn());
vi.mock('node:module', () => ({ createRequire: () => ({ resolve }) }));
vi.mock('node:fs', () => ({ readFileSync }));

const adapterManifest = JSON.stringify({ bin: { 'claude-agent-acp': 'dist/index.js' } });

beforeEach(() => {
  resolve.mockReset();
  readFileSync.mockReset();
});

it('runs the adapter bin outside ASAR', () => {
  const manifest = join('/app/app.asar/node_modules/claude', 'package.json');
  resolve.mockReturnValue(manifest);
  readFileSync.mockReturnValue(adapterManifest);
  const args = ['auth', 'login', '--console'];
  expect(getBundledClaudeCommand(args)).toEqual({
    command: process.execPath,
    args: [join('/app/app.asar.unpacked/node_modules/claude', 'dist/index.js'), '--cli', ...args],
  });
  // The adapter's exports publish only its root and package.json, not its dist/ files.
  expect(resolve).toHaveBeenCalledWith('@agentclientprotocol/claude-agent-acp/package.json');
  expect(readFileSync).toHaveBeenCalledWith(manifest, 'utf8');
  expect(args).toEqual(['auth', 'login', '--console']);
});

it('reports a missing managed runtime instead of falling back to a global Claude', () => {
  resolve.mockImplementation(() => {
    throw new Error('package missing');
  });
  expect(() => getBundledClaudeCommand(['--version'])).toThrow('package missing');
});

it('reports an adapter that no longer names its bin instead of guessing a path', () => {
  resolve.mockReturnValue('/app/node_modules/claude/package.json');
  readFileSync.mockReturnValue(JSON.stringify({ bin: { other: 'dist/other.js' } }));
  expect(() => getBundledClaudeCommand(['--version'])).toThrow(/claude-agent-acp/);
});

it('owns the matched native Claude executable on Windows', () => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try {
    resolve
      .mockReturnValueOnce('/adapter/package.json')
      .mockReturnValueOnce('/sdk/sdk.mjs')
      .mockReturnValueOnce('C:/app/app.asar/node_modules/claude/claude.exe');
    expect(getOwnedClaudeCommand(['auth', 'login'], {})).toEqual({
      command: 'C:/app/app.asar.unpacked/node_modules/claude/claude.exe',
      args: ['auth', 'login'],
    });
    expect(resolve.mock.calls.map(([name]) => name)).toEqual([
      '@agentclientprotocol/claude-agent-acp/package.json',
      '@anthropic-ai/claude-agent-sdk',
      `@anthropic-ai/claude-agent-sdk-win32-${process.arch}/claude.exe`,
    ]);
  } finally {
    Object.defineProperty(process, 'platform', descriptor);
  }
});

it('preserves an explicit Windows Claude executable override', () => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try {
    expect(
      getOwnedClaudeCommand(['auth', 'login'], { CLAUDE_CODE_EXECUTABLE: 'C:/custom/claude.exe' })
    ).toEqual({ command: 'C:/custom/claude.exe', args: ['auth', 'login'] });
    expect(resolve).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(process, 'platform', descriptor);
  }
});
