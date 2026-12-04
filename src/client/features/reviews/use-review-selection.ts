import { type RefObject, useCallback, useEffect, useState } from 'react';
import { useShortcut } from '@/client/features/shortcuts';
import { stepIndex } from '@/client/lib/list-navigation';
import type { PRWithFullDetails } from '@/shared/github-types';
import type { ReviewRequest } from './types';

/** The listed index of the `?repo=&pr=` deep link, or -1. */
function findDeepLinkIndex(
  prs: ReviewRequest[],
  initialRepo: string | null,
  initialPR: string | null
): number {
  if (!(initialRepo && initialPR && /^[1-9]\d*$/.test(initialPR))) {
    return -1;
  }
  const prNum = Number(initialPR);
  if (!Number.isSafeInteger(prNum)) {
    return -1;
  }
  return prs.findIndex(
    (pr) =>
      pr.repository.nameWithOwner.toLowerCase() === initialRepo.toLowerCase() && pr.number === prNum
  );
}

/**
 * Selects the `?repo=&pr=` deep link once it appears in the list, during
 * render so no commit (or details fetch) shows the first row instead. Returns
 * a callback that marks a manual selection, after which the link no longer
 * applies.
 */
export function useInitialReviewSelection({
  initialRepo,
  initialPR,
  prs,
  setSelectedIndex,
}: {
  initialRepo: string | null;
  initialPR: string | null;
  prs: ReviewRequest[];
  setSelectedIndex: React.Dispatch<React.SetStateAction<number>>;
}) {
  const identity = `${initialRepo}#${initialPR}`;
  const [applied, setApplied] = useState<string | null>(null);
  if (applied !== identity) {
    const index = findDeepLinkIndex(prs, initialRepo, initialPR);
    if (index >= 0) {
      setApplied(identity);
      setSelectedIndex(index);
    }
  }
  return useCallback(() => setApplied(identity), [identity]);
}

export function useReviewKeyboardShortcuts({
  prsLength,
  onOpenGitHub,
  onApprove,
  reviewDecision,
  setSelectedIndex,
}: {
  prsLength: number;
  onOpenGitHub: () => void;
  onApprove: () => void;
  reviewDecision: PRWithFullDetails['reviewDecision'] | undefined;
  setSelectedIndex: (update: React.SetStateAction<number>) => void;
}) {
  // The selection stays put while the list is empty, so it is valid when reviews arrive.
  const step = (direction: 1 | -1) =>
    setSelectedIndex((previous) =>
      prsLength === 0 ? previous : stepIndex(previous, prsLength, direction, { wrap: false })
    );
  useShortcut('reviews.next', () => step(1));
  useShortcut('reviews.previous', () => step(-1));
  useShortcut('reviews.openOnGitHub', onOpenGitHub);
  // Approving submits a GitHub review immediately, so it takes a deliberate
  // Shift chord rather than a single key that is easy to hit by accident.
  useShortcut('reviews.approve', () => {
    if (reviewDecision !== 'APPROVED') {
      onApprove();
    }
  });
}

export function useScrollToSelectedReview(
  itemRefs: RefObject<Map<number, HTMLButtonElement>>,
  selectedIndex: number
) {
  useEffect(() => {
    const ref = itemRefs.current.get(selectedIndex);
    if (ref) {
      if (document.activeElement?.closest('[data-review-row]')) {
        ref.focus({ preventScroll: true });
      }
      ref.scrollIntoView({
        block: 'nearest',
        behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
          ? 'auto'
          : 'smooth',
      });
    }
  }, [itemRefs, selectedIndex]);
}
