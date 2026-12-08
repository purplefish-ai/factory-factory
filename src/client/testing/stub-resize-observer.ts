import { vi } from 'vitest';

/** A `ResizeObserver` for jsdom, which does no layout. */
export class StubResizeObserver implements ResizeObserver {
  observe: ResizeObserver['observe'] = vi.fn();
  unobserve: ResizeObserver['unobserve'] = vi.fn();
  disconnect: ResizeObserver['disconnect'] = vi.fn();
}
