import { StatusIcon } from '@/client/components/status-indicators';
import { getStatusToneStyle } from '@/client/lib/status-tones';
import { cn } from '@/lib/utils';
import { type ChildWorkspaceRow, describeReview, prLabel } from './child-review-status';

/**
 * The child's own agent, then one line per PR review, kept apart: a running
 * review is the reviewer's work, not the child's.
 */
export function ChildReviewRows({ child }: { child: ChildWorkspaceRow }) {
  const reviewed = child.prs.filter((pr) => child.reviews[pr.id]);
  return (
    <div className="space-y-0.5">
      <p className="text-2xs text-muted-foreground truncate">
        Agent: {child.agentStatus.label.toLowerCase()}
      </p>
      {reviewed.map((pr) => {
        const state = child.reviews[pr.id];
        if (!state) {
          return null;
        }
        const line = describeReview(prLabel(pr), state);
        return (
          <p
            key={pr.id}
            className={cn(
              'flex items-center gap-1.5 text-2xs',
              line.tone === 'danger' ? getStatusToneStyle('danger').text : 'text-muted-foreground'
            )}
          >
            <StatusIcon tone={line.tone} />
            <span className="truncate">{line.text}</span>
          </p>
        );
      })}
    </div>
  );
}
