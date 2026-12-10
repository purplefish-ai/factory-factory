import type { SubagentSelection } from './types';

type Subagent = SubagentSelection['subagent'];

const TERMINAL_STATUSES: ReadonlySet<Subagent['status']> = new Set([
  'completed',
  'failed',
  'cancelled',
  'interrupted',
]);

function validTimestamp(value: string | null): number | null {
  if (value === null) {
    return null;
  }
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? null : timestamp;
}

function hasInvalidTimestamp(value: string | null): boolean {
  return value !== null && validTimestamp(value) === null;
}

function isTerminalReopening(stored: Subagent, candidate: Subagent): boolean {
  return TERMINAL_STATUSES.has(stored.status) && !TERMINAL_STATUSES.has(candidate.status);
}

/**
 * Whether a listed summary may replace a stored selection's summary: it must
 * be provably at least as fresh. An invalid timestamp proves nothing; valid
 * differing timestamps decide first, then generations. A terminal child
 * reopens only with a newer generation or a newer native foreground observation.
 * When either timestamp is missing and generations tie, only a list fetched
 * after the reader mounted (`hasSuccessfulPostMountFetch`) proves freshness.
 */
export function isProvenAtLeastAsFresh(
  stored: Subagent,
  candidate: Subagent,
  hasSuccessfulPostMountFetch: boolean
): boolean {
  const terminalReopening = isTerminalReopening(stored, candidate);
  if (terminalReopening && !candidate.nativeLifecycle && candidate.generation === undefined) {
    return false;
  }
  const storedTimestamp = validTimestamp(stored.updatedAt);
  const candidateTimestamp = validTimestamp(candidate.updatedAt);
  if (hasInvalidTimestamp(stored.updatedAt) || hasInvalidTimestamp(candidate.updatedAt)) {
    return false;
  }
  // Generations include a runtime-local replay offset. Real observation times
  // take precedence when a restarted backend reconstructs a lower counter.
  if (
    storedTimestamp !== null &&
    candidateTimestamp !== null &&
    storedTimestamp !== candidateTimestamp
  ) {
    return candidateTimestamp > storedTimestamp;
  }
  if ((candidate.generation ?? 1) !== (stored.generation ?? 1)) {
    return (candidate.generation ?? 1) > (stored.generation ?? 1);
  }
  if (terminalReopening) {
    return (
      candidate.nativeLifecycle === true &&
      (candidate.status === 'running' || candidate.status === 'waiting') &&
      candidateTimestamp !== null &&
      hasSuccessfulPostMountFetch
    );
  }
  if (storedTimestamp === null || candidateTimestamp === null) {
    return hasSuccessfulPostMountFetch;
  }
  return candidateTimestamp >= storedTimestamp;
}
