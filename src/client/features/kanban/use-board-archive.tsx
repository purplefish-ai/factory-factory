import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  useWorkspaceArchiveCommand,
  type WorkspaceArchiveOutcome,
} from '@/client/features/workspace';
import { useStableCallback } from '@/client/hooks/use-stable-callback';
import type { WorkspaceIssueLink } from '@/client/lib/project-issue-visibility';
import { isArchiveGitIndexLockedError } from '@/client/lib/workspace-archive';
import type { WorkspaceWithKanban } from './kanban-card';

function archiveErrorMessage(error: unknown): string | null {
  return typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string'
    ? error.message
    : null;
}

/** A server message as a sentence inside app copy, ending with punctuation. */
function archiveErrorSentence(error: unknown): string | null {
  const message = archiveErrorMessage(error)?.trim();
  if (!message) {
    return null;
  }
  return /[.!?]$/.test(message) ? message : `${message}.`;
}

/**
 * One toast for the failures of a multi-workspace archive, naming each
 * workspace. A request that failed as a whole shares one error, shown once.
 */
function reportArchiveFailures(failures: { id: string; name: string; error: unknown }[]) {
  const [first] = failures;
  if (!first) {
    return;
  }
  if (failures.length === 1) {
    const message = archiveErrorSentence(first.error);
    toast.error(`Couldn't archive ${first.name}.${message ? ` ${message}` : ''}`);
    return;
  }
  const title = `Couldn't archive ${failures.length} workspaces.`;
  if (failures.every((failure) => failure.error === first.error)) {
    const message = archiveErrorSentence(first.error);
    toast.error(message ? `${title} ${message}` : title);
    return;
  }
  toast.error(title, {
    description: (
      <ul className="list-disc pl-4">
        {failures.map((failure) => (
          <li key={failure.id}>
            {failure.name}: {archiveErrorSentence(failure.error) ?? 'Archive failed.'}
          </li>
        ))}
      </ul>
    ),
  });
}

/** The board's archive state; the commands keep their identity for the hook's lifetime. */
export interface BoardArchive {
  /**
   * Issue links of workspaces with an archive in flight. Their cards leave the
   * board and their issues stay out of intake until every archive settles.
   */
  archivingWorkspaceIssueLinks: ReadonlyMap<string, WorkspaceIssueLink>;
  /** Workspaces whose archive failed on a Git index lock, offered for retry. */
  archiveGitLockWorkspaceIds: string[];
  isArchiving: boolean;
  isBulkArchiving: boolean;
  archiveWorkspace: (workspaceId: string, removeGitIndexLock?: boolean) => Promise<void>;
  /**
   * Archives exactly these workspaces and reports each failure (index-lock
   * failures through the lock dialog). Resolves with the IDs that failed.
   */
  archiveWorkspaces: (ids: readonly string[]) => Promise<{ failedIds: string[] }>;
  dismissArchiveGitLock: () => void;
  retryGitLockedArchives: (removeGitIndexLock: boolean) => Promise<void>;
}

/**
 * Archives board workspaces: suppresses their issues while the archive runs,
 * reports failures, and collects Git index-lock failures for the lock dialog's
 * retry. `workspaces` is the board's list, used for names and issue links.
 */
