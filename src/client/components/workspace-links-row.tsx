import { DotOutlineIcon } from '@phosphor-icons/react/dist/csr/DotOutline';
import { GitPullRequestIcon } from '@phosphor-icons/react/dist/csr/GitPullRequest';
import type { ComponentProps, ReactNode } from 'react';
import { ConnectedWorkspacePrMenu } from '@/client/features/workspace';
import { getWorkspaceIssueLink, getWorkspacePrLink } from '@/client/lib/workspace-links';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { WorkspacePullRequest } from '@/shared/workspace-pr';
import type { WorkspaceSummary } from '@/shared/workspace-summary';

export type WorkspaceLinksSource = Pick<
  WorkspaceSummary<string | Date>,
  | 'id'
  | 'projectId'
  | 'worktreePath'
  | 'status'
  | 'prs'
  | 'selectedPr'
  | 'prUrl'
  | 'prNumber'
  | 'prState'
  | 'prCiStatus'
  | 'prMonitoring'
  | 'githubIssueNumber'
  | 'githubIssueUrl'
  | 'linearIssueIdentifier'
  | 'linearIssueUrl'
>;

function ExternalTextLink({
  href,
  label,
  children,
}: {
  href: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <Button
      asChild
      variant="link"
      size="inline"
      className="text-2xs font-normal text-muted-foreground hover:text-foreground"
    >
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={label}
        // A host that acts on the whole row (a Select item, a selectable card)
        // must not also act on a link click; the link only opens its page.
        onPointerUp={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        {children}
      </a>
    </Button>
  );
}

/**
 * A workspace's issue and pull request links, shared by the sidebar row, the
 * workspace switcher and the board card. The row sits above a stretched row
 * link: only its links and menu take pointer events, so a click elsewhere in
 * the row still reaches the row link.
 */
export function WorkspaceLinksRow({
  workspace,
  renderPrStates,
  dense = false,
  className,
  ...props
}: {
  workspace: WorkspaceLinksSource;
  /** Extra state shown beside the pull request control, as the board card does. */
  renderPrStates?: (prs: readonly WorkspacePullRequest[]) => ReactNode;
  /** Smaller icons for the sidebar's compact metadata line. */
  dense?: boolean;
} & Omit<ComponentProps<'div'>, 'children'>) {
  const issue = getWorkspaceIssueLink(workspace);
  const prs = workspace.prs?.length ? workspace.prs : null;
  const prLink = prs ? null : getWorkspacePrLink(workspace);
  if (!(issue || prs || prLink)) {
    return null;
  }
  const iconClassName = dense ? 'size-2.5' : 'size-3';

  return (
    <div
      {...props}
      className={cn(
        'pointer-events-none relative z-10 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground [&_a]:pointer-events-auto [&_button]:pointer-events-auto',
        className
      )}
    >
      {issue && (
        <ExternalTextLink href={issue.url} label={`Open issue ${issue.label}`}>
          <DotOutlineIcon className={iconClassName} />
          {issue.label}
        </ExternalTextLink>
      )}
      {prs ? (
        <span className="inline-flex items-center gap-1.5">
          <ConnectedWorkspacePrMenu
            workspaceId={workspace.id}
            projectId={workspace.projectId}
            prs={prs}
            monitoring={workspace.prMonitoring}
            reviewEnabled={Boolean(workspace.worktreePath)}
            readOnly={workspace.status === 'ARCHIVED' || workspace.status === 'ARCHIVING'}
            compact
          />
          {renderPrStates?.(prs)}
        </span>
      ) : (
        prLink && (
          <span className="inline-flex items-center gap-1.5">
            <ExternalTextLink href={prLink.url} label={`Open pull request #${prLink.number}`}>
              <GitPullRequestIcon className={iconClassName} />#{prLink.number}
            </ExternalTextLink>
            {renderPrStates?.([prLink])}
          </span>
        )
      )}
    </div>
  );
}
