import type {
  CodexHookRun,
  ShellRepositoryContext,
} from '@/shared/acp-protocol/runtime-observation';
import type {
  RequestPermissionRequest,
  SessionNotification,
} from '@/shared/acp-protocol/sdk-types';
import type { SubagentsChangedParams } from '@/shared/acp-protocol/subagents';
import type { ResolveAcpElicitationResponse } from './acp-elicitation';
import type { SubagentToolUpdate } from './acp-native-session-tracker';
import type { AcpPermissionBridge } from './acp-permission-bridge';
import type { AcpSessionCreationOutcome } from './acp-session-creation-outcome';
export type { AcpSessionCreationOutcome } from './acp-session-creation-outcome';

export type AcpRuntimePurpose = 'active' | 'browse';

export type AcpRuntimeExitEvent = Readonly<{
  sessionId: string;
  exitCode: number | null;
  incarnationId: string;
  purpose: AcpRuntimePurpose;
  managed: boolean;
}>;

export type AcpRuntimeErrorEvent = Readonly<{
  sessionId: string;
  error: Error;
  incarnationId: string;
  purpose: AcpRuntimePurpose;
}>;

export type AcpProviderIdentityEvent = Readonly<{
  sessionId: string;
  providerSessionId: string;
  provider: 'CLAUDE' | 'CODEX';
  incarnationId: string;
  outcome: Extract<AcpSessionCreationOutcome, { kind: 'resume_fallback' }>;
  configOptions: import('@/shared/acp-protocol/sdk-types').SessionConfigOption[];
  /** Checked again after every asynchronous preparation, before durable reconciliation. */
  assertCurrent(): void;
}>;

/** Internal source capability for config observations from an installed pending candidate. */
export type AcpConfigObservationSource = Readonly<{
  handle: import('./acp-process-handle').AcpProcessHandle;
  isCurrent(): boolean;
}>;

export type AcpRuntimeEventHandlers = {
  /** Emitted only for this caller's newly installed candidate, never a reused runtime. */
  onRuntimeCreated?: (handle: import('./acp-process-handle').AcpProcessHandle) => void;
  onProviderIdentityRollover?: (event: AcpProviderIdentityEvent) => Promise<void>;
  onSessionId?: (sessionId: string, providerSessionId: string) => Promise<void>;
  onRuntimeExit?: (event: AcpRuntimeExitEvent) => Promise<void>;
  onRuntimeError?: (event: AcpRuntimeErrorEvent) => Promise<void> | void;
  onAcpEvent?: (
    sessionId: string,
    event: AcpRuntimeEvent,
    configSource?: AcpConfigObservationSource
  ) => void;
  /** Consume hydrated replay before startup buffering, preserving owner bookkeeping. */
  consumeReplayEvent?: (sessionId: string, event: AcpRuntimeEvent) => boolean;
  onAcpLog?: (sessionId: string, payload: Record<string, unknown>) => void;
  /** Permission bridge to inject into AcpClientHandler for suspending requestPermission */
  permissionBridge?: AcpPermissionBridge;
};

export type AcpSessionUpdateEvent = {
  type: 'acp_session_update';
  update: SessionNotification['update'];
  /** ACP wire identity used to fence updates that may arrive before session creation completes. */
  acpSessionId?: string;
  /** Set by the runtime on receipt so it survives startup buffering. */
  isHistoryReplay?: true;
};

export type AcpPermissionRequestEvent = {
  type: 'acp_permission_request';
  /** Set only by the client-side elicitation bridge, never by tool arguments. */
  elicitation?: 'form' | 'url';
  resolveElicitationResponse?: ResolveAcpElicitationResponse;
  requestId: string;
  params: RequestPermissionRequest;
};

export type AcpSubagentsChangedEvent = {
  type: 'acp_subagents_changed';
  subagentId: string;
  change: SubagentsChangedParams['change'];
};

/** A native sub-agent's tool call; never rendered in the parent transcript. */
export type AcpSubagentToolUpdateEvent = {
  type: 'acp_subagent_tool_update';
  subagentId: string;
  update: SubagentToolUpdate;
  /** Live Claude wire observation, captured before startup can buffer the update. */
  prCreateObservation?: { timestamp: Date; launchContext: ShellRepositoryContext };
};

export type AcpTaskStatusChangedEvent = {
  type: 'acp_task_status_changed';
  active: boolean;
};

export type AcpRuntimeEvent =
  | AcpSessionUpdateEvent
  | AcpPermissionRequestEvent
  | AcpSubagentsChangedEvent
  | AcpSubagentToolUpdateEvent
  | AcpTaskStatusChangedEvent
  | {
      type: 'acp_hook_run';
      run: CodexHookRun;
    };

export function isConversationActivity(event: AcpRuntimeEvent): boolean {
  if (event.type === 'acp_session_update') {
    const { update } = event;
    if (update.sessionUpdate === 'session_message') {
      return (
        update.content?.some((block) => block.type !== 'text' || block.text.length > 0) ?? false
      );
    }
    if (update.sessionUpdate === 'session_message_chunk') {
      return update.content.type !== 'text' || update.content.text.length > 0;
    }
    return [
      'user_message_chunk',
      'agent_message_chunk',
      'agent_thought_chunk',
      'tool_call',
      'tool_call_update',
      'plan',
    ].includes(event.update.sessionUpdate);
  }
  return (
    (event.type === 'acp_task_status_changed' && event.active) ||
    event.type === 'acp_subagents_changed' ||
    event.type === 'acp_subagent_tool_update'
  );
}
