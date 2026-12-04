import { useState } from 'react';
import { Loading } from '@/client/components/loading';
import { QueryErrorState, QueryRefreshError } from '@/client/components/query-error-state';
import type { PRWithFullDetails } from '@/shared/github-types';
import { type PRDetailTab, PRDetailPanel } from './pr-detail-panel';
import { useReviewDiffQuery } from './review-queries';
import type { ReviewRequest } from './types';

export interface ReviewDetailsState {
  data: PRWithFullDetails | undefined;
  error: { message: string } | null;
  isFetching: boolean;
  refetch: () => Promise<unknown>;
}

interface ReviewDetailProps {
  pr: ReviewRequest;
  details: ReviewDetailsState;
  approving: boolean;
  onApprove: () => void;
  onOpenGitHub: () => void;
}

/**
 * The selected PR's detail panel. Key it by PR so each PR opens on its Info
 * tab; the diff loads while the Diff tab is open.
 */
export function ReviewDetail({
  pr,
  details,
  approving,
  onApprove,
  onOpenGitHub,
}: ReviewDetailProps) {
  const [activeTab, setActiveTab] = useState<PRDetailTab>('info');
  const diff = useReviewDiffQuery(pr, activeTab === 'diff');

  const retryDetails = () => {
    void details.refetch();
  };

  if (details.data) {
    const panel = (
      <PRDetailPanel
        pr={details.data}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        diff={diff.data?.diff ?? null}
        diffLoading={diff.isPending || diff.isFetching}
        diffError={
          diff.error ? diff.error.message.trim() || "Couldn't load pull request diff" : null
        }
        onRetryDiff={() => {
          void diff.refetch();
        }}
        onOpenGitHub={onOpenGitHub}
        onApprove={onApprove}
        approving={approving}
      />
    );
    if (!details.error) {
      return panel;
    }
    // A failed refresh keeps the loaded details on screen under a Retry strip.
    return (
      <div className="flex h-full flex-col">
        <QueryRefreshError
          title="Couldn't refresh pull request"
          error={details.error}
          onRetry={retryDetails}
          isRetrying={details.isFetching}
        />
        <div className="min-h-0 flex-1">{panel}</div>
      </div>
    );
  }
  if (details.error) {
    return (
      <QueryErrorState
        title="Couldn't load pull request"
        error={details.error}
        onRetry={retryDetails}
        isRetrying={details.isFetching}
        className="h-full"
      />
    );
  }
  return <Loading message="Loading pull request…" />;
}
