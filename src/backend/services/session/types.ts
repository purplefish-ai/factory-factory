import type { SessionProvider, SessionStatus, WorkspaceStatus } from '@/shared/core';
import type { PRTarget } from '@/shared/pr-monitoring';

export interface SessionActionTarget {
  sourceHash: string;
  sourceMessageId: string;
}
export interface SessionActionSource extends SessionActionTarget {
  turnId: string;
  prNumbers?: number[];
  prRelated?: boolean;
  replyAt?: string;
  delegatedMerge?: boolean;
}

/** A provider history reservation remains hidden until its first attach commits. */
export const PENDING_PROVIDER_HISTORY_WORKFLOW = 'provider-history-pending';

export interface SessionWorkspaceRecord {
  status: WorkspaceStatus;
  worktreePath: string | null;
  initErrorMessage: string | null;
  archiveIncomplete: boolean;
}

/** Persistence-independent session record exposed by the session capsule. */
export interface AgentSessionRecord {
  id: string;
  workspaceId: string;
  name: string | null;
  workflow: string;
  workspacePrId?: string | null;
  model: string;
  status: SessionStatus;
  provider: SessionProvider;
  codexAccountId?: string | null;
  claudeAccountId?: string | null;
  providerSessionId: string | null;
  providerProjectPath: string | null;
  providerProcessPid: number | null;
  providerMetadata: unknown;
  actionTurnId?: string | null;
  inferredAction?: unknown;
  attentionDismissal?: unknown;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * A session without `providerMetadata` (provider config snapshots), returned by
 * workspace session lists, which are polled and never read it.
 */
export type AgentSessionSummaryRecord = Omit<AgentSessionRecord, 'providerMetadata'>;

export interface AgentSessionRecordWithWorkspace extends AgentSessionRecord {
  workspace: SessionWorkspaceRecord;
}

export interface AcquirePRDedicatedSessionInput extends PRTarget {
  provider?: SessionProvider;
  codexAccountId?: string;
  model?: string;
  maxSessions: number;
  expectedBindingRevision?: number;
  isCurrent?: () => boolean;
}
export type PRDedicatedSessionAcquisition =
  | { outcome: 'created' | 'reused'; session: AgentSessionRecord }
  | { outcome: 'limit_reached' | 'unavailable' };
