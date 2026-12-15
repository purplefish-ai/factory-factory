import { describe, expect, it } from 'vitest';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import type { ServerWorkspace } from './sidebar-workspace';
import {
  getSwitcherSections,
  recordRecentWorkspace,
  scoreProject,
  scoreWorkspace,
  type SwitcherProjectWorkspaces,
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

const labels = (sections: ReturnType<typeof getSwitcherSections>) =>
  sections.map((section) => [
    section.label,
    [...section.items.map((item) => item.key), ...(section.loading ? ['loading'] : [])],
  ]);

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

describe('scoreWorkspace with a project', () => {
  it('lets a word match the project name, after the workspace’s own fields', () => {
    const login = workspace('1', 'Fix login');
    expect(scoreWorkspace(login, 'factory login', 'Factory')).not.toBeNull();
    expect(scoreWorkspace(login, 'factory login')).toBeNull();
    const byProject = scoreWorkspace(workspace('2', 'Other'), 'factory', 'Factory');
    expect(byProject).not.toBeNull();
    expect(scoreWorkspace(login, 'login', 'Factory')).toBeLessThan(byProject!);
  });

  it('matches projects by name or slug', () => {
    const project = { id: 'p', slug: 'factory-factory', name: 'Factory Factory' };
    expect(scoreProject(project, 'fact')).toBe(0);
    expect(scoreProject(project, 'factory-f')).toBe(0);
    expect(scoreProject(project, 'billing')).toBeNull();
  });
});

describe('getSwitcherSections', () => {
  const alpha = { id: 'a', slug: 'alpha', name: 'Alpha' };
  const beta = { id: 'b', slug: 'beta', name: 'Beta' };
  const gamma = { id: 'g', slug: 'gamma', name: 'Gamma' };
  const waiting = workspace('waiting', 'Answer question', { kanbanColumn: 'WAITING' });
  const older = workspace('older', 'Older work', {}, new Date('2026-01-01T00:00:00Z'));
  const newer = workspace('newer', 'Newer work', {}, new Date('2026-02-01T00:00:00Z'));
  const current = workspace('current', 'Current');
  const shipped = workspace('shipped', 'Shipped login', { kanbanColumn: 'DONE' });
  const betaDocs = workspace('beta-docs', 'Docs refresh');
  const projects: SwitcherProjectWorkspaces[] = [
    { project: alpha, workspaces: [older, current, newer, waiting] },
    { project: beta, workspaces: [shipped, betaDocs] },
    { project: gamma, workspaces: undefined },
  ];
  const options = {
    query: '',
    recentIds: ['current', 'shipped', 'gone', 'older'],
    currentProjectId: 'a',
    currentWorkspaceId: 'current',
  };

  it('lists recent workspaces from any project, then this project, other projects and their workspaces', () => {
    expect(labels(getSwitcherSections(projects, options))).toEqual([
      ['Recent', ['workspace:shipped', 'workspace:older']],
      ['Alpha', ['workspace:waiting', 'workspace:newer']],
      ['Projects', ['project:b', 'project:g']],
      ['Beta', ['workspace:beta-docs']],
      ['Gamma', ['loading']],
    ]);
  });

  it('offers a retry row for a project whose list failed, ending every search', () => {
    const failed: SwitcherProjectWorkspaces[] = [
      projects[0]!,
      { project: gamma, workspaces: undefined, error: { message: 'down', retry: () => undefined } },
    ];
    const sections = (query: string) =>
      labels(getSwitcherSections(failed, { ...options, recentIds: [], query }));
    expect(sections('').at(-1)).toEqual(['Gamma', ['retry:g']]);
    expect(sections('gamma')).toEqual([['Matches', ['project:g', 'retry:g']]]);
    expect(sections('older')).toEqual([['Matches', ['workspace:older', 'retry:g']]]);
    expect(sections('nothing here')).toEqual([['Matches', ['retry:g']]]);
  });

  it('keeps cached rows when refreshing a list failed, followed by a retry', () => {
    const retry = () => undefined;
    const sectionsInput: SwitcherProjectWorkspaces[] = [
      projects[0]!,
      { project: beta, workspaces: [betaDocs], error: { message: 'down', retry } },
    ];
    const sections = getSwitcherSections(sectionsInput, { ...options, recentIds: [] });
    expect(labels(sections).at(-1)).toEqual(['Beta', ['workspace:beta-docs', 'retry:b']]);
    const search = (query: string) =>
      labels(getSwitcherSections(sectionsInput, { ...options, recentIds: [], query }));
    // Its cached rows are searched, so the retry row follows only its project.
    expect(search('docs')).toEqual([['Matches', ['workspace:beta-docs']]]);
    expect(search('beta')).toEqual([['Matches', ['project:b', 'retry:b', 'workspace:beta-docs']]]);
    expect(sections.at(-1)?.items.at(-1)).toMatchObject({ kind: 'retry', stale: true, retry });
  });

  it('says other projects are still loading while searching, rather than nothing matches', () => {
    const search = (query: string) =>
      labels(getSwitcherSections(projects, { ...options, query, recentIds: [] }));
    expect(search('older')).toEqual([['Matches', ['workspace:older', 'loading']]]);
    expect(search('nothing here')).toEqual([['Matches', ['loading']]]);
  });

  it('ranks projects and workspaces together, narrowing by project name', () => {
    const search = (query: string) =>
      labels(getSwitcherSections(projects.slice(0, 2), { ...options, query, recentIds: [] }));
    expect(search('beta')).toEqual([
      ['Matches', ['project:b', 'workspace:beta-docs', 'workspace:shipped']],
    ]);
    expect(search('beta login')).toEqual([['Matches', ['workspace:shipped']]]);
    expect(search('work')).toEqual([['Matches', ['workspace:newer', 'workspace:older']]]);
    expect(search('nothing here')).toEqual([]);
  });

  it('works outside any project, listing every project', () => {
    const sections = getSwitcherSections(projects, {
      ...options,
      recentIds: [],
      currentProjectId: undefined,
      currentWorkspaceId: undefined,
    });
    expect(labels(sections).slice(0, 2)).toEqual([
      ['Projects', ['project:a', 'project:b', 'project:g']],
      ['Alpha', ['workspace:waiting', 'workspace:newer', 'workspace:current', 'workspace:older']],
    ]);
  });
});
