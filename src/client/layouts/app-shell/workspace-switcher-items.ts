import type { ServerWorkspace } from './sidebar-workspace';
import { groupWorkspacesForSidebar } from './workspace-sidebar-grouping';

/** How many visited workspaces a project remembers. */
export const RECENT_WORKSPACE_LIMIT = 20;
/** How many of them the switcher lists under Recent before a query is typed. */
const RECENT_SECTION_SIZE = 5;

export interface WorkspaceSwitcherSection {
  label: string;
  workspaces: ServerWorkspace[];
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
function tokenScore(token: string, workspace: ServerWorkspace): number | null {
  const scores = [
    numberScore(token, workspace),
    textScore(token, workspace.name, 0),
    textScore(token, workspace.linearIssueIdentifier, 0),
    textScore(token, workspace.branchName, 4),
    // Fuzzy name matches rank after every contiguous match.
    token.length > 1 && isSubsequence(token, normalize(workspace.name)) ? 8 : null,
  ].filter((score) => score !== null);
  return scores.length ? Math.min(...scores) : null;
}

/**
 * How well `workspace` matches every word of `query`, lower being better, or
 * null when some word matches neither its name, branch, issue nor PR number.
 */
export function scoreWorkspace(workspace: ServerWorkspace, query: string): number | null {
  const tokens = normalize(query).trim().split(/\s+/).filter(Boolean);
  let total = 0;
  for (const token of tokens) {
    const score = tokenScore(token, workspace);
    if (score === null) {
      return null;
    }
    total += score;
  }
  return total;
}

/**
 * The switcher's rows, excluding the current workspace. Without a query: up to
 * five recently visited workspaces, then the rest in sidebar order. With one:
 * a single ranked list, ties kept in that same order.
 */
export function getWorkspaceSwitcherSections(
  workspaces: readonly ServerWorkspace[],
  {
    query,
    recentIds,
    currentWorkspaceId,
  }: { query: string; recentIds: readonly string[]; currentWorkspaceId: string | undefined }
): WorkspaceSwitcherSection[] {
  const others = workspaces.filter((workspace) => workspace.id !== currentWorkspaceId);
  const byId = new Map(others.map((workspace) => [workspace.id, workspace]));
  const recent = recentIds
    .map((id) => byId.get(id))
    .filter((workspace) => workspace !== undefined)
    .slice(0, RECENT_SECTION_SIZE);
  const recentSet = new Set(recent);
  const { waiting, working, done } = groupWorkspacesForSidebar(
    others.filter((workspace) => !recentSet.has(workspace))
  );
  const sections: WorkspaceSwitcherSection[] = [
    { label: 'Recent', workspaces: recent },
    { label: 'Needs attention', workspaces: waiting },
    { label: 'Working', workspaces: working },
    { label: 'Done', workspaces: done },
  ];

  if (!query.trim()) {
    return sections.filter((section) => section.workspaces.length > 0);
  }
  const ranked = sections
    .flatMap((section) => section.workspaces)
    .map((workspace, order) => ({ workspace, order, score: scoreWorkspace(workspace, query) }))
    .filter((entry): entry is typeof entry & { score: number } => entry.score !== null)
    .sort((a, b) => a.score - b.score || a.order - b.order)
    .map((entry) => entry.workspace);
  return ranked.length ? [{ label: 'Workspaces', workspaces: ranked }] : [];
}
