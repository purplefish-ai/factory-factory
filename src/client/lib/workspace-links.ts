import type { WorkspaceConversationSummary } from '@/shared/workspace-conversation-summary';
import type { WorkspacePullRequest } from '@/shared/workspace-pr';
import { formatDateTime } from './date-time';
import { getWorkspaceSelectedPR } from './workspace-selected-pr';

export type ExternalIssueProvider = 'linear' | 'github';

/** The issue a workspace was started from, as every workspace surface labels and opens it. */
export interface ExternalIssueLink {
  label: string;
  url: string;
  provider: ExternalIssueProvider;
}

type WorkspaceIssueSource = {
  linearIssueIdentifier?: string | null;
  linearIssueUrl?: string | null;
  githubIssueNumber?: number | null;
  githubIssueUrl?: string | null;
};

/**
 * Stored URLs reach `href` unchanged and creation inputs and imported backups
 * accept any string, so only a web URL is linked.
 */
export function isWebUrl(url: string | null | undefined): url is string {
  if (!url) {
    return false;
  }
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * A workspace may carry both a Linear and a GitHub issue. Only an issue with a
 * web URL is shown, and Linear wins when both have one, so the label always
 * names the issue the link opens.
 */
export function getWorkspaceIssueLink(workspace: WorkspaceIssueSource): ExternalIssueLink | null {
  if (workspace.linearIssueIdentifier && isWebUrl(workspace.linearIssueUrl)) {
    return {
      label: workspace.linearIssueIdentifier,
      url: workspace.linearIssueUrl,
      provider: 'linear',
    };
  }
  if (workspace.githubIssueNumber != null && isWebUrl(workspace.githubIssueUrl)) {
    return {
      label: `#${workspace.githubIssueNumber}`,
      url: workspace.githubIssueUrl,
      provider: 'github',
    };
  }
  return null;
}

/** A selected pull request that exists on GitHub, so it has a number to show. */
export type WorkspacePrLink = WorkspacePullRequest & { number: number };

type WorkspacePrSource = Parameters<typeof getWorkspaceSelectedPR>[0];

/**
 * The selected pull request to link to, in any state once it exists on GitHub
 * with a number and a web URL; null before that.
 */
export function getWorkspacePrLink(workspace: WorkspacePrSource): WorkspacePrLink | null {
  const pr = getWorkspaceSelectedPR(workspace);
  if (!pr || pr.state === 'NONE' || !pr.number || !isWebUrl(pr.url)) {
    return null;
  }
  return { ...pr, number: pr.number };
}

/** Whether a workspace has an issue or pull request for its links row to show. */
export function hasWorkspaceLinks(workspace: WorkspaceIssueSource & WorkspacePrSource): boolean {
  return Boolean(
    workspace.prs?.length || getWorkspacePrLink(workspace) || getWorkspaceIssueLink(workspace)
  );
}

/** Hover text for a conversation summary: the full summary and when it was written. */
export function getConversationSummaryTitle(
  summary: Pick<WorkspaceConversationSummary, 'summary' | 'generatedAt'>
): string {
  return `${summary.summary}\nSummary updated ${formatDateTime(summary.generatedAt)}`;
}
