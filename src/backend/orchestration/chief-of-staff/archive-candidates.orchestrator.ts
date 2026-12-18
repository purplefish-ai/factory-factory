import type { ArchiveCandidate, ArchiveCheck } from '@/shared/chief-of-staff-tools';
import { KanbanColumn, PRState, WorkspaceStatus } from '@/shared/core/enums';

const DAY_MS = 24 * 60 * 60 * 1000;

/** What the rule reads from a live workspace (a row of `fleetForProject`). */
export interface ArchiveRuleFacts {
  workspaceId: string;
  name: string;
  projectId: string;
  projectName: string;
  status: WorkspaceStatus;
  createdAt: Date;
  lastActivityAt: string | null;
  isWorking: boolean;
  hasPendingRequest: boolean;
  boardColumn: KanbanColumn | null;
  pullRequestStates: PRState[];
  worktreePath: string | null;
}

export interface ArchiveRuleDeps {
  /** Head commits recorded for the workspace's merged pull requests. */
  getMergedPrHeads(workspaceId: string): Promise<string[]>;
  getUnsavedWork(
    worktreePath: string,
    savedHeads: string[]
  ): Promise<{
    hasUncommitted: boolean | null;
    hasUnpushedCommits: boolean | null;
  }>;
  now(): number;
}

export type ArchiveEvaluation =
  | { eligible: true; candidate: ArchiveCandidate }
  | { eligible: false; reason: string; checks: ArchiveCheck[] };

function checkStatus(facts: ArchiveRuleFacts): ArchiveCheck {
  return {
    condition: 'READY',
    met: facts.status === WorkspaceStatus.READY,
    detail: `Status is ${facts.status}.`,
  };
}

function checkActiveWork(facts: ArchiveRuleFacts): ArchiveCheck {
  const busy = facts.isWorking
    ? 'An agent session is running.'
    : facts.hasPendingRequest
      ? 'A question or approval is waiting for the user.'
      : null;
  return {
    condition: 'NO_ACTIVE_WORK',
    met: busy === null,
    detail: busy ?? 'No running session and nothing waiting for the user.',
  };
}

function checkPullRequests(facts: ArchiveRuleFacts): ArchiveCheck {
  const states = facts.pullRequestStates;
  if (states.length === 0) {
    const done = facts.boardColumn === KanbanColumn.DONE;
    return {
      condition: 'PULL_REQUESTS_FINISHED',
      met: done,
      detail: done
        ? 'No pull request, and the board shows it as Done.'
        : 'No pull request, and the board does not show it as Done.',
    };
  }
  const open = states.filter((state) => state !== PRState.MERGED && state !== PRState.CLOSED);
  return {
    condition: 'PULL_REQUESTS_FINISHED',
    met: open.length === 0,
    detail:
      open.length === 0
        ? `All ${states.length} linked pull request(s) are merged or closed.`
        : `${open.length} linked pull request(s) are still ${[...new Set(open)].join(', ')}.`,
  };
}

function checkIdle(facts: ArchiveRuleFacts, idleForDays: number, now: number): ArchiveCheck {
  const lastSeen = Date.parse(facts.lastActivityAt ?? facts.createdAt.toISOString());
  const idleDays = Math.floor((now - lastSeen) / DAY_MS);
  return {
    condition: 'IDLE',
    met: now - lastSeen >= idleForDays * DAY_MS,
    detail: `Idle for ${idleDays} day(s); the threshold is ${idleForDays}.`,
  };
}

async function checkUnsavedWork(
  facts: ArchiveRuleFacts,
  deps: ArchiveRuleDeps
): Promise<ArchiveCheck> {
  if (!facts.worktreePath) {
    return { condition: 'NO_UNSAVED_WORK', met: false, detail: 'The workspace has no worktree.' };
  }
  // Read from git now. Cached stats can be stale, and a failed read is not proof.
  let work: Awaited<ReturnType<ArchiveRuleDeps['getUnsavedWork']>>;
  try {
    // A merged PR's recorded head counts as pushed, so a squash-merged branch
    // whose remote branch was deleted can qualify. Commits after it do not, and
    // a failed or empty lookup grants no exemption.
    const savedHeads = await deps.getMergedPrHeads(facts.workspaceId).catch(() => []);
    work = await deps.getUnsavedWork(facts.worktreePath, savedHeads);
  } catch {
    return { condition: 'NO_UNSAVED_WORK', met: false, detail: 'Git could not be read.' };
  }
  if (work.hasUncommitted === null || work.hasUnpushedCommits === null) {
    return { condition: 'NO_UNSAVED_WORK', met: false, detail: 'Git could not be read.' };
  }
  const found = [
    work.hasUncommitted ? 'uncommitted changes' : null,
    work.hasUnpushedCommits ? 'commits not on any remote' : null,
  ].filter((item) => item !== null);
  return {
    condition: 'NO_UNSAVED_WORK',
    met: found.length === 0,
    detail:
      found.length === 0
        ? 'Working tree is clean and every commit is on a remote. Ignored files are not kept.'
        : `Has ${found.join(' and ')}.`,
  };
}

/**
 * The archive candidate rule (design 4.4). Cheap conditions run first and git
 * only runs for a workspace that passes them. The Chief of Staff project is
 * excluded by the caller, which never loads its workspaces.
 */
export async function evaluateArchiveCandidate(
  facts: ArchiveRuleFacts,
  idleForDays: number,
  deps: ArchiveRuleDeps
): Promise<ArchiveEvaluation> {
  const checks = [
    checkStatus(facts),
    checkActiveWork(facts),
    checkPullRequests(facts),
    checkIdle(facts, idleForDays, deps.now()),
  ];
  if (checks.every((check) => check.met)) {
    checks.push(await checkUnsavedWork(facts, deps));
  }
  const failed = checks.find((check) => !check.met);
  if (failed) {
    return { eligible: false, reason: failed.detail, checks };
  }
  return {
    eligible: true,
    candidate: {
      workspaceId: facts.workspaceId,
      name: facts.name,
      projectId: facts.projectId,
      projectName: facts.projectName,
      lastActivityAt: facts.lastActivityAt,
      checks,
    },
  };
}
