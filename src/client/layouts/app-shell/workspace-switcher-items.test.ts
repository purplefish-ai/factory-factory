import { describe, expect, it } from 'vitest';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import type { ServerWorkspace } from './sidebar-workspace';
import {
  getWorkspaceSwitcherSections,
  recordRecentWorkspace,
  scoreWorkspace,
} from './workspace-switcher-items';

function workspace(
  id: string,
  name: string,
  extra: Partial<ServerWorkspace> = {},
  createdAt = new Date('2026-01-01T00:00:00Z')
): ServerWorkspace {
  return {
    ...createOptimisticWorkspaceSummary({
      id,
      projectId: 'p',
      name,
      ratchetEnabled: false,
      createdAt,
    }),
    kanbanColumn: 'WORKING',
    ...extra,
  };
}

const labels = (sections: ReturnType<typeof getWorkspaceSwitcherSections>) =>
  sections.map((section) => [section.label, section.workspaces.map(({ id }) => id)]);

describe('recordRecentWorkspace', () => {
  it('moves a visit to the front, dropping duplicates and the oldest past the limit', () => {
    expect(recordRecentWorkspace(['a', 'b', 'c'], 'c')).toEqual(['c', 'a', 'b']);
    expect(recordRecentWorkspace(['a', 'b'], 'z', 2)).toEqual(['z', 'a']);
  });

  it('keeps the same list when the visit is already first, so nothing is rewritten', () => {
    const recent = ['a', 'b'];
    expect(recordRecentWorkspace(recent, 'a')).toBe(recent);
  });
});

describe('scoreWorkspace', () => {
  const login = workspace('1', 'Fix login redirect', {
    branchName: 'martin/oauth-cleanup',
    prNumber: 3412,
    linearIssueIdentifier: 'ENG-88',
  });

  it('matches names, branches, issue identifiers and PR numbers', () => {
    for (const query of ['fix', 'redirect', 'oauth', 'eng-88', '#3412', '3412', 'fxlg']) {
      expect(scoreWorkspace(login, query), query).not.toBeNull();
    }
    expect(scoreWorkspace(login, 'billing')).toBeNull();
    expect(scoreWorkspace(login, '341')).toBeNull();
  });

  it('requires every word to match somewhere', () => {
    expect(scoreWorkspace(login, 'login oauth')).not.toBeNull();
    expect(scoreWorkspace(login, 'login billing')).toBeNull();
  });

  it('ranks prefixes over word starts over mid-word, branch and fuzzy matches', () => {
    const score = (name: string, query: string, branchName: string | null = null) =>
      scoreWorkspace(workspace('x', name, { branchName }), query) ?? Number.POSITIVE_INFINITY;
    const prefix = score('login page', 'log');
    const wordStart = score('fix login', 'log');
    const midWord = score('catalog', 'log');
    const branch = score('other', 'log', 'login-branch');
    const fuzzy = score('large ongoing', 'log');
    expect(prefix).toBeLessThan(wordStart);
    expect(wordStart).toBeLessThan(midWord);
    expect(midWord).toBeLessThan(branch);
    expect(branch).toBeLessThan(fuzzy);
  });
});

describe('getWorkspaceSwitcherSections', () => {
  const waiting = workspace('waiting', 'Answer question', { kanbanColumn: 'WAITING' });
  const older = workspace('older', 'Older work', {}, new Date('2026-01-01T00:00:00Z'));
  const newer = workspace('newer', 'Newer work', {}, new Date('2026-02-01T00:00:00Z'));
  const done = workspace('done', 'Shipped login', { kanbanColumn: 'DONE' });
  const all = [older, done, newer, waiting];

  it('lists recent workspaces first, then the rest in sidebar order, without the current one', () => {
    const sections = getWorkspaceSwitcherSections(all, {
      query: '',
      recentIds: ['current', 'done', 'gone', 'older'],
      currentWorkspaceId: 'current',
    });
    expect(labels(sections)).toEqual([
      ['Recent', ['done', 'older']],
      ['Needs attention', ['waiting']],
      ['Working', ['newer']],
    ]);
    expect(
      labels(
        getWorkspaceSwitcherSections(all, { query: '', recentIds: [], currentWorkspaceId: 'older' })
      )
    ).toEqual([
      ['Needs attention', ['waiting']],
      ['Working', ['newer']],
      ['Done', ['done']],
    ]);
  });

  it('ranks matches by quality and keeps the browsing order for ties', () => {
    const sections = getWorkspaceSwitcherSections(all, {
      query: 'work',
      recentIds: ['older'],
      currentWorkspaceId: undefined,
    });
    expect(labels(sections)).toEqual([['Workspaces', ['older', 'newer']]]);
    expect(
      labels(
        getWorkspaceSwitcherSections(all, {
          query: 'login',
          recentIds: [],
          currentWorkspaceId: 'done',
        })
      )
    ).toEqual([]);
  });
});
