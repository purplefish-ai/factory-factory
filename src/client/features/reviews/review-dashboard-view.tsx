import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { GitPullRequestIcon } from '@phosphor-icons/react/dist/csr/GitPullRequest';
import type { ReactNode, RefObject } from 'react';
import { EmptyState } from '@/client/components/empty-state';
import { PageShell } from '@/client/components/page-shell';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import type { PRWithFullDetails } from '@/shared/github-types';
import { PRInboxItem } from './pr-inbox-item';
import { type ReviewRequest, reviewKey } from './types';

/** A list row shows the PR's full details once loaded, and its review request until then. */
export function toPRData(
  pr: ReviewRequest,
  details: PRWithFullDetails | undefined
): PRWithFullDetails {
  if (details) {
    return details;
  }
  const repoName = pr.repository.nameWithOwner.split('/')[1] || pr.repository.nameWithOwner;
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    author: pr.author,
    repository: {
      name: repoName,
      nameWithOwner: pr.repository.nameWithOwner,
    },
    createdAt: pr.createdAt,
    updatedAt: pr.createdAt,
    isDraft: pr.isDraft,
    state: 'OPEN',
    reviewDecision: pr.reviewDecision,
    statusCheckRollup: null,
    reviews: [],
    comments: [],
    labels: [],
    additions: pr.additions,
    deletions: pr.deletions,
    changedFiles: pr.changedFiles,
    headRefName: '',
    baseRefName: '',
    mergeStateStatus: 'UNKNOWN',
  };
}

export interface ReviewDashboardViewProps {
  prs: ReviewRequest[];
  /** Full details already loaded for listed PRs, keyed by `repo#number`. */
  details: ReadonlyMap<string, PRWithFullDetails>;
  selectedIndex: number;
  onSelect: (index: number) => void;
  /** The selected PR's detail panel. */
  detail: ReactNode;
  isMobile: boolean;
  /** Phone only: whether the detail sheet is open. */
  mobileDetailsOpen?: boolean;
  onMobileDetailsOpenChange?: (open: boolean) => void;
  /** Rows by index, so the owner can scroll and focus the selected one. */
  itemRefs?: RefObject<Map<number, HTMLButtonElement>>;
}

function ReviewsListPanel({
  prs,
  details,
  selectedIndex,
  itemRefs,
  onSelect,
}: Pick<ReviewDashboardViewProps, 'prs' | 'details' | 'selectedIndex' | 'itemRefs' | 'onSelect'>) {
  return (
    <div data-review-list="" className="flex-1 overflow-auto p-2 space-y-2">
      {prs.map((pr, index) => {
        const key = reviewKey(pr);
        return (
          <PRInboxItem
            key={key}
            ref={(el) => {
              if (el) {
                itemRefs?.current.set(index, el);
              }
            }}
            pr={toPRData(pr, details.get(key))}
            isSelected={index === selectedIndex}
            onSelect={() => onSelect(index)}
          />
        );
      })}
    </div>
  );
}

/**
 * The Reviews page around each of its states. The project header's breadcrumb
 * names the page, so the title is for assistive technology only.
 */
function ReviewsPageShell({ count, children }: { count?: number; children: ReactNode }) {
  return (
    <PageShell
      variant="tool"
      title="Reviews"
      hideTitle
      description={
        count === undefined
          ? undefined
          : `${count} PR${count !== 1 ? 's' : ''} awaiting your review`
      }
    >
      {children}
    </PageShell>
  );
}

/** The review list beside the selected PR, or above a detail sheet on a phone. */
export function ReviewDashboardView({
  prs,
  details,
  selectedIndex,
  onSelect,
  detail,
  isMobile,
  mobileDetailsOpen = false,
  onMobileDetailsOpenChange,
  itemRefs,
}: ReviewDashboardViewProps) {
  const list = (
    <ReviewsListPanel
      prs={prs}
      details={details}
      selectedIndex={selectedIndex}
      itemRefs={itemRefs}
      onSelect={onSelect}
    />
  );
  if (isMobile) {
    return (
      <ReviewsPageShell count={prs.length}>
        {list}
        <Sheet open={mobileDetailsOpen} onOpenChange={onMobileDetailsOpenChange}>
          <SheetContent side="bottom" className="h-[92dvh] w-full max-w-none p-0 pb-safe">
            <SheetHeader className="sr-only">
              <SheetTitle>Pull request details</SheetTitle>
              <SheetDescription>Review request details and actions</SheetDescription>
            </SheetHeader>
            {detail}
          </SheetContent>
        </Sheet>
      </ReviewsPageShell>
    );
  }
  return (
    <ReviewsPageShell count={prs.length}>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(380px,440px)_1fr] gap-0">
        <div className="border-r flex flex-col h-full overflow-hidden">{list}</div>
        <div className="h-full overflow-hidden">{detail}</div>
      </div>
    </ReviewsPageShell>
  );
}

export function ReviewsEmptyState({
  onRefresh,
  isRefreshing = false,
}: {
  onRefresh: () => void;
  /** True while a refresh is in flight. */
  isRefreshing?: boolean;
}) {
  return (
    <ReviewsPageShell>
      <EmptyState
        icon={GitPullRequestIcon}
        title="No review requests"
        description="PRs that request your review appear here."
        action={
          <Button
            variant="outline"
            size="sm"
            onClick={onRefresh}
            pending={isRefreshing}
            pendingLabel="Refreshing…"
          >
            <ArrowClockwiseIcon aria-hidden="true" />
            Refresh
          </Button>
        }
        className="min-h-0 flex-1"
      />
    </ReviewsPageShell>
  );
}

export function ReviewDashboardSkeleton({ isMobile }: { isMobile: boolean }) {
  if (isMobile) {
    return (
      <ReviewsPageShell>
        <div className="min-h-0 flex-1 overflow-hidden p-2 space-y-2">
          {Array.from({ length: 8 }, (_, i) => `mobile-skeleton-${i}`).map((id) => (
            <Skeleton key={id} className="h-16 w-full" />
          ))}
        </div>
      </ReviewsPageShell>
    );
  }
  return (
    <ReviewsPageShell>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(380px,440px)_1fr] gap-0 overflow-hidden">
        <div className="border-r p-2 space-y-2">
          {Array.from({ length: 8 }, (_, i) => `skeleton-${i}`).map((id) => (
            <Skeleton key={id} className="h-16 w-full" />
          ))}
        </div>
        <div className="p-4">
          <Skeleton className="h-20 w-full mb-4" />
          <Skeleton className="h-8 w-full mb-2" />
          <Skeleton className="h-64 w-full" />
        </div>
      </div>
    </ReviewsPageShell>
  );
}
