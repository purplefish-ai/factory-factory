import { CIStatus, isOpenPrState, PRState, RatchetState } from '@/shared/core';
import type { WorkspacePRSummary } from './workspace-pr-summary';

export const WORKSPACE_FLOW_PHASES = [
  'NO_PR',
  'CI_WAIT',
  'RATCHET_VERIFY',
  'RATCHET_FIXING',
  'READY',
  'MERGED',
] as const;

export type WorkspaceFlowPhase = (typeof WORKSPACE_FLOW_PHASES)[number];

export const WORKSPACE_CI_OBSERVATIONS = [
  'NOT_FETCHED',
  'NO_CHECKS',
  'CHECKS_PENDING',
  'CHECKS_FAILED',
  'CHECKS_PASSED',
  'CHECKS_UNKNOWN',
] as const;

export type WorkspaceCiObservation = (typeof WORKSPACE_CI_OBSERVATIONS)[number];

export interface WorkspaceFlowStateInput {
  prSummary?: WorkspacePRSummary;
  prUrl: string | null;
  prState: PRState;
  prCiStatus: CIStatus;
  ratchetEnabled: boolean;
  ratchetState: RatchetState;
}

interface WorkspaceFlowState {
  phase: WorkspaceFlowPhase;
  ciObservation: WorkspaceCiObservation;
  shouldAnimateRatchetButton: boolean;
}

const RATCHET_FIXING_STATES = new Set<RatchetState>([
  RatchetState.CI_FAILED,
  RatchetState.REVIEW_PENDING,
]);

function deriveWorkspaceCiObservation(status: CIStatus): WorkspaceCiObservation {
  if (status === CIStatus.PENDING) {
    return 'CHECKS_PENDING';
  }
  if (status === CIStatus.FAILURE) {
    return 'CHECKS_FAILED';
  }
  if (status === CIStatus.SUCCESS) {
    return 'CHECKS_PASSED';
  }
  if (status === CIStatus.UNKNOWN) {
    // Only a new sync observation can move the card out of this state.
    return 'NOT_FETCHED';
  }
  return 'CHECKS_UNKNOWN';
}

function derivePhase(
  input: WorkspaceFlowStateInput,
  ciObservation: WorkspaceCiObservation
): WorkspaceFlowPhase {
  const state = input.prSummary?.state ?? input.prState;
  if (state === PRState.MERGED) {
    return 'MERGED';
  }
  const active = input.prSummary?.hasNonterminal ?? (Boolean(input.prUrl) && isOpenPrState(state));
  if (!active) {
    return 'NO_PR';
  }
  if (ciObservation === 'NOT_FETCHED' || ciObservation === 'CHECKS_PENDING') {
    return 'CI_WAIT';
  }
  const ratchet = input.prSummary?.ratchetState ?? input.ratchetState;
  if (!input.ratchetEnabled || ratchet === RatchetState.READY || ratchet === RatchetState.MERGED) {
    return 'READY';
  }
  return RATCHET_FIXING_STATES.has(ratchet) ? 'RATCHET_FIXING' : 'RATCHET_VERIFY';
}

/**
 * Merged and inactive PRs take precedence over CI, then ratchet state.
 * Only CI_WAIT with ratcheting enabled animates the button. A card can
 * stay in Working while the agent is idle.
 */
export function deriveWorkspaceFlowState(input: WorkspaceFlowStateInput): WorkspaceFlowState {
  const ciObservation = deriveWorkspaceCiObservation(input.prSummary?.ciStatus ?? input.prCiStatus);
  const phase = derivePhase(input, ciObservation);
  return {
    phase,
    ciObservation,
    shouldAnimateRatchetButton: phase === 'CI_WAIT' && input.ratchetEnabled,
  };
}
