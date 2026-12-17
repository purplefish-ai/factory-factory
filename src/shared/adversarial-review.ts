/**
 * Shared between the adversarial-review orchestrator (which posts the marker)
 * and the ratchet domain (which recognizes it as actionable feedback),
 * without either importing the other.
 */

import { SessionStatus } from './core';

export const ADVERSARIAL_REVIEW_WORKFLOW = 'adversarial_review';

export const ADVERSARIAL_REVIEW_MARKER = '<!-- factory-factory:adversarial-review -->';

/** Whether a PR review or comment body was authored by the adversarial-review feature. */
export function hasAdversarialReviewMarker(body: string | null | undefined): boolean {
  return typeof body === 'string' && body.includes(ADVERSARIAL_REVIEW_MARKER);
}

/**
 * A finished review keeps its session for the transcript. Stopping persists
 * IDLE, so it holds no reviewer and doesn't use a workspace session slot. A
 * review created but not yet started has no provider session and still counts,
 * so concurrent creations can't overshoot the limit. The session accessor's
 * limit query mirrors this.
 */
export function isFinishedAdversarialReview(session: {
  workflow?: string | null;
  status: SessionStatus;
  providerSessionId?: string | null;
}): boolean {
  return (
    session.workflow === ADVERSARIAL_REVIEW_WORKFLOW &&
    session.status === SessionStatus.IDLE &&
    Boolean(session.providerSessionId)
  );
}

/**
 * Session workflows that are a person chatting with the agent. The batch review
 * tool is offered only to these, so Ratchet, scheduled, event-driven and review
 * sessions can never start reviews. Anything else, including a missing value or
 * a workflow added later, is excluded.
 */
export const INTERACTIVE_CHAT_WORKFLOWS: readonly string[] = ['followup'];

export function isInteractiveChatWorkflow(workflow: string | null | undefined): boolean {
  return typeof workflow === 'string' && INTERACTIVE_CHAT_WORKFLOWS.includes(workflow);
}

/** How one review turn ended. Never thrown: a failed review is a value the caller reports. */
export type AdversarialReviewOutcome =
  | {
      kind: 'completed';
      /** False when `postReviewToGitHub` is off, so findings live only in the app. */
      posted: boolean;
      blocking: number;
      suggestions: number;
      nits: number;
      summary: string;
    }
  | { kind: 'no_output' }
  | { kind: 'unparseable'; message: string }
  | { kind: 'failed'; message: string };

/** A finished review kept briefly so a parent can see how it ended. */
export interface RecentReview {
  outcome: AdversarialReviewOutcome;
  finishedAt: number;
}
