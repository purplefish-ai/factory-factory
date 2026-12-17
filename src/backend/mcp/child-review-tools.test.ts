import { describe, expect, it } from 'vitest';
import { formatChildList, formatReviewBatch } from './child-review-tools';

describe('formatChildList', () => {
  it('lists children with PR ids the agent can target', () => {
    const text = formatChildList([
      {
        id: 'c1',
        name: 'api',
        projectName: 'proj',
        kanbanColumn: 'WORKING',
        prs: [{ id: 'pr1', url: 'https://github.com/o/r/pull/4', number: 4, state: 'OPEN' }],
      },
      { id: 'c2', name: 'docs', projectName: 'proj', kanbanColumn: null, prs: [] },
      {
        id: 'c3',
        name: 'x',
        projectName: 'proj',
        prs: [{ id: 'pr9', url: 'https://example.com/pr', number: null, state: 'OPEN' }],
      },
    ]);
    expect(text).toContain('api (id: c1, project: proj, board: WORKING)');
    expect(text).toContain('#4 open (prId: pr1)');
    expect(text).toContain('docs (id: c2');
    expect(text).toContain('no pull requests');
    expect(text).toContain('  - open (prId: pr9) https://example.com/pr');
  });

  it('reports an unexpected response instead of throwing', () => {
    expect(formatChildList({ nope: true })).toMatch(/^Error/);
    expect(formatChildList([])).toBe('No child workspaces.');
  });
});

describe('formatReviewBatch', () => {
  it('summarises queued, already active and skipped rows by child', () => {
    const text = formatReviewBatch({
      rows: [
        row('c1', 'api', 'p1', 4, 'queued', { queuePosition: 0 }),
        row('c1', 'api', 'p2', 5, 'queued', { queuePosition: 2 }),
        row('c1', 'api', 'p3', 6, 'already_active'),
        row('c2', 'docs', null, null, 'skipped', { reason: 'no pull requests' }),
      ],
    });
    expect(text).toContain(
      'Queued 2 PR reviews (1 starting now), 1 already queued or running, 1 skipped.'
    );
    expect(text).toContain('#5 queued (position 2)');
    expect(text).toContain('#4 starting now');
    expect(text).toContain('skipped: no pull requests');
    expect(text).toContain('do not poll');
  });
});

function row(
  childWorkspaceId: string,
  childName: string,
  prId: string | null,
  prNumber: number | null,
  status: 'queued' | 'already_active' | 'skipped',
  extra: Record<string, unknown> = {}
) {
  return {
    childWorkspaceId,
    childName,
    prId,
    prNumber,
    prUrl: prNumber ? `https://github.com/o/r/pull/${prNumber}` : null,
    status,
    ...extra,
  };
}
