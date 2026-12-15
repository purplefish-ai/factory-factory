import type { ServerWorkspace } from './sidebar-workspace';
import { groupWorkspacesForSidebar } from './workspace-sidebar-grouping';

/** How many visited workspaces the switcher remembers, across projects. */
export const RECENT_WORKSPACE_LIMIT = 30;
/** How many of them the switcher lists under Recent before a query is typed. */
const RECENT_SECTION_SIZE = 5;

export interface SwitcherProject {
  id: string;
  slug: string;
  name: string;
}

/**
 * One project's workspaces: `undefined` while loading or after a failed first
 * load. `error` is set when the last load failed, even with cached rows.
 */
export interface SwitcherProjectWorkspaces {
  project: SwitcherProject;
  workspaces: readonly ServerWorkspace[] | undefined;
  error?: { message: string; retry: () => void };
}

export type SwitcherItem =
  | { kind: 'workspace'; key: string; project: SwitcherProject; workspace: ServerWorkspace }
  | {
      kind: 'project';
      key: string;
      project: SwitcherProject;
      workspaces?: readonly ServerWorkspace[];
    }
  | {
      kind: 'retry';
      key: string;
      project: SwitcherProject;
      retry: () => void;
      /** The rows shown are from an earlier load; refreshing them failed. */
      stale: boolean;
    };

export interface SwitcherSection {
  key: string;
  label: string;
  items: SwitcherItem[];
  /** Some project is still loading; the section says so instead of listing nothing. */
  loading?: boolean;
}

/** Moves `id` to the front of the visit history, keeping the list's identity when it is already first. */
export function recordRecentWorkspace(
  recentIds: readonly string[],
  id: string,
  limit = RECENT_WORKSPACE_LIMIT
): readonly string[] {
  if (recentIds[0] === id) {
    return recentIds;
  }
  return [id, ...recentIds.filter((recentId) => recentId !== id)].slice(0, limit);
}

function queryTokens(query: string): string[] {
  return normalize(query).trim().split(/\s+/).filter(Boolean);
}

function normalize(text: string): string {
  return text.normalize('NFC').toLowerCase();
}

/** Characters of `token` in order, not necessarily adjacent, as in "fxlg" for "Fix login". */
function isSubsequence(token: string, text: string): boolean {
  let index = 0;
  for (const char of text) {
    if (char === token[index]) {
      index += 1;
      if (index === token.length) {
        return true;
      }
    }
  }
  return false;
}

