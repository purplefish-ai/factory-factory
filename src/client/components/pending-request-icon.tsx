import { StatusIcon } from '@/client/components/status-indicators';
import { getPendingRequestPresentation } from '@/client/lib/pending-request-presentation';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

interface PendingRequestIconProps {
  /** A pending request type, or a summary from `summarizePendingRequests`. */
  type: string;
  className?: string;
}

/**
 * The one glyph for "blocked on you": the request kind's icon in the attention
 * tone. The prompt that asks, the session tab, the workspace's card and sidebar
 * row, and the Waiting headers all draw it, so it reads the same everywhere.
 * Decorative; give it, or the element around it, an accessible name.
 */
export function PendingRequestIcon({ type, className }: PendingRequestIconProps) {
  return (
    <StatusIcon
      tone="attention"
      icon={getPendingRequestPresentation(type).icon}
      className={className}
    />
  );
}

/**
 * Marks a group of workspaces, such as the Waiting column or sidebar section,
 * that holds one waiting on the user, so a question isn't missed among the
 * cards that only wait on CI or a merge. Renders nothing when none is pending.
 */
export function PendingRequestIndicator({ pending }: { pending: string | null }) {
  if (!pending) {
    return null;
  }
  const { description } = getPendingRequestPresentation(pending);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={description}
          data-slot="pending-request-indicator"
          className="inline-flex shrink-0"
        >
          <PendingRequestIcon type={pending} />
        </span>
      </TooltipTrigger>
      <TooltipContent>{description}</TooltipContent>
    </Tooltip>
  );
}
