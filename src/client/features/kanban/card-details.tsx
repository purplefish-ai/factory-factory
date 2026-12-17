import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { MarkAttentionDone } from '@/client/components/mark-attention-done';
import { getWorkspacePrLink } from '@/client/lib/workspace-links';
import { getWorkspacePath } from '@/client/lib/workspace-navigation';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { WorkspaceStatusReasonCode } from '@/shared/workspace-status-reason';
import type { WorkspaceSummary } from '@/shared/workspace-summary';

const ACTIONS: Partial<Record<WorkspaceStatusReasonCode, string>> = {
  NEEDS_ANSWER: 'Answer',
  NEEDS_PERMISSION: 'Review request',
  NEEDS_PLAN_APPROVAL: 'Review plan',
  TURN_ACTION: 'Open chat',
  ANSWER_AVAILABLE: 'Read answer',
  UNMERGED_CHANGES: 'Review changes',
  SESSION_ERROR: 'Open chat',
  SETUP_FAILED: 'View setup',
};

const PR_ACTIONS = new Set<WorkspaceStatusReasonCode>([
  'PR_NEEDS_ATTENTION',
  'READY_FOR_REVIEW',
  'READY_TO_MERGE',
  'MERGE_CONFLICT',
]);

function prAction(workspace: WorkspaceSummary<Date>) {
  const { code, tone } = workspace.statusReason;
  // A workspace-wide reason can belong to a different PR from the selected one.
  if ((workspace.prs?.length ?? 0) > 1) {
    return null;
  }
  const pr = getWorkspacePrLink(workspace);
  if (!pr) {
    return null;
  }
  if (code === 'WAITING_FOR_CI' || (code === 'PR_NEEDS_ATTENTION' && pr.ciStatus === 'FAILURE')) {
    const url = new URL(pr.url);
    url.pathname = url.pathname.replace(/\/?$/, '/checks');
    return { href: url.href, label: code === 'WAITING_FOR_CI' ? 'View checks' : 'Review failures' };
  }
  if (PR_ACTIONS.has(code)) {
    return { href: pr.url, label: 'Review PR' };
  }
  return !workspace.statusReason.needsUser && tone === 'waiting'
    ? { href: pr.url, label: 'View PR' }
    : null;
}

export function CardActions({
  workspace,
  projectSlug,
}: {
  workspace: WorkspaceSummary<Date>;
  projectSlug: string;
}) {
  const { code, needsUser } = workspace.statusReason;
  const external = prAction(workspace);
  if (!(needsUser || external)) {
    return null;
  }
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      {needsUser && <span className="font-medium">Your turn</span>}
      <Button
        asChild
        variant="link"
        size="inline"
        className="relative z-10 text-xs underline underline-offset-2"
      >
        {external ? (
          <a href={external.href} target="_blank" rel="noopener noreferrer">
            {external.label}
          </a>
        ) : (
          <Link to={getWorkspacePath(projectSlug, workspace)}>
            {ACTIONS[code] ?? 'Open workspace'}
          </Link>
        )}
      </Button>
      {needsUser && <MarkAttentionDone workspace={workspace} variant="label" />}
    </div>
  );
}

/** Only show a disclosure if two lines actually hide text at this card width. */
export function CardSummary({ text, title }: { text: string; title: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || expanded || typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(() => setClipped(node.scrollHeight > node.clientHeight));
    observer.observe(node);
    return () => observer.disconnect();
  }, [expanded]);
  return (
    <div className="min-w-0">
      <p
        ref={ref}
        title={title}
        className={cn(
          'text-sm leading-snug text-foreground/80 [overflow-wrap:anywhere]',
          !expanded && 'line-clamp-2'
        )}
      >
        {text}
      </p>
      {(expanded || clipped) && (
        <Button
          variant="link"
          size="inline"
          className="relative z-10 text-xs"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Show less' : 'Show more'}
        </Button>
      )}
    </div>
  );
}
