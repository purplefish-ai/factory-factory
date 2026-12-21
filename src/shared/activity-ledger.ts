/** Shared vocabulary of the Chief of Staff activity ledger. */

export const ACTIVITY_ORIGINS = [
  'HUMAN',
  'MAIL',
  'PR_EVENT',
  'AUTOMATION',
  'CHILD_CONTEXT',
  'SYSTEM',
] as const;
export type ActivityOrigin = (typeof ACTIVITY_ORIGINS)[number];

export const ACTIVITY_TURN_OUTCOMES = ['COMPLETED', 'INTERRUPTED', 'FAILED', 'TIMED_OUT'] as const;
export type ActivityTurnOutcome = (typeof ACTIVITY_TURN_OUTCOMES)[number];

/** Human prompt text is stored up to this many characters; other origins keep a short label. */
export const ACTIVITY_PROMPT_TEXT_CAP = 8192;
export const ACTIVITY_LABEL_CAP = 200;
/** Ledger rows older than this are pruned. */
export const ACTIVITY_RETENTION_DAYS = 180;
/** Bumped whenever command-signature extraction changes. */
export const ACTIVITY_EXTRACTOR_VERSION = 1;

/**
 * Where a prompt came from, as the dispatch boundary knows it. `INITIAL_INSTRUCTION` is the
 * first prompt of a workspace: the ledger resolves it to HUMAN, AUTOMATION or CHILD_CONTEXT from
 * how the workspace was created.
 */
export type PromptSegmentOrigin = ActivityOrigin | 'INITIAL_INSTRUCTION';

export interface PromptSegment {
  origin: PromptSegmentOrigin;
  /** Dedupe key within an origin, such as the queued message id. */
  sourceRef: string;
  /** The user's own text (HUMAN and INITIAL_INSTRUCTION) or a short label. */
  text: string;
}

/**
 * Required on every prompt sent to an agent, so a new send path cannot skip recording.
 * An empty list records nothing; production send paths always pass at least one segment.
 */
export type PromptProvenance = readonly PromptSegment[];

export interface TurnIntervention {
  kind: 'APPROVAL' | 'QUESTION';
  sig: string;
}

export interface PrFact {
  url: string;
  state: string;
}

/**
 * A reserved `WorkspaceActivity` row that records when history was last cleared. It is not a
 * workspace, so every read of workspace facts skips it.
 */
export const ACTIVITY_CLEARED_MARKER_ID = 'activity-ledger:cleared';
