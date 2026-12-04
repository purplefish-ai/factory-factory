import { type RefObject, useCallback, useEffect, useRef } from 'react';
import { useShortcut } from '@/client/features/shortcuts';
import { stepIndex } from '@/client/lib/list-navigation';
import type { PRWithFullDetails } from '@/shared/github-types';
import type { ReviewRequest } from './types';

/**
 * Selects the `?repo=&pr=` deep link once it appears in the list. Returns a
 * callback that marks a manual selection, after which the link no longer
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
  const applied = useRef<string | null>(null);
  useEffect(() => {
    const identity = `${initialRepo}#${initialPR}`;
    if (applied.current === identity || !(initialRepo && initialPR) || prs.length === 0) {
      return;
    }
    if (!/^[1-9]\d*$/.test(initialPR)) {
      return;
    }
    const prNum = Number(initialPR);
    if (!Number.isSafeInteger(prNum)) {
      return;
    }
    const index = prs.findIndex(
      (pr) =>
        pr.repository.nameWithOwner.toLowerCase() === initialRepo.toLowerCase() &&
        pr.number === prNum
    );
    if (index >= 0) {
      applied.current = identity;
      setSelectedIndex(index);
    }
  }, [initialRepo, initialPR, prs, setSelectedIndex]);
  return useCallback(() => {
    applied.current = `${initialRepo}#${initialPR}`;
  }, [initialRepo, initialPR]);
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
