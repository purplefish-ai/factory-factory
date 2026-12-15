import { describe, expect, it } from 'vitest';
import { normalizeGitHubIssue } from '@/client/lib/issue-normalization';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import {
  filterBoardIssues,
  filterBoardWorkspaces,
  groupBoardWorkspaces,
  sortBoardWorkspaces,
} from './board-view';

const workspace = (id: string, waitingSince: string | null, createdAt: string) => ({
  ...createOptimisticWorkspaceSummary({ id, name: id, projectId: 'p', ratchetEnabled: false }),
  kanbanColumn: 'WAITING' as const,
  waitingSince,
  createdAt: new Date(createdAt),
});
describe('board view', () => {
  it('preserves issue identity and matches titles and display IDs', () => {
    const issues = [
      normalizeGitHubIssue({
        number: 42,
        title: 'Repair Login',
        url: 'https://github.com/acme/repo/issues/42',
        createdAt: '2026-03-14T12:00:00.000Z',
        author: { login: 'octocat' },
      }),
    ];
    expect(filterBoardIssues(issues, '  ')).toBe(issues);
    expect(filterBoardIssues(issues, ' LOGIN ')[0]).toBe(issues[0]);
    expect(filterBoardIssues(issues, '#42')).toEqual(issues);
    expect(filterBoardIssues(issues, 'missing')).toEqual([]);
  });

  it('groups only visible, assigned workspaces without changing the snapshot', () => {
    const first = workspace('task 1', null, '2026-11-01');
    const second = workspace('task 2', null, '2026-11-02');
    const rows = [
      first,
      second,
      { ...first, kanbanColumn: null },
      workspace('other', null, '2026-11-03'),
    ];
    expect(groupBoardWorkspaces(rows, 'task', 'created')).toEqual({
      WORKING: [],
      WAITING: [second, first],
      DONE: [],
    });
    expect(rows[0]).toBe(first);
  });

  it('orders by waitingSince by default when there is no explicit request', () => {
    const recent = workspace('recent', '2026-11-04T12:00:00Z', '2026-11-03');
    const first = workspace('first', '2026-11-03T12:00:00Z', '2026-11-02');
    expect(sortBoardWorkspaces([recent, first])).toEqual([first, recent]);
  });

  it('respects the explicit latest activity order, falling back to creation', () => {
    const rows = [
      { ...workspace('newest-created', null, '2026-11-03'), lastActivityAt: null },
      {
        ...workspace('latest-message', null, '2026-11-01'),
        lastActivityAt: '2026-11-04T00:00:00Z',
      },
      { ...workspace('older-message', null, '2026-11-02'), lastActivityAt: '2026-11-02T12:00:00Z' },
    ];
    expect(sortBoardWorkspaces(rows, 'latest-message').map((row) => row.id)).toEqual([
      'latest-message',
      'newest-created',
      'older-message',
    ]);
    expect(rows[0]?.id).toBe('newest-created');
    expect(sortBoardWorkspaces(rows, 'created').map((row) => row.id)).toEqual([
      'newest-created',
      'older-message',
      'latest-message',
    ]);
  });

  it.each(['latest-message', 'created'] as const)(
    'sorts Done by when workspaces moved into it, newest first (%s)',
    (waitingSortOrder) => {
      const rows = [
        {
          ...workspace('latest-message', null, '2026-11-03'),
          lastActivityAt: '2026-11-05T00:00:00Z',
          doneSince: '2026-11-05T00:01:00Z',
        },
        {
          ...workspace('merged-last', null, '2026-11-01'),
          lastActivityAt: '2026-11-02T00:00:00Z',
          doneSince: '2026-11-06T00:00:00Z',
        },
        {
          // Unknown entry after a restart: its latest message stands in.
          ...workspace('unknown-entry', null, '2026-11-02'),
          lastActivityAt: '2026-11-04T00:00:00Z',
          doneSince: null,
        },
      ].map((row) => ({ ...row, kanbanColumn: 'DONE' as const }));

      expect(sortBoardWorkspaces(rows, waitingSortOrder).map((row) => row.id)).toEqual([
        'merged-last',
        'latest-message',
        'unknown-entry',
      ]);
    }
  );

  it.each(['latest-message', 'created'] as const)(
    'sorts Done with unknown entries by latest message regardless of Waiting sort order (%s)',
    (waitingSortOrder) => {
      const rows = [
        { ...workspace('newest-created', null, '2026-11-03'), lastActivityAt: null },
        {
          ...workspace('latest-message', null, '2026-11-01'),
          lastActivityAt: '2026-11-05T00:00:00Z',
        },
        {
          ...workspace('older-message', null, '2026-11-02'),
          lastActivityAt: '2026-11-04T00:00:00Z',
        },
      ].map((row) => ({ ...row, kanbanColumn: 'DONE' as const }));

      expect(sortBoardWorkspaces(rows, waitingSortOrder).map((row) => row.id)).toEqual([
        'latest-message',
        'older-message',
        'newest-created',
      ]);
      expect(rows.map((row) => row.id)).toEqual([
        'newest-created',
        'latest-message',
        'older-message',
      ]);
    }
  );

  it.each([null, 'invalid', '2026-11-04T00:00:00Z'])(
    'sorts Done by creation for missing/invalid activity or activity ties (%s)',
    (lastActivityAt) => {
      const rows = ['2026-11-01', '2026-11-02'].map((createdAt, index) => ({
        ...workspace(String(index), null, createdAt),
        kanbanColumn: 'DONE' as const,
        lastActivityAt,
      }));
      expect(sortBoardWorkspaces(rows).map((row) => row.id)).toEqual(['1', '0']);
    }
  );

  it('keeps Working newest-created and uses oldest creation for unknown attention times', () => {
    const rows = [
      { ...workspace('old', null, '2026-11-01'), lastActivityAt: '2026-11-04T00:00:00Z' },
      { ...workspace('new', null, '2026-11-02'), lastActivityAt: '2026-11-04T00:00:00Z' },
    ];
    expect(sortBoardWorkspaces(rows).map((row) => row.id)).toEqual(['old', 'new']);
    expect(
      sortBoardWorkspaces(
        rows.map((row, index) => ({
          ...row,
          kanbanColumn: 'WORKING',
          lastActivityAt: index === 0 ? '2026-11-05T00:00:00Z' : row.lastActivityAt,
        }))
      ).map((row) => row.id)
    ).toEqual(['new', 'old']);
    expect(
      sortBoardWorkspaces(rows.map((row) => ({ ...row, lastActivityAt: 'invalid' }))).map(
        (row) => row.id
      )
    ).toEqual(['old', 'new']);
  });
  it('filters names, branches and summary text case insensitively', () => {
    const row = {
      ...workspace('Login', null, '2020-01-01'),
      branchName: 'fix/auth',
      conversationSummary: {
        title: 'Login',
        branch: 'fix-auth',
        summary: 'Rotate credentials',
        sidebarSummary: 'Rotate credentials',
        generatedAt: '2026-11-04T12:00:00Z',
        sourceSessionId: 's',
        sourceMessageId: 'm',
      },
    };
    expect(filterBoardWorkspaces([row], 'LOGIN')).toEqual([row]);
    expect(filterBoardWorkspaces([row], 'CREDENTIALS')).toEqual([row]);
    expect(filterBoardWorkspaces([row], 'AUTH')).toEqual([row]);
    expect(filterBoardWorkspaces([row], 'missing')).toEqual([]);
  });
});
