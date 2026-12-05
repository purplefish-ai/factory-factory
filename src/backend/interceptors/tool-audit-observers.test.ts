import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ToolAuditEvent,
  type ToolAuditObserver,
  toolAuditObservers,
} from './tool-audit-observers';

vi.mock('@/backend/services/logger.service', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

const event: ToolAuditEvent = {
  phase: 'intent',
  toolUseId: 'tool-1',
  toolName: 'Bash',
  input: { command: 'aws s3 ls' },
  context: { sessionId: 'session-1', timestamp: new Date('2026-12-04T00:00:00.000Z') },
};

describe('toolAuditObservers', () => {
  afterEach(() => {
    toolAuditObservers.unregister('a');
    toolAuditObservers.unregister('b');
  });

  it('reports no observers until one registers, and again after it is removed', () => {
    expect(toolAuditObservers.has()).toBe(false);
    toolAuditObservers.register({ name: 'a', observe: vi.fn() });
    expect(toolAuditObservers.has()).toBe(true);
    toolAuditObservers.unregister('a');
    expect(toolAuditObservers.has()).toBe(false);
  });

  it('ignores a second observer with the same name', () => {
    const first = vi.fn();
    const second = vi.fn();
    toolAuditObservers.register({ name: 'a', observe: first });
    toolAuditObservers.register({ name: 'a', observe: second });

    toolAuditObservers.emit(event);

    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();
  });

  it('keeps delivering to later observers when one throws', () => {
    const throwing: ToolAuditObserver = {
      name: 'a',
      observe: () => {
        throw new Error('boom');
      },
    };
    const later = vi.fn();
    toolAuditObservers.register(throwing);
    toolAuditObservers.register({ name: 'b', observe: later });

    expect(() => toolAuditObservers.emit(event)).not.toThrow();
    expect(later).toHaveBeenCalledWith(event);
  });

  it('does nothing when emitting with no observers', () => {
    expect(() => toolAuditObservers.emit(event)).not.toThrow();
  });
});
