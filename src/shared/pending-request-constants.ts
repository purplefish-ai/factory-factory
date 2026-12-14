/**
 * Kinds of interactive request in legacy workspace display order.
 */
export const PENDING_REQUEST_TYPES = [
  'plan_approval',
  'user_question',
  'permission_request',
] as const;

export type PendingRequestType = (typeof PENDING_REQUEST_TYPES)[number];
