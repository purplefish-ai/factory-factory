import { afterEach, expect, it, vi } from 'vitest';
import {
  laterWindowsTime,
  windowsBootIdentity,
  windowsProcessIdentity,
} from './windows-process-identity';

const query = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ execFileSync: query }));

afterEach(() => {
  vi.unstubAllEnvs();
  query.mockReset();
});

it('reads UTC creation and boot ticks from the system PowerShell without forwarding credentials', () => {
  vi.stubEnv('SystemRoot', 'C:\\Windows');
  vi.stubEnv('FF_DATA_OWNER', 'test-only');
  const host = '12345678-1234-1234-1234-123456789012';
  query.mockReturnValueOnce(`${host}:637123456789000000\r\n`);
  query.mockReturnValueOnce(`${host}:637123456789000001\r\n`);
  const start = windowsProcessIdentity(123);
  expect(start).toMatch(/^win32:[a-f0-9]{64}:637123456789000000$/);
  expect(laterWindowsTime(start!, windowsBootIdentity())).toBe(true);
  expect(query.mock.calls[0]?.[0]).toBe(
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
  );
  expect(query.mock.calls[0]?.[1].at(-1)).toContain('(Get-Process -Id 123).StartTime');
  expect(query.mock.calls[1]?.[1].at(-1)).toContain('LastBootUpTime');
  expect(query.mock.calls[0]?.[2].env).not.toHaveProperty('FF_DATA_OWNER');
});

it('never infers exit from unavailable, malformed or legacy Windows evidence', () => {
  vi.stubEnv('SystemRoot', 'C:\\Windows');
  expect(windowsProcessIdentity(-1)).toBeUndefined();
  expect(query).not.toHaveBeenCalled();
  query.mockImplementationOnce(() => {
    throw new Error('access denied');
  });
  query.mockReturnValueOnce('missing-machine:637123456789000000');
  expect(windowsProcessIdentity(1)).toBeUndefined();
  expect(windowsBootIdentity()).toBeUndefined();
  expect(laterWindowsTime('win32-live', `win32:${'a'.repeat(64)}:637123456789000000`)).toBe(false);
});
