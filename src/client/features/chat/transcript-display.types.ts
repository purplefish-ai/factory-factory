import type { ReactNode } from 'react';
import type { GroupedMessageItem } from '@/lib/chat-protocol';
import type { AcpPlanCollection } from '@/shared/acp-protocol/task-plan';
import type { SessionWorkState } from '@/shared/session-runtime';
import type { WorkspaceInitBanner } from '@/shared/workspace-init';
import type { PromptReview } from './pending-submissions';
import type { AcpPlanState, PendingMessageContent } from './reducer';
export interface TranscriptDisplayProps {
  promptReview?: PromptReview;
  /** Stable session identity for remembered activity disclosures, including while disconnected. */
  sessionId?: string | null;
  /** Workspace ID (enables persisted tool expansion state per workspace) */
  workspaceId?: string;
  messages: GroupedMessageItem[];
  /** Local sends awaiting server confirmation, shown immediately in the transcript. */
  pendingMessages?: ReadonlyMap<string, PendingMessageContent>;
  acpPlan?: AcpPlanState | null;
  acpPlans?: AcpPlanCollection | null;
  running: boolean;
  work?: SessionWorkState;
  /** Present only while connected to this live session. */
  controlSessionId?: string;
  onOpenSubagent?: (subagentId: string) => void;
  onOpenSingleSubagent?: () => void;
  runningSubagentList?: ReactNode;
  runningSubagentIconIndices?: readonly number[];
  subagentTimelineError?: { message: string; onRetry: () => void } | null;
  startingSession: boolean;
  loadingSession: boolean;
  latestThinking?: string | null;
  /** The composer footer owns the live thinking preview. */
  hideThinkingIndicator?: boolean;
  startingLabel?: string;
  /** Set of message IDs that are still queued (not yet dispatched to agent) */
  queuedMessageIds?: Set<string>;
  pendingSteerMessageId?: string;
  /** Callback to remove/cancel a queued message */
  onRemoveQueuedMessage?: (id: string) => void;
  /** Send a queued human message into the active turn. */
  onSteerQueuedMessage?: (id: string) => void;
  resolveWorkspaceFileLink?: (href: string) => string | null;
  onWorkspaceFileLink?: (path: string) => void;
  /** Add a widget's follow-up to the visible chat composer. */
  onDraftFollowup?: (text: string) => void;
  /** Init banner for showing workspace initialization status */
  initBanner?: WorkspaceInitBanner | null;
  onViewSetupOutput?: () => void;
}
