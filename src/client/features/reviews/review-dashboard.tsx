import { useCallback, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useIsMobile } from '@/hooks/use-mobile';
import {
  ReviewDashboardSkeleton,
  ReviewDashboardView,
  ReviewsEmptyState,
} from './review-dashboard-view';
import { ReviewDetail } from './review-detail';
import { useApproveReview, useCachedReviewDetails, useReviewDetailsQuery } from './review-queries';
import { ReviewRouteState } from './review-route-state';
import { reviewKey } from './types';
import { type ReviewProject, useProjectReviewRequests } from './use-project-review-requests';
import {
  useInitialReviewSelection,
  useReviewKeyboardShortcuts,
  useScrollToSelectedReview,
} from './use-review-selection';

/** Review requests for one project's repository. Key it by project and repository. */
export function ReviewDashboard({ project }: { project: ReviewProject }) {
  const [searchParams] = useSearchParams();
  const initialRepo = searchParams.get('repo');
  const initialPR = searchParams.get('pr');

  const [selectedIndex, setSelectedIndex] = useState(0);
  const [mobileDetailsOpen, setMobileDetailsOpen] = useState(false);
  const itemRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const isMobile = useIsMobile();

  const { prs, isLoading, error, data, refresh, isRefreshing } = useProjectReviewRequests(project);
  const markUserSelection = useInitialReviewSelection({
    initialRepo,
    initialPR,
    prs,
    setSelectedIndex,
  });
  const boundedIndex = Math.min(selectedIndex, Math.max(0, prs.length - 1));
  const selectedPR = prs[boundedIndex];
  const detailsQuery = useReviewDetailsQuery(selectedPR);
  const cachedDetails = useCachedReviewDetails(prs);
  const { approve, approving } = useApproveReview(project.id);

  const selectReview = useCallback(
    (update: React.SetStateAction<number>) => {
      markUserSelection();
      setSelectedIndex(update);
    },
    [markUserSelection]
  );
  const handleApprove = () => {
    if (selectedPR && !approving) {
      approve(selectedPR);
    }
  };
  const handleOpenGitHub = () => {
    if (selectedPR) {
      window.open(selectedPR.url, '_blank', 'noopener,noreferrer');
    }
  };

  useReviewKeyboardShortcuts({
    prsLength: prs.length,
    onOpenGitHub: handleOpenGitHub,
    onApprove: handleApprove,
    reviewDecision: (detailsQuery.data ?? selectedPR)?.reviewDecision,
    setSelectedIndex: selectReview,
  });
  useScrollToSelectedReview(itemRefs, selectedIndex);

  if (error || data?.error) {
    return (
      <ReviewRouteState
        hideTitle
        error={error?.message ?? data?.error ?? "Couldn't load reviews"}
        onRetry={() => {
          refresh();
        }}
        isRetrying={isRefreshing}
      />
    );
  }
  if (data?.health && !(data.health.isInstalled && data.health.isAuthenticated)) {
    return (
      <ReviewRouteState
        hideTitle
        title="GitHub CLI unavailable"
        error="GitHub CLI must be installed and authenticated to load reviews"
        onRetry={() => {
          refresh();
        }}
        isRetrying={isRefreshing}
      />
    );
  }
  if (isLoading) {
    return <ReviewDashboardSkeleton isMobile={isMobile} />;
  }
  if (prs.length === 0) {
    return (
      <ReviewsEmptyState
        onRefresh={() => {
          refresh();
        }}
        isRefreshing={isRefreshing}
      />
    );
  }

  return (
    <ReviewDashboardView
      prs={prs}
      details={cachedDetails}
      selectedIndex={boundedIndex}
      onSelect={(index) => {
        selectReview(index);
        if (isMobile) {
          setMobileDetailsOpen(true);
        }
      }}
      detail={
        selectedPR ? (
          <ReviewDetail
            key={reviewKey(selectedPR)}
            pr={selectedPR}
            details={detailsQuery}
            approving={approving}
            onApprove={handleApprove}
            onOpenGitHub={handleOpenGitHub}
          />
        ) : null
      }
      isMobile={isMobile}
      mobileDetailsOpen={mobileDetailsOpen && !!selectedPR}
      onMobileDetailsOpenChange={setMobileDetailsOpen}
      itemRefs={itemRefs}
    />
  );
}