export function useBoardArchive(
  projectId: string,
  workspaces: readonly WorkspaceWithKanban[] | undefined
): BoardArchive {
  const archiveCommand = useWorkspaceArchiveCommand();
  const [archiveGitLockWorkspaceIds, setArchiveGitLockWorkspaceIds] = useState<string[]>([]);
  const [archiveIssueOperations, setArchiveIssueOperations] = useState<
    Map<symbol, Map<string, WorkspaceIssueLink>>
  >(new Map());
  const archivingWorkspaceIssueLinks = useMemo(
    () => new Map([...archiveIssueOperations.values()].flatMap((links) => [...links])),
    [archiveIssueOperations]
  );

  const suppressArchiveIssues = (links: Map<string, WorkspaceIssueLink>) => {
    const operation = Symbol('issue suppression');
    setArchiveIssueOperations((current) => new Map(current).set(operation, links));
    return () =>
      setArchiveIssueOperations((current) => {
        const next = new Map(current);
        next.delete(operation);
        return next;
      });
  };

  // An overlapping archive of the same workspace keeps the first one's links
  // after the board has already dropped its row.
  const issueLink = (id: string, listed: WorkspaceWithKanban | undefined): WorkspaceIssueLink => ({
    githubIssueNumber:
      listed?.githubIssueNumber ?? archivingWorkspaceIssueLinks.get(id)?.githubIssueNumber ?? null,
    linearIssueId:
      listed?.linearIssueId ?? archivingWorkspaceIssueLinks.get(id)?.linearIssueId ?? null,
  });

  const offerGitLockRecovery = (workspaceIds: readonly string[]) =>
    setArchiveGitLockWorkspaceIds((current) => [...new Set([...current, ...workspaceIds])]);

  const handleArchiveError = (error: unknown, workspaceIds: string[]) => {
    if (isArchiveGitIndexLockedError(error)) {
      offerGitLockRecovery(workspaceIds);
      return;
    }
    toast.error(archiveErrorSentence(error) ?? "Couldn't archive workspace.");
  };

  const handleArchiveOutcomes = (outcomes: WorkspaceArchiveOutcome[]) => {
    const idsByError = new Map<unknown, string[]>();
    for (const outcome of outcomes) {
      if (!outcome.success) {
        idsByError.set(outcome.error, [...(idsByError.get(outcome.error) ?? []), outcome.id]);
      }
    }
    for (const [error, ids] of idsByError) {
      handleArchiveError(error, ids);
    }
  };

  // Commands read this render's values through useStableCallback, so each
  // keeps one identity and the memoized cards skip unrelated board updates.
  const archiveWorkspace = useStableCallback(
    async (workspaceId: string, removeGitIndexLock?: boolean) => {
      const workspace = workspaces?.find((item) => item.id === workspaceId);
      const releaseIssueSuppression = suppressArchiveIssues(
        new Map([[workspaceId, issueLink(workspaceId, workspace)]])
      );
      try {
        const outcomes = await archiveCommand.archiveWorkspace({
          projectId,
          id: workspaceId,
          removeGitIndexLock: removeGitIndexLock ?? false,
        });
        handleArchiveOutcomes(outcomes);
      } finally {
        releaseIssueSuppression();
      }
    }
  );

  const archiveWorkspaces = useStableCallback(async (ids: readonly string[]) => {
    const requestedIds = [...new Set(ids)];
    const listed = new Map((workspaces ?? []).map((workspace) => [workspace.id, workspace]));
    const names = new Map(requestedIds.map((id) => [id, listed.get(id)?.name ?? id]));
    const releaseIssueSuppression = suppressArchiveIssues(
      new Map(requestedIds.map((id) => [id, issueLink(id, listed.get(id))]))
    );

    try {
      const outcomes = await archiveCommand.archiveWorkspaces({ projectId, ids: requestedIds });
      const failures = outcomes.filter((outcome) => !outcome.success);
      offerGitLockRecovery(
        failures
          .filter((failure) => isArchiveGitIndexLockedError(failure.error))
          .map((failure) => failure.id)
      );
      reportArchiveFailures(
        failures
          .filter((failure) => !isArchiveGitIndexLockedError(failure.error))
          .map((failure) => ({ ...failure, name: names.get(failure.id) ?? failure.id }))
      );
      return { failedIds: failures.map((failure) => failure.id) };
    } finally {
      releaseIssueSuppression();
    }
  });

  const retryGitLockedArchives = useStableCallback(async (removeGitIndexLock: boolean) => {
    const workspaceIds = archiveGitLockWorkspaceIds;
    setArchiveGitLockWorkspaceIds([]);
    for (const workspaceId of workspaceIds) {
      await archiveWorkspace(workspaceId, removeGitIndexLock);
    }
  });

  const dismissArchiveGitLock = useStableCallback(() => setArchiveGitLockWorkspaceIds([]));

  return {
    archivingWorkspaceIssueLinks,
    archiveGitLockWorkspaceIds,
    isArchiving:
      archiveIssueOperations.size > 0 ||
      archiveCommand.isArchiving ||
      archiveCommand.isBulkArchiving,
    isBulkArchiving: archiveCommand.isBulkArchiving,
    archiveWorkspace,
    archiveWorkspaces,
    dismissArchiveGitLock,
    retryGitLockedArchives,
  };
}
