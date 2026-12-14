/**
 * Tie-break order for legacy pending sessions without request timestamps.
 */
export const PENDING_REQUEST_TYPES = [
  'plan_approval',
  'user_question',
  'permission_request',
] as const;

export type PendingRequestType = (typeof PENDING_REQUEST_TYPES)[number];
