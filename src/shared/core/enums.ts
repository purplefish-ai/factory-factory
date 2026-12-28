export const WorkspaceStatus = {
  NEW: 'NEW',
  PROVISIONING: 'PROVISIONING',
  READY: 'READY',
  FAILED: 'FAILED',
  ARCHIVING: 'ARCHIVING',
  ARCHIVED: 'ARCHIVED',
} as const;
export type WorkspaceStatus = (typeof WorkspaceStatus)[keyof typeof WorkspaceStatus];

export const SessionStatus = {
  IDLE: 'IDLE',
  RUNNING: 'RUNNING',
  PAUSED: 'PAUSED',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
} as const;
export type SessionStatus = (typeof SessionStatus)[keyof typeof SessionStatus];

export const SessionLifecycleEventKind = {
  TURN_INTERRUPTED: 'TURN_INTERRUPTED',
  SESSION_STOPPED: 'SESSION_STOPPED',
} as const;
export type SessionLifecycleEventKind =
  (typeof SessionLifecycleEventKind)[keyof typeof SessionLifecycleEventKind];

export const SessionLifecycleEventReason = {
  PROMPT_TIMEOUT: 'PROMPT_TIMEOUT',
  PROVIDER_ERROR: 'PROVIDER_ERROR',
  USER_STOP: 'USER_STOP',
  SESSION_CLOSED: 'SESSION_CLOSED',
  WORKSPACE_ARCHIVED: 'WORKSPACE_ARCHIVED',
  UNEXPECTED_EXIT: 'UNEXPECTED_EXIT',
  SYSTEM_STOP: 'SYSTEM_STOP',
  VOICE_INTERRUPT: 'VOICE_INTERRUPT',
} as const;
export type SessionLifecycleEventReason =
  (typeof SessionLifecycleEventReason)[keyof typeof SessionLifecycleEventReason];

export const SessionProvider = {
  CLAUDE: 'CLAUDE',
  CODEX: 'CODEX',
} as const;
export type SessionProvider = (typeof SessionProvider)[keyof typeof SessionProvider];

export const SessionPermissionPreset = {
  STRICT: 'STRICT',
  RELAXED: 'RELAXED',
  YOLO: 'YOLO',
} as const;
export type SessionPermissionPreset =
  (typeof SessionPermissionPreset)[keyof typeof SessionPermissionPreset];

export const WorkspaceProviderSelection = {
  WORKSPACE_DEFAULT: 'WORKSPACE_DEFAULT',
  CLAUDE: 'CLAUDE',
  CODEX: 'CODEX',
} as const;
export type WorkspaceProviderSelection =
  (typeof WorkspaceProviderSelection)[keyof typeof WorkspaceProviderSelection];

export const PRState = {
  NONE: 'NONE',
  DRAFT: 'DRAFT',
  OPEN: 'OPEN',
  CHANGES_REQUESTED: 'CHANGES_REQUESTED',
  APPROVED: 'APPROVED',
  MERGED: 'MERGED',
  CLOSED: 'CLOSED',
} as const;
export type PRState = (typeof PRState)[keyof typeof PRState];

export const CIStatus = {
  UNKNOWN: 'UNKNOWN',
  PENDING: 'PENDING',
  SUCCESS: 'SUCCESS',
  FAILURE: 'FAILURE',
} as const;
export type CIStatus = (typeof CIStatus)[keyof typeof CIStatus];

export const KanbanColumn = {
  WORKING: 'WORKING',
  WAITING: 'WAITING',
  DONE: 'DONE',
} as const;
export type KanbanColumn = (typeof KanbanColumn)[keyof typeof KanbanColumn];

export const RatchetState = {
  IDLE: 'IDLE',
  CI_RUNNING: 'CI_RUNNING',
  CI_FAILED: 'CI_FAILED',
  MERGE_CONFLICT: 'MERGE_CONFLICT',
  REVIEW_PENDING: 'REVIEW_PENDING',
  READY: 'READY',
  MERGED: 'MERGED',
} as const;
export type RatchetState = (typeof RatchetState)[keyof typeof RatchetState];

export const RatchetReviewTriggerMode = {
  CHANGES_REQUESTED: 'CHANGES_REQUESTED',
  ALL_REVIEW_FEEDBACK: 'ALL_REVIEW_FEEDBACK',
} as const;
export type RatchetReviewTriggerMode =
  (typeof RatchetReviewTriggerMode)[keyof typeof RatchetReviewTriggerMode];

export const WorkspaceCreationSource = {
  MANUAL: 'MANUAL',
  RESUME_BRANCH: 'RESUME_BRANCH',
  GITHUB_ISSUE: 'GITHUB_ISSUE',
  LINEAR_ISSUE: 'LINEAR_ISSUE',
  PERIODIC_TASK: 'PERIODIC_TASK',
  EVENT_AGENT: 'EVENT_AGENT',
  CHILD_WORKSPACE: 'CHILD_WORKSPACE',
} as const;
export type WorkspaceCreationSource =
  (typeof WorkspaceCreationSource)[keyof typeof WorkspaceCreationSource];

