import { describe, expect, it } from 'vitest';
import { SessionStatus } from '@/shared/core';
import { buildChildReviewStatuses } from './child-review-status';

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);

function child(sessions: Array<Record<string, unknown>> = []) {
  return {
    id: 'c1',
    prs: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }, { id: 'p4' }],
    agentSessions: sessions as never,
  };
}

describe('buildChildReviewStatuses', () => {
  it('marks a PR running from a live review session, even outside the queue', () => {
    const statuses = buildChildReviewStatuses(
      child([
        { workflow: 'adversarial_review', status: SessionStatus.RUNNING, workspacePrId: 'p1' },
      ]),
      new Map(),
      () => null
    );
    expect(statuses).toEqual({ p1: { state: 'running' } });
  });

  it('ignores finished review sessions and other workflows', () => {
    const statuses = buildChildReviewStatuses(
      child([
        { workflow: 'adversarial_review', status: SessionStatus.IDLE, workspacePrId: 'p1' },
        { workflow: 'followup', status: SessionStatus.RUNNING, workspacePrId: 'p2' },
      ]),
      new Map(),
      () => null
    );
    expect(statuses).toEqual({});
  });

  it('reads running and queued positions from the queue by child and PR', () => {
    const statuses = buildChildReviewStatuses(
      child(),
      new Map([
        ['c1:p1', { state: 'running' as const }],
        ['c1:p2', { state: 'queued' as const, position: 3 }],
        ['other:p3', { state: 'queued' as const, position: 1 }],
      ]),
      () => null
    );
    expect(statuses).toEqual({
      p1: { state: 'running' },
      p2: { state: 'queued', position: 3 },
    });
  });

  it('reports recent outcomes, with failures explained', () => {
    const recent = {
      p1: {
        outcome: {
          kind: 'completed',
          posted: true,
          blocking: 1,
          suggestions: 2,
          nits: 3,
          summary: 's',
        },
        finishedAt: NOW,
      },
      p2: { outcome: { kind: 'no_output' }, finishedAt: NOW },
      p3: { outcome: { kind: 'unparseable', message: 'bad json' }, finishedAt: NOW },
      p4: {
        outcome: { kind: 'failed', message: 'gh down (part of the review may be on the PR)' },
        finishedAt: NOW,
      },
    } as const;
    const statuses = buildChildReviewStatuses(
      child(),
      new Map(),
      (_workspaceId, prId) => (recent as never)[prId] ?? null
    );
    expect(statuses.p1).toMatchObject({
      state: 'done',
      result: 'reviewed',
      blocking: 1,
      suggestions: 2,
      nits: 3,
      posted: true,
      finishedAt: new Date(NOW).toISOString(),
    });
    expect(statuses.p2).toMatchObject({
      result: 'failed',
      message: 'The reviewer produced no output',
    });
    expect(statuses.p4).toMatchObject({
      result: 'failed',
      message: 'gh down (part of the review may be on the PR)',
    });
    expect(statuses.p3).toMatchObject({
      result: 'failed',
      message: 'The findings could not be read: bad json',
    });
  });

  it('prefers a live review over an older recorded outcome', () => {
    const statuses = buildChildReviewStatuses(
      child(),
      new Map([['c1:p1', { state: 'running' as const }]]),
      () => ({ outcome: { kind: 'no_output' }, finishedAt: NOW }) as never
    );
    expect(statuses.p1).toEqual({ state: 'running' });
  });

  it('shows the outcome, not running, when a finished review session was never stopped', () => {
    const entry = { outcome: { kind: 'no_output' }, finishedAt: NOW } as never;
    const stale = {
      workflow: 'adversarial_review',
      status: SessionStatus.RUNNING,
      workspacePrId: 'p1',
      createdAt: new Date(NOW - 60_000),
    };
    expect(buildChildReviewStatuses(child([stale]), new Map(), () => entry).p1).toMatchObject({
      state: 'done',
    });
    // A review started after that outcome is live again.
    const fresh = { ...stale, createdAt: new Date(NOW + 1000) };
    expect(buildChildReviewStatuses(child([fresh]), new Map(), () => entry).p1).toEqual({
      state: 'running',
    });
  });
});
