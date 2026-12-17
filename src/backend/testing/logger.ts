import { type Mock, vi } from 'vitest';

export function createLogger(): Record<'debug' | 'info' | 'warn' | 'error', Mock> {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}