export const IssueProvider = {
  GITHUB: 'GITHUB',
  LINEAR: 'LINEAR',
} as const;
export type IssueProvider = (typeof IssueProvider)[keyof typeof IssueProvider];

export const ProjectKind = {
  CODE: 'CODE',
  CHIEF_OF_STAFF: 'CHIEF_OF_STAFF',
} as const;
export type ProjectKind = (typeof ProjectKind)[keyof typeof ProjectKind];

export const RunScriptStatus = {
  IDLE: 'IDLE',
  STARTING: 'STARTING',
  RUNNING: 'RUNNING',
  STOPPING: 'STOPPING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
} as const;
export type RunScriptStatus = (typeof RunScriptStatus)[keyof typeof RunScriptStatus];

export const PeriodicTaskCadence = {
  EVERY_MINUTE: 'EVERY_MINUTE',
  EVERY_FIVE_MINUTES: 'EVERY_FIVE_MINUTES',
  DAILY: 'DAILY',
  WEEKLY: 'WEEKLY',
  MONTHLY: 'MONTHLY',
} as const;
export type PeriodicTaskCadence = (typeof PeriodicTaskCadence)[keyof typeof PeriodicTaskCadence];

export const PeriodicTaskExecutionStatus = {
  RUNNING: 'RUNNING',
  PR_CREATED: 'PR_CREATED',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  SKIPPED: 'SKIPPED',
} as const;
export type PeriodicTaskExecutionStatus =
  (typeof PeriodicTaskExecutionStatus)[keyof typeof PeriodicTaskExecutionStatus];

export const CodexAccountKind = { NATIVE_DEFAULT: 'NATIVE_DEFAULT', MANAGED: 'MANAGED' } as const;
export type CodexAccountKind = (typeof CodexAccountKind)[keyof typeof CodexAccountKind];

export const AgentConnectionProvider = { SLACK: 'SLACK', GITHUB: 'GITHUB' } as const;
export type AgentConnectionProvider =
  (typeof AgentConnectionProvider)[keyof typeof AgentConnectionProvider];

export const AgentTriggerType = {
  SCHEDULE: 'SCHEDULE',
  SLACK_MESSAGE: 'SLACK_MESSAGE',
  SLACK_REACTION: 'SLACK_REACTION',
  GITHUB_ISSUE: 'GITHUB_ISSUE',
} as const;
export type AgentTriggerType = (typeof AgentTriggerType)[keyof typeof AgentTriggerType];

export const AgentRunStatus = {
  QUEUED: 'QUEUED',
  RUNNING: 'RUNNING',
  COMPLETED: 'COMPLETED',
  PR_CREATED: 'PR_CREATED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
} as const;
export type AgentRunStatus = (typeof AgentRunStatus)[keyof typeof AgentRunStatus];

export const AgentActivationState = {
  PAUSED: 'PAUSED',
  STARTING: 'STARTING',
  ACTIVE: 'ACTIVE',
} as const;
export type AgentActivationState = (typeof AgentActivationState)[keyof typeof AgentActivationState];

export const AgentBatchStatus = {
  COLLECTING: 'COLLECTING',
  SEALED: 'SEALED',
  SETTLED: 'SETTLED', // Internal marker for sealed work that no longer needs a worker.
  CANCELLED: 'CANCELLED',
} as const;
export type AgentBatchStatus = (typeof AgentBatchStatus)[keyof typeof AgentBatchStatus];

export const AgentBatchCloseReason = {
  QUIET: 'QUIET',
  MAXIMUM: 'MAXIMUM',
  SIZE: 'SIZE',
  CANCELLED: 'CANCELLED',
} as const;
export type AgentBatchCloseReason =
  (typeof AgentBatchCloseReason)[keyof typeof AgentBatchCloseReason];

export const AgentBatchRole = {
  TRIGGER: 'TRIGGER',
  CONTINUATION: 'CONTINUATION',
} as const;
export type AgentBatchRole = (typeof AgentBatchRole)[keyof typeof AgentBatchRole];

export const AgentEvaluationStatus = {
  MATCHED: 'MATCHED',
  SKIPPED: 'SKIPPED',
  ERROR: 'ERROR',
} as const;
export type AgentEvaluationStatus =
  (typeof AgentEvaluationStatus)[keyof typeof AgentEvaluationStatus];

export const AgentLaunchPhase = {
  RESERVED: 'RESERVED',
  PROVISIONING: 'PROVISIONING',
  READY: 'READY',
  DISPATCHING: 'DISPATCHING',
  ACTIVE: 'ACTIVE',
  NEEDS_ATTENTION: 'NEEDS_ATTENTION',
  FINISHED: 'FINISHED',
} as const;
export type AgentLaunchPhase = (typeof AgentLaunchPhase)[keyof typeof AgentLaunchPhase];

export const AgentDeliveryState = {
  PENDING: 'PENDING',
  SENDING: 'SENDING',
  ACCEPTED: 'ACCEPTED',
  FINISHED: 'FINISHED',
  AMBIGUOUS: 'AMBIGUOUS',
} as const;
export type AgentDeliveryState = (typeof AgentDeliveryState)[keyof typeof AgentDeliveryState];
