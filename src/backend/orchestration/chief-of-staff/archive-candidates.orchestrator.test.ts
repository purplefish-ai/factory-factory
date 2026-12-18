import { describe, expect, it, vi } from 'vitest';
import { KanbanColumn, PRState, WorkspaceStatus } from '@/shared/core/enums';
import {
  type ArchiveRuleDeps,
  type ArchiveRuleFacts,
  evaluateArchiveCandidate,
} from './archive-candidates.orchestrator';

const NOW = Date.parse('2026-12-17T00:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

function facts(overrides: Partial<ArchiveRuleFacts> = {}): ArchiveRuleFacts {
  return {
    workspaceId: 'w1',
    name: 'Finished work',
    projectId: 'p1',
    projectName: 'Project',
    status: WorkspaceStatus.READY,
    createdAt: new Date(NOW - 90 * DAY),
    lastActivityAt: new Date(NOW - 30 * DAY).toISOString(),
    isWorking: false,
    hasPendingRequest: false,
    boardColumn: KanbanColumn.DONE,
    pullRequestStates: [PRState.MERGED],
    worktreePath: '/tmp/w1',
    ...overrides,
  };
}

function deps(work: Partial<Awaited<ReturnType<ArchiveRuleDeps['getUnsavedWork']>>> = {}) {
  const getUnsavedWork = vi.fn().mockResolvedValue({
    hasUncommitted: false,
    hasUnpushedCommits: false,
    ...work,
  });
  const getMergedPrHeads = vi.fn().mockResolvedValue([] as string[]);
  return { getUnsavedWork, getMergedPrHeads, now: () => NOW } satisfies ArchiveRuleDeps;
}

async function reason(overrides: Partial<ArchiveRuleFacts>, d = deps()) {
  const result = await evaluateArchiveCandidate(facts(overrides), 14, d);
  return result.eligible ? null : result.reason;
}

describe('archive candidate rule', () => {
  it('accepts a finished, idle, clean workspace and returns evidence for every condition', async () => {
    const result = await evaluateArchiveCandidate(facts(), 14, deps());
    expect(result.eligible).toBe(true);
    if (result.eligible) {
      expect(result.candidate.checks.map((check) => check.condition)).toEqual([
        'READY',
        'NO_ACTIVE_WORK',
        'PULL_REQUESTS_FINISHED',
        'IDLE',
        'NO_UNSAVED_WORK',
      ]);
      expect(result.candidate.checks.every((check) => check.met)).toBe(true);
    }
  });

  it.each([WorkspaceStatus.NEW, WorkspaceStatus.PROVISIONING, WorkspaceStatus.FAILED])(
    'rejects status %s',
    async (status) => {
      expect(await reason({ status })).toContain(status);
    }
  );

  it('rejects a running session', async () => {
    expect(await reason({ isWorking: true })).toBe('An agent session is running.');
  });

  it('rejects a pending question or approval', async () => {
    expect(await reason({ hasPendingRequest: true })).toContain('waiting for the user');
  });

  it.each([PRState.DRAFT, PRState.OPEN, PRState.CHANGES_REQUESTED, PRState.APPROVED])(
    'rejects a workspace with a %s pull request, even beside a merged one',
    async (state) => {
      expect(await reason({ pullRequestStates: [PRState.MERGED, state] })).toContain(state);
    }
  );

  it('accepts closed pull requests and a Done workspace without one', async () => {
    expect(await reason({ pullRequestStates: [PRState.CLOSED] })).toBeNull();
    expect(await reason({ pullRequestStates: [] })).toBeNull();
  });

  it('rejects no pull request unless the board shows Done', async () => {
    expect(await reason({ pullRequestStates: [], boardColumn: KanbanColumn.WAITING })).toContain(
      'not show it as Done'
    );
    expect(await reason({ pullRequestStates: [], boardColumn: null })).toContain('not show');
  });

  it('rejects uncommitted changes and unpushed commits, reading git fresh', async () => {
    const dirty = deps({ hasUncommitted: true });
    expect(await reason({}, dirty)).toContain('uncommitted changes');
    expect(dirty.getUnsavedWork).toHaveBeenCalledWith('/tmp/w1', []);
    expect(await reason({}, deps({ hasUnpushedCommits: true }))).toContain('not on any remote');
  });

  it('rejects when git cannot answer, throws, or there is no worktree', async () => {
    expect(await reason({}, deps({ hasUncommitted: null }))).toBe('Git could not be read.');
    const broken = deps();
    broken.getUnsavedWork.mockRejectedValue(new Error('boom'));
    expect(await reason({}, broken)).toBe('Git could not be read.');
    expect(await reason({ worktreePath: null })).toContain('no worktree');
  });

  it('rejects a workspace idle for less than the threshold, falling back to creation time', async () => {
    expect(await reason({ lastActivityAt: new Date(NOW - 3 * DAY).toISOString() })).toContain(
      'Idle for 3 day(s)'
    );
    expect(await reason({ lastActivityAt: null, createdAt: new Date(NOW - DAY) })).toContain(
      'Idle for 1 day'
    );
  });

  it('does not read git for a workspace an earlier condition already rejects', async () => {
    const d = deps();
    await reason({ isWorking: true }, d);
    expect(d.getUnsavedWork).not.toHaveBeenCalled();
  });

  it('passes the merged pull request heads to the git check, and none when the lookup fails', async () => {
    const d = deps();
    d.getMergedPrHeads.mockResolvedValue(['a'.repeat(40)]);
    await reason({}, d);
    expect(d.getMergedPrHeads).toHaveBeenCalledWith('w1');
    expect(d.getUnsavedWork).toHaveBeenCalledWith('/tmp/w1', ['a'.repeat(40)]);

    const failing = deps();
    failing.getMergedPrHeads.mockRejectedValue(new Error('db down'));
    await reason({}, failing);
    expect(failing.getUnsavedWork).toHaveBeenCalledWith('/tmp/w1', []);
  });
});
