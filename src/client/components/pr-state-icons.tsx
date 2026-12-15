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

function groupByState(prs: readonly WorkspacePullRequest[]) {
  const groups = new Map<PRState, WorkspacePullRequest[]>();
  for (const pr of prs) {
    groups.set(pr.state, [...(groups.get(pr.state) ?? []), pr]);
  }
  return [...groups].map(([state, group]) => ({
    state,
    group,
    presentation: getPrStatePresentation(state) ?? { tone: 'neutral' as const, label: 'Syncing' },
    label: `${group.map((pr) => (pr.number ? `#${pr.number}` : pr.url)).join(', ')}: ${
      (getPrStatePresentation(state) ?? { label: 'Syncing' }).label
    }`,
  }));
}

/** Every PR's state in words, such as "#1, #3: Open; #2: Merged". */
export function describePrStates(prs: readonly WorkspacePullRequest[]): string {
  return groupByState(prs)
    .map(({ label }) => label)
    .join('; ');
}

/**
 * One colored state icon per PR state, with a count when several PRs share it,
 * following GitHub's colors. The icons are decorative: they label a PR control
 * that carries `describePrStates` as its name.
 */
export function PrStateIcons({
  prs,
  iconClassName = 'size-3.5',
}: {
  prs: readonly WorkspacePullRequest[];
  iconClassName?: string;
}) {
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
