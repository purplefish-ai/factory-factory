import { toast } from 'sonner';
import { QUERY_RETRY, STALE_TIME_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';
import { runInBackground } from '@/client/lib/background-task';
import type { PRWithFullDetails } from '@/shared/github-types';
import { type ReviewRequest, reviewKey } from './types';

/** Details and diffs each spawn `gh`, so a reselected PR refreshes them at most once a minute. */
const REVIEW_DETAIL_STALE_MS = STALE_TIME_MS.external;

type ReviewInput = { repo: string; number: number };
type ReviewDecision = PRWithFullDetails['reviewDecision'];
/** A PR's decision in its cached details and in its list row; `undefined` where it is not cached. */
type ReviewDecisions = { details: ReviewDecision | undefined; row: ReviewDecision | undefined };

function reviewInput(pr: ReviewRequest): ReviewInput {
  return { repo: pr.repository.nameWithOwner, number: pr.number };
}

function isReview(pr: ReviewRequest, input: ReviewInput): boolean {
  return pr.repository.nameWithOwner === input.repo && pr.number === input.number;
}

/** Full details for the selected PR. */
export function useReviewDetailsQuery(pr: ReviewRequest | undefined) {
  return trpc.prReview.getPRDetails.useQuery(pr ? reviewInput(pr) : { repo: '', number: 0 }, {
    enabled: !!pr,
    staleTime: REVIEW_DETAIL_STALE_MS,
    // The detail panel shows the failure with a Retry button.
    retry: QUERY_RETRY.costlyRead,
  });
}

/** Details already loaded for listed PRs, keyed by {@link reviewKey}. Never fetches. */
export function useCachedReviewDetails(prs: ReviewRequest[]): Map<string, PRWithFullDetails> {
  const results = trpc.useQueries((t) =>
    prs.map((pr) => t.prReview.getPRDetails(reviewInput(pr), { enabled: false }))
  );
  const details = new Map<string, PRWithFullDetails>();
  prs.forEach((pr, index) => {
    const data = results[index]?.data;
    if (data) {
      details.set(reviewKey(pr), data);
    }
  });
  return details;
}

/** The PR's diff, loaded only while `enabled` (its Diff tab is open). */
export function useReviewDiffQuery(pr: ReviewRequest, enabled: boolean) {
  return trpc.prReview.getDiff.useQuery(reviewInput(pr), {
    enabled,
    staleTime: REVIEW_DETAIL_STALE_MS,
    // The Diff tab shows the failure with a Retry button.
    retry: QUERY_RETRY.costlyRead,
  });
}

/**
 * Approves a PR. Its details and list row show the approval at once and go
 * back to their previous decision if GitHub rejects it.
 */
export function useApproveReview(projectId: string) {
  const utils = trpc.useUtils();
  const listInput = { projectId };

  /** Writes each decision that is defined; `undefined` leaves that cache alone. */
  const setDecision = (input: ReviewInput, decisions: ReviewDecisions) => {
    const { details: detailsDecision, row: rowDecision } = decisions;
    if (detailsDecision !== undefined) {
      utils.prReview.getPRDetails.setData(
        input,
        (details) => details && { ...details, reviewDecision: detailsDecision }
      );
    }
    if (rowDecision !== undefined) {
      utils.prReview.listReviewRequests.setData(listInput, (list) =>
        list?.error === null
          ? {
              ...list,
              prs: list.prs.map((pr) =>
                isReview(pr, input) ? { ...pr, reviewDecision: rowDecision } : pr
              ),
            }
          : list
      );
    }
  };

  const mutation = trpc.prReview.submitReview.useMutation({
    onMutate: async ({ repo, number }): Promise<ReviewDecisions> => {
      const input = { repo, number };
      // Cancel only refreshes of loaded data: cancelling a first load would leave it unloaded.
      await Promise.all([
        utils.prReview.getPRDetails.getData(input)
          ? utils.prReview.getPRDetails.cancel(input)
          : undefined,
        utils.prReview.listReviewRequests.getData(listInput)
          ? utils.prReview.listReviewRequests.cancel(listInput)
          : undefined,
      ]);
      const previous = {
        details: utils.prReview.getPRDetails.getData(input)?.reviewDecision,
        row: utils.prReview.listReviewRequests
          .getData(listInput)
          ?.prs.find((pr) => isReview(pr, input))?.reviewDecision,
      };
      setDecision(input, { details: 'APPROVED', row: 'APPROVED' });
      return previous;
    },
    onError: (_error, { repo, number }, previous) => {
      if (previous) {
        setDecision({ repo, number }, previous);
      }
    },
    onSettled: () => {
      runInBackground(utils.prReview.listReviewRequests.invalidate(listInput));
    },
  });

  // Per-call callbacks run only while the dashboard is mounted, so a request
  // that settles after it closes stays quiet.
  const approve = (pr: ReviewRequest) => {
    mutation.mutate(
      { ...reviewInput(pr), action: 'approve' },
      {
        onSuccess: () => toast.success('PR approved'),
        onError: (error) => toast.error("Couldn't approve PR.", { description: error.message }),
      }
    );
  };
  return { approve, approving: mutation.isPending };
}
