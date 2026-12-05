import { describe, expect, it } from 'vitest';
import { canStopSession, getStatusBadgeVariant } from './processes-presentation';

describe('getStatusBadgeVariant', () => {
  it('maps statuses in any case to badge variants', () => {
    expect(getStatusBadgeVariant('running')).toBe('default');
    expect(getStatusBadgeVariant('IDLE')).toBe('secondary');
    expect(getStatusBadgeVariant('COMPLETED')).toBe('secondary');
    expect(getStatusBadgeVariant('FAILED')).toBe('destructive');
    expect(getStatusBadgeVariant('STARTING')).toBe('outline');
  });
});

describe('canStopSession', () => {
  it('allows stopping only a session that has not ended', () => {
    expect(canStopSession('RUNNING')).toBe(true);
    expect(canStopSession('IDLE')).toBe(true);
    expect(canStopSession('COMPLETED')).toBe(false);
    expect(canStopSession('FAILED')).toBe(false);
  });
});
