import { describe, expect, it } from 'vitest';
import {
  canStopSession,
  getStatusBadgeVariant,
  highestSessionsPerWorkspace,
  holdsSessionSlot,
} from './processes-presentation';

describe('getStatusBadgeVariant', () => {
  it('maps statuses in any case to badge variants', () => {
    expect(getStatusBadgeVariant('running')).toBe('default');
    expect(getStatusBadgeVariant('IDLE')).toBe('secondary');
    expect(getStatusBadgeVariant('COMPLETED')).toBe('secondary');
    expect(getStatusBadgeVariant('FAILED')).toBe('destructive');
    expect(getStatusBadgeVariant('STARTING')).toBe('outline');
  });
});

describe('highestSessionsPerWorkspace', () => {
  const session = (workspaceId: string, status = 'RUNNING', workflow = 'default') => ({
    workspaceId,
    status,
    workflow,
  });

  it('counts the busiest workspace', () => {
    expect(
      highestSessionsPerWorkspace([session('a'), session('b'), session('a', 'IDLE'), session('a')])
    ).toBe(3);
  });

  it('counts only sessions that hold a workspace slot', () => {
    expect(
      highestSessionsPerWorkspace([
        session('a'),
        session('a', 'COMPLETED'),
        session('a', 'FAILED'),
        // A finished adversarial review keeps its transcript but frees its slot.
        session('a', 'IDLE', 'adversarial_review'),
        session('b', 'RUNNING', 'adversarial_review'),
      ])
    ).toBe(1);
  });

  it('is 0 with no sessions', () => {
    expect(highestSessionsPerWorkspace([])).toBe(0);
  });
});

describe('holdsSessionSlot', () => {
  it('matches the session limit: running or idle, except a finished review', () => {
    expect(holdsSessionSlot({ workspaceId: 'a', status: 'IDLE', workflow: 'default' })).toBe(true);
    expect(
      holdsSessionSlot({ workspaceId: 'a', status: 'RUNNING', workflow: 'adversarial_review' })
    ).toBe(true);
    expect(
      holdsSessionSlot({ workspaceId: 'a', status: 'IDLE', workflow: 'adversarial_review' })
    ).toBe(false);
    expect(holdsSessionSlot({ workspaceId: 'a', status: 'COMPLETED', workflow: 'default' })).toBe(
      false
    );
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
