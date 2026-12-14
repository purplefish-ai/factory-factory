import { describe, expect, it } from 'vitest';
import {
  isArchiveGitIndexLockedError,
  isWorkspaceArchiveIncomplete,
  isWorkspaceDoneOrMerged,
} from './workspace-archive';

describe('isWorkspaceArchiveIncomplete', () => {
  it('reads the server-derived status reason', () => {
    expect(isWorkspaceArchiveIncomplete({ statusReason: { code: 'ARCHIVE_INCOMPLETE' } })).toBe(
      true
    );
    expect(isWorkspaceArchiveIncomplete({ statusReason: { code: 'SETUP_FAILED' } })).toBe(false);
    expect(isWorkspaceArchiveIncomplete({ statusReason: null })).toBe(false);
    expect(isWorkspaceArchiveIncomplete(undefined)).toBe(false);
  });
});

describe('isWorkspaceDoneOrMerged', () => {
  it('returns true when PR state is merged', () => {
    expect(isWorkspaceDoneOrMerged({ prState: 'MERGED' })).toBe(true);
  });

  it('returns true when PR state is closed', () => {
    expect(isWorkspaceDoneOrMerged({ prState: 'CLOSED' })).toBe(true);
  });

  it('returns true when ratchet state is merged', () => {
    expect(isWorkspaceDoneOrMerged({ prState: 'OPEN', ratchetState: 'MERGED' })).toBe(true);
  });

  it('returns true when sidebar CI state is merged', () => {
    expect(
      isWorkspaceDoneOrMerged({
        prState: 'OPEN',
        sidebarStatus: { ciState: 'MERGED' },
      })
    ).toBe(true);
  });

  it('returns true when sidebar CI state is closed', () => {
    expect(
      isWorkspaceDoneOrMerged({
        prState: 'OPEN',
        sidebarStatus: { ciState: 'CLOSED' },
      })
    ).toBe(true);
  });

  it('still confirms a Done workspace with local edits and no PR', () => {
    const workspace = {
      kanbanColumn: 'DONE',
      prState: 'NONE',
      gitStats: { hasUncommitted: true },
    } as const;
    expect(isWorkspaceDoneOrMerged(workspace)).toBe(false);
  });

  it('confirms before stopping a server or shell even after merge', () => {
    expect(isWorkspaceDoneOrMerged({ prState: 'MERGED', runScriptStatus: 'RUNNING' })).toBe(false);
    expect(
      isWorkspaceDoneOrMerged({ prState: 'MERGED', sessionSummaries: [{ backgroundTaskCount: 1 }] })
    ).toBe(false);
  });

  it('still confirms when another PR is open', () => {
    expect(
      isWorkspaceDoneOrMerged({
        prSummary: { totalCount: 2, hasNonterminal: true },
        prState: 'MERGED',
      })
    ).toBe(false);
  });

  it('returns false for non-merged non-done workspaces', () => {
    expect(
      isWorkspaceDoneOrMerged({
        prState: 'OPEN',
        kanbanColumn: 'WAITING',
      })
    ).toBe(false);
  });
});

describe('isArchiveGitIndexLockedError', () => {
  it('recognizes only the machine-readable Git index-lock kind', () => {
    expect(
      isArchiveGitIndexLockedError({
        data: { applicationErrorKind: 'GIT_INDEX_LOCKED' },
      })
    ).toBe(true);
    expect(
      isArchiveGitIndexLockedError({
        data: { code: 'CONFLICT', applicationErrorKind: null },
      })
    ).toBe(false);
    expect(isArchiveGitIndexLockedError(new Error('Git is locked'))).toBe(false);
  });
});

it.each(['WORKING', 'WAITING'] as const)(
  'confirms before archiving %s work after a previous merge',
  (kanbanColumn) => {
    expect(isWorkspaceDoneOrMerged({ kanbanColumn, prState: 'MERGED' })).toBe(false);
  }
);
it('still confirms local edits after a previous merge', () => {
  expect(
    isWorkspaceDoneOrMerged({
      kanbanColumn: 'DONE',
      prState: 'MERGED',
      gitStats: { hasUncommitted: true },
    })
  ).toBe(false);
});
