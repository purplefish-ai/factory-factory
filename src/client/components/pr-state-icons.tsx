import { CheckCircleIcon } from '@phosphor-icons/react/dist/csr/CheckCircle';
import { CircleDashedIcon } from '@phosphor-icons/react/dist/csr/CircleDashed';
import { ClockIcon } from '@phosphor-icons/react/dist/csr/Clock';
import { GitMergeIcon } from '@phosphor-icons/react/dist/csr/GitMerge';
import { GitPullRequestIcon } from '@phosphor-icons/react/dist/csr/GitPullRequest';
import { ProhibitIcon } from '@phosphor-icons/react/dist/csr/Prohibit';
import { XCircleIcon } from '@phosphor-icons/react/dist/csr/XCircle';
import type { Icon } from '@phosphor-icons/react/dist/lib/types';
import { getPrStatePresentation, getStatusToneStyle } from '@/client/lib/status-tones';
import { cn } from '@/lib/utils';
import type { PRState } from '@/shared/core';
import type { WorkspacePullRequest } from '@/shared/workspace-pr';

const STATE_ICONS: Record<PRState, Icon> = {
  NONE: ClockIcon,
  OPEN: GitPullRequestIcon,
  DRAFT: CircleDashedIcon,
  APPROVED: CheckCircleIcon,
  CHANGES_REQUESTED: XCircleIcon,
  MERGED: GitMergeIcon,
  CLOSED: ProhibitIcon,
};

/** A set of PRs sharing one state: its presentation and its words, such as "#1, #3: Open". */
function presentState(state: PRState, group: readonly WorkspacePullRequest[]) {
  const presentation = getPrStatePresentation(state) ?? {
    tone: 'neutral' as const,
    label: 'Syncing',
  };
  const numbers = group.map((pr) => (pr.number ? `#${pr.number}` : pr.url)).join(', ');
  return { state, group, presentation, label: `${numbers}: ${presentation.label}` };
}

function groupByState(prs: readonly WorkspacePullRequest[]) {
  const groups = new Map<PRState, WorkspacePullRequest[]>();
  for (const pr of prs) {
    groups.set(pr.state, [...(groups.get(pr.state) ?? []), pr]);
  }
  return [...groups].map(([state, group]) => presentState(state, group));
}

/** Every PR's state in words, such as "#1, #3: Open; #2: Merged". */
export function describePrStates(prs: readonly WorkspacePullRequest[]): string {
  return groupByState(prs)
    .map(({ label }) => label)
    .join('; ');
}

/**
 * Each PR's colored state icon, following GitHub's colors. A few numbered PRs
 * (`numbered`) each show their number beside their own icon; otherwise each
 * state shows once, with a count when several PRs share it. The icons are
 * decorative: they label a PR control that carries `describePrStates` as its
 * name.
 */
export function PrStateIcons({
  prs,
  iconClassName = 'size-3.5',
  numbered = false,
}: {
  prs: readonly WorkspacePullRequest[];
  iconClassName?: string;
  numbered?: boolean;
}) {
  if (numbered) {
    return prs.map((pr) => {
      const { state, presentation, label } = presentState(pr.state, [pr]);
      const StateIcon = STATE_ICONS[state];
      return (
        <span
          key={pr.id}
          title={label}
          data-pr-state={state}
          className="inline-flex items-center gap-1"
        >
          <StateIcon
            aria-hidden="true"
            className={cn(iconClassName, getStatusToneStyle(presentation.tone).text)}
          />
          <span className="font-medium">#{pr.number}</span>
        </span>
      );
    });
  }
  return groupByState(prs).map(({ state, group, presentation, label }) => {
    const StateIcon = STATE_ICONS[state];
    return (
      <span
        key={state}
        title={label}
        data-pr-state={state}
        className={cn(
          'inline-flex items-center gap-0.5',
          getStatusToneStyle(presentation.tone).text
        )}
      >
        <StateIcon aria-hidden="true" className={iconClassName} />
        {group.length > 1 && <span className="text-2xs font-medium">{group.length}</span>}
      </span>
    );
  });
}
