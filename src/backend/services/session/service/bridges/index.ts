/**
 * Bridge interfaces for session domain cross-domain dependencies.
 * These are injected by the orchestration layer at startup. Direct imports of
 * other capsules go through their barrels and must be declared in the
 * session entry of `registry.ts`; bridges cover callbacks that would otherwise
 * create a dependency cycle.
 */

/** Workspace activity callbacks needed by session domain */
export interface SessionWorkspaceBridge {
  markSessionRunning(workspaceId: string, sessionId: string): number;
  markSessionIdle(workspaceId: string, sessionId: string, generation?: number): void;
  on(
    event: 'request_notification',
    handler: (data: {
      workspaceId: string;
      workspaceName: string;
      sessionCount: number;
      finishedAt: Date;
    }) => void
  ): void;
}

/** Workspace callbacks needed by session lifecycle service */
export interface SessionLifecycleWorkspaceBridge {
  markSessionRunning(workspaceId: string, sessionId: string): number;
  markSessionIdle(workspaceId: string, sessionId: string, generation?: number): void;
  resetPRDiscoveryBackoff(workspaceId: string): Promise<boolean>;
}

/**
 * Restores transcript rows stored outside the capsule (the sandbox widget
 * prototype's sidecar) into the session store before a transcript is archived.
 * Rows go through `upsertLifecycleMessage`, so they keep their transcript order.
 */
export interface SessionArchiveTranscriptBridge {
  hydrate(sessionId: string): Promise<void>;
}

/** Captured caller currentness carried through session configuration and provider effects. */
export interface SessionCallerGuard {
  check: () => Promise<void>;
  /** Present only when the caller also owns a synchronous local authority fence. */
  assertCurrent?: () => void;
  /** Called synchronously at the ACP provider send boundary, after all checks. */
  onBeforePromptSend?: () => void;
}

/** Queued message dispatch callback needed by session lifecycle service */
export interface SessionLifecycleMessageQueueBridge {
  tryDispatchNextMessage(
    sessionId: string,
    options?: { guard?: SessionCallerGuard }
  ): Promise<void>;
}

/** Workspace init policy callback needed by session domain */
export interface SessionInitPolicyBridge {
  getWorkspaceInitPolicy(input: SessionInitPolicyInput): SessionInitPolicyResult;
}

/** Locally-defined input type for workspace init policy (avoids cross-domain dep) */
export interface SessionInitPolicyInput {
  status: string;
  worktreePath?: string | null;
  archiveIncomplete?: boolean;
  initErrorMessage?: string | null;
}

/** Locally-defined result type for workspace init policy (avoids cross-domain dep) */
export interface SessionInitPolicyResult {
  dispatchPolicy: 'allowed' | 'blocked' | 'manual_resume';
}
