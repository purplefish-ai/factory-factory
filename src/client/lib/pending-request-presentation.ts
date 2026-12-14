/**
 * Copy and icons for a session blocked on the user (permission, question or
 * plan approval). Tabs, the thinking footer and the composer share this map so
 * a blocked session reads the same everywhere. The color is always the
 * `attention` status tone; the icon tells the request kinds apart and matches
 * the sidebar's per-workspace icon. Render it with `PendingRequestIcon`.
 */

import { ChatCircleDotsIcon } from '@phosphor-icons/react/dist/csr/ChatCircleDots';
import { ClipboardTextIcon } from '@phosphor-icons/react/dist/csr/ClipboardText';
import { ShieldWarningIcon } from '@phosphor-icons/react/dist/csr/ShieldWarning';
import type { Icon } from '@phosphor-icons/react/dist/lib/types';
import { getStatusToneStyle } from '@/client/lib/status-tones';
import type { PendingRequestType } from '@/shared/pending-request-types';

export interface PendingRequestPresentation {
  icon: Icon;
  /** Short status label for tabs and accessible names. */
  label: string;
  /** One-line explanation for tab tooltips. */
  description: string;
  /** Replaces "Agent is working" while the agent waits. */
  waitingText: string;
  /** Composer placeholder; typed messages queue until the request resolves. */
  composerPlaceholder: string;
}

const PENDING_REQUEST_PRESENTATIONS: Record<PendingRequestType, PendingRequestPresentation> = {
  permission_request: {
    icon: ShieldWarningIcon,
    label: 'Needs approval',
    description: 'Waiting for your permission to continue',
    waitingText: 'Waiting for your approval',
    composerPlaceholder: 'Respond to the request above, or queue a message…',
  },
  user_question: {
    icon: ChatCircleDotsIcon,
    label: 'Needs answer',
    description: 'Waiting for your answer to a question',
    waitingText: 'Waiting for your answer',
    composerPlaceholder: 'Answer the question above, or queue a message…',
  },
  plan_approval: {
    icon: ClipboardTextIcon,
    label: 'Needs plan review',
    description: 'Waiting for you to approve the plan',
    waitingText: 'Waiting for your plan approval',
    composerPlaceholder: 'Approve the plan or keep planning…',
  },
};

/** Unknown kinds and a mix of kinds use the attention tone's own "needs you" icon. */
const GENERIC_PENDING_REQUEST: PendingRequestPresentation = {
  icon: getStatusToneStyle('attention').icon,
  label: 'Needs input',
  description: 'Waiting for your input to continue',
  waitingText: 'Waiting for your input',
  composerPlaceholder: 'Respond to the request above, or queue a message…',
};

function hasPresentation(type: string): type is PendingRequestType {
  return Object.hasOwn(PENDING_REQUEST_PRESENTATIONS, type);
}

export function getPendingRequestPresentation(type: string): PendingRequestPresentation {
  return hasPresentation(type) ? PENDING_REQUEST_PRESENTATIONS[type] : GENERIC_PENDING_REQUEST;
}

/** Groups with requests of more than one kind; presented as the generic request. */
export const MIXED_PENDING_REQUESTS = 'mixed';

/**
 * What a group of workspaces (a board column, a sidebar section) is waiting on
 * the user for: the one request kind they share, `MIXED_PENDING_REQUESTS` when
 * they differ, or null when nothing is pending. A string, so it memoizes.
 */
export function summarizePendingRequests(
  types: Iterable<string | null | undefined>
): string | null {
  let summary: string | null = null;
  for (const type of types) {
    if (!type) {
      continue;
    }
    if (summary !== null && summary !== type) {
      return MIXED_PENDING_REQUESTS;
    }
    summary = type;
  }
  return summary;
}
