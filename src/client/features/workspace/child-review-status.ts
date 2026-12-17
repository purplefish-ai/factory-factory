import { formatRelativeTime } from '@/client/lib/date-time';
import { isOpenPrState } from '@/shared/core';
import type { useChildWorkspaces } from './use-child-workspaces';

export type ChildWorkspaceRow = NonNullable<ReturnType<typeof useChildWorkspaces>['data']>[number];
export type ChildReviewState = ChildWorkspaceRow['reviews'][string];

/** What the parent's confirmation counts: open PRs, and the children that have them. */
export function countReviewablePrs(children: readonly ChildWorkspaceRow[]): {
  prs: number;
  children: number;
} {
  let prs = 0;
  let withOpenPr = 0;
  for (const child of children) {
    const open = child.prs.filter((pr) => isOpenPrState(pr.state)).length;
    prs += open;
    withOpenPr += open > 0 ? 1 : 0;
  }
  return { prs, children: withOpenPr };
}

/** The panel header's one-line review tally, or null when nothing is in flight. */
export function summarizeReviews(children: readonly ChildWorkspaceRow[]): string | null {
  const states = children.flatMap((child) => Object.values(child.reviews));
  const running = states.filter((state) => state.state === 'running').length;
  const queued = states.filter((state) => state.state === 'queued').length;
  const parts = [running > 0 ? `${running} running` : '', queued > 0 ? `${queued} queued` : ''];
  const text = parts.filter(Boolean).join(', ');
  return text ? `reviews: ${text}` : null;
}

export interface ReviewLine {
  tone: 'working' | 'neutral' | 'danger' | 'success';
  text: string;
}

function pluralize(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** One line per PR review: "#412 queued (2nd)", "#412 reviewed 14m ago · 1 blocking". */
export function describeReview(label: string, state: ChildReviewState): ReviewLine {
  switch (state.state) {
    case 'running':
      return { tone: 'working', text: `${label} reviewing` };
    case 'queued':
      return { tone: 'neutral', text: `${label} queued, ${ordinal(state.position)} in line` };
    case 'done': {
      const when = formatRelativeTime(state.finishedAt);
      if (state.result === 'failed') {
        return {
          tone: 'danger',
          text: `${label} review failed ${when}${state.message ? `: ${state.message}` : ''}`,
        };
      }
      const counts = [
        pluralize(state.blocking, 'blocking', 'blocking'),
        pluralize(state.suggestions, 'suggestion'),
        pluralize(state.nits, 'nit'),
      ].join(', ');
      const where = state.posted ? '' : ' · kept in the app';
      return { tone: 'success', text: `${label} reviewed ${when} · ${counts}${where}` };
    }
    default:
      return { tone: 'neutral', text: label };
  }
}

function ordinal(position: number): string {
  const rest = position % 100;
  if (rest >= 11 && rest <= 13) {
    return `${position}th`;
  }
  const suffix = { 1: 'st', 2: 'nd', 3: 'rd' }[position % 10] ?? 'th';
  return `${position}${suffix}`;
}

/** The PR label the rows share: `#412`, or the URL when it has no number. */
export function prLabel(pr: { number: number | null; url: string }): string {
  return pr.number === null ? pr.url : `#${pr.number}`;
}

/** The result of a batch request, for the toast. */
export function describeBatchResult(rows: readonly { status: string }[]): string {
  const count = (status: string) => rows.filter((row) => row.status === status).length;
  return `Queued ${count('queued')} · already queued or running ${count('already_active')} · skipped ${count('skipped')}`;
}