const WORD_BOUNDARY = /[\s\-_/.:#]/;

function textScore(token: string, text: string | null | undefined, base: number): number | null {
  if (!text) {
    return null;
  }
  const haystack = normalize(text);
  const first = haystack.indexOf(token);
  if (first <= 0) {
    return first === 0 ? base : null;
  }
  // A match at a word start ("log" in "fix-login") beats one mid-word ("gin").
  for (let index = first; index > 0; index = haystack.indexOf(token, index + 1)) {
    if (WORD_BOUNDARY.test(haystack[index - 1] ?? '')) {
      return base + 1;
    }
  }
  return base + 2;
}

function numberScore(token: string, workspace: ServerWorkspace): number | null {
  const digits = /^#?(\d+)$/.exec(token)?.[1];
  if (!digits) {
    return null;
  }
  const value = Number(digits);
  const prNumbers = [workspace.prNumber, ...workspace.prs.map((pr) => pr.number)];
  if (prNumbers.includes(value) || workspace.githubIssueNumber === value) {
    return 0;
  }
  return null;
}

/** Lower is better; null when the token matches nothing on the workspace. */
function tokenScore(
  token: string,
  workspace: ServerWorkspace,
  projectName: string | undefined
): number | null {
  const scores = [
    numberScore(token, workspace),
    textScore(token, workspace.name, 0),
    textScore(token, workspace.linearIssueIdentifier, 0),
    textScore(token, workspace.branchName, 4),
    // "factory login" narrows to one project's login workspace.
    textScore(token, projectName, 6),
    // Fuzzy name matches rank after every contiguous match.
    token.length > 1 && isSubsequence(token, normalize(workspace.name)) ? 8 : null,
  ].filter((score) => score !== null);
  return scores.length ? Math.min(...scores) : null;
}

/**
 * How well `workspace` matches every word of `query`, lower being better, or
 * null when some word matches neither its name, branch, issue, PR number nor
 * its project's name.
 */
export function scoreWorkspace(
  workspace: ServerWorkspace,
  query: string,
  projectName?: string
): number | null {
  let total = 0;
  for (const token of queryTokens(query)) {
    const score = tokenScore(token, workspace, projectName);
    if (score === null) {
      return null;
    }
    total += score;
  }
  return total;
}

/** Like `scoreWorkspace`, for a project's name and slug. */
export function scoreProject(project: SwitcherProject, query: string): number | null {
  let total = 0;
  for (const token of queryTokens(query)) {
    const scores = [
      textScore(token, project.name, 0),
      textScore(token, project.slug, 0),
      token.length > 1 && isSubsequence(token, normalize(project.name)) ? 8 : null,
    ].filter((score) => score !== null);
    if (!scores.length) {
      return null;
    }
    total += Math.min(...scores);
  }
  return total;
}

function workspaceItem(project: SwitcherProject, workspace: ServerWorkspace): SwitcherItem {
  return { kind: 'workspace', key: `workspace:${workspace.id}`, project, workspace };
}

function sidebarOrder(workspaces: readonly ServerWorkspace[]): ServerWorkspace[] {
  const { waiting, working, done } = groupWorkspacesForSidebar([...workspaces]);
  return [...waiting, ...working, ...done];
}

/** A project's rows below its heading: its workspaces, or why they are missing. */
function projectSection(
  { project, workspaces, error }: SwitcherProjectWorkspaces,
  listed: (workspace: ServerWorkspace) => boolean
): SwitcherSection {
  const items: SwitcherItem[] = sidebarOrder((workspaces ?? []).filter(listed)).map((workspace) =>
    workspaceItem(project, workspace)
  );
  if (error) {
    // After any cached rows, so a failed refresh keeps them and still offers a retry.
    const stale = workspaces !== undefined;
    items.push({ kind: 'retry', key: `retry:${project.id}`, project, retry: error.retry, stale });
  }
  const loading = workspaces === undefined && !error;
  return { key: `project:${project.id}`, label: project.name, items, ...(loading && { loading }) };
}

/**
 * The switcher's rows across every project, excluding the current workspace.
 * Without a query: up to five recently visited workspaces from any project,
 * the current project's other workspaces, the other projects (to open their
 * boards), then each other project's workspaces, all in sidebar order. With a
 * query: one ranked list of projects and workspaces, ties kept in that order.
 */
export function getSwitcherSections(
  projects: readonly SwitcherProjectWorkspaces[],
  {
    query,
    recentIds,
    currentProjectId,
    currentWorkspaceId,
  }: {
    query: string;
    recentIds: readonly string[];
    currentProjectId: string | undefined;
    currentWorkspaceId: string | undefined;
  }
): SwitcherSection[] {
  const current = projects.find(({ project }) => project.id === currentProjectId);
  const others = projects.filter((entry) => entry !== current);
  const byId = new Map<string, SwitcherItem>();
  for (const { project, workspaces } of projects) {
    for (const workspace of workspaces ?? []) {
      if (workspace.id !== currentWorkspaceId) {
        byId.set(workspace.id, workspaceItem(project, workspace));
      }
    }
  }
  const recent = recentIds
    .map((id) => byId.get(id))
    .filter((item) => item !== undefined)
    .slice(0, RECENT_SECTION_SIZE);
  const recentIdSet = new Set(recent.map((item) => item.key));
  const listed = (workspace: ServerWorkspace) =>
    workspace.id !== currentWorkspaceId && !recentIdSet.has(`workspace:${workspace.id}`);

  const sections: SwitcherSection[] = [
    { key: 'recent', label: 'Recent', items: recent },
    ...(current ? [projectSection(current, listed)] : []),
    {
      key: 'projects',
      label: 'Projects',
      items: others.map(({ project, workspaces }) => ({
        kind: 'project' as const,
        key: `project:${project.id}`,
        project,
        ...(workspaces ? { workspaces } : {}),
      })),
    },
    ...others.map((entry) => projectSection(entry, listed)),
  ];

  if (!queryTokens(query).length) {
    return sections.filter((section) => section.items.length > 0 || section.loading);
  }
  const ranked = sections
    .flatMap((section) => section.items)
    .map((item, order) => ({ item, order, score: scoreItem(item, query) }))
    .filter((entry): entry is typeof entry & { score: number } => entry.score !== null)
    .sort((a, b) => a.score - b.score || a.order - b.order)
    .map((entry) => entry.item);
  // Matches from projects still loading may yet arrive, so say so rather than "Nothing matches".
  // Projects that failed to load keep their retry rows (see scoreItem).
  const loading = sections.some((section) => section.loading);
  return ranked.length || loading
    ? [{ key: 'matches', label: 'Matches', items: ranked, ...(loading && { loading }) }]
    : [];
}

/** Below every real match: a project whose workspaces never loaded might hold one. */
const UNKNOWN_MATCH_SCORE = Number.MAX_SAFE_INTEGER;

function scoreItem(item: SwitcherItem, query: string): number | null {
  if (item.kind === 'workspace') {
    return scoreWorkspace(item.workspace, query, item.project.name);
  }
  const score = scoreProject(item.project, query);
  if (item.kind === 'project') {
    return score;
  }
  // A retry row follows its project's own row. One for a list never loaded also
  // ends every search, so "Nothing matches" never hides that project's workspaces;
  // a failed refresh still has cached rows to search.
  if (score !== null) {
    return score + 1;
  }
  return item.stale ? null : UNKNOWN_MATCH_SCORE;
}
