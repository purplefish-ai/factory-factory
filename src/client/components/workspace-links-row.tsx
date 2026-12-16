import { DotOutlineIcon } from '@phosphor-icons/react/dist/csr/DotOutline';
import type { ComponentProps, ReactNode } from 'react';
import { describePrStates, PrStateIcons } from '@/client/components/pr-state-icons';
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
      className="text-[length:inherit] font-normal text-foreground/75 hover:text-foreground"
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
 * A pull request control's label: each PR's colored state, leading because it
 * is what a glance is for. Up to two PRs show their numbers beside their own
 * states; more collapse to one icon and count per state to stay on one line.
 */
function prLabel(prs: readonly WorkspacePullRequest[], iconClassName: string) {
  const numbered = prs.length <= MAX_NUMBERED_PRS && prs.every((pr) => pr.number);
  return {
    label: describePrStates(prs),
    content: <PrStateIcons prs={prs} iconClassName={iconClassName} numbered={numbered} />,
  };
}
const MAX_NUMBERED_PRS = 2;

/**
 * A workspace's issue and pull request links, shared by the sidebar row, the
 * workspace switcher and the board card. The row sits above a stretched row
 * link: only its links and menu take pointer events, so a click elsewhere in
 * the row still reaches the row link.
 */
export function WorkspaceLinksRow({
  workspace,
  dense = false,
  className,
  children,
  ...props
}: {
  workspace: WorkspaceLinksSource;
  /** Smaller icons for the sidebar's compact metadata line. */
  dense?: boolean;
  /** Further links after the issue and pull request, such as workspace family. */
  children?: ReactNode;
} & ComponentProps<'div'>) {
  const issue = getWorkspaceIssueLink(workspace);
  const prs = workspace.prs?.length ? workspace.prs : null;
  const prLink = prs ? null : getWorkspacePrLink(workspace);
  if (!(issue || prs || prLink || children)) {
    return null;
  }
  const iconClassName = dense ? 'size-2.5' : 'size-3';
  const pr = prLabel(prs ?? (prLink ? [prLink] : []), iconClassName);

  return (
    <div
      {...props}
      className={cn(
        'pointer-events-none relative z-10 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-foreground/75 [&_a]:pointer-events-auto [&_button]:pointer-events-auto',
        dense && 'text-2xs',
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
        <ConnectedWorkspacePrMenu
          workspaceId={workspace.id}
          projectId={workspace.projectId}
          prs={prs}
          monitoring={workspace.prMonitoring}
          reviewEnabled={Boolean(workspace.worktreePath)}
          readOnly={workspace.status === 'ARCHIVED' || workspace.status === 'ARCHIVING'}
          compact
          trigger={
            <Button
              variant="ghost"
              size="inline"
              aria-label={`Pull requests: ${pr.label}`}
              className="-mx-0.5 gap-1 px-0.5 text-[length:inherit] text-foreground/75 hover:text-foreground"
              onClick={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
              onPointerUp={(event) => event.stopPropagation()}
            >
              {pr.content}
            </Button>
          }
        />
      ) : (
        prLink && (
          <ExternalTextLink href={prLink.url} label={`Open pull request ${pr.label}`}>
            {pr.content}
          </ExternalTextLink>
        )
      )}
      {children}
    </div>
  );
}
