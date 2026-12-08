export type AcpProvider = 'CLAUDE' | 'CODEX';

export type PermissionPreset = 'STRICT' | 'RELAXED' | 'YOLO';

/** An opaque server-resolved profile; ACP owns no account lookup or admission policy. */
export interface AcpCodexAccountContext {
  accountId: string;
  homeDir: string;
  sessionsDir: string;
  env: NodeJS.ProcessEnv;
}

type AcpClaudeAccountContext = { env: NodeJS.ProcessEnv } & (
  | { accountId: null }
  | {
      accountId: string;
      email?: string | null;
      recheckIdentity: () => Promise<void>;
    }
);

export interface AcpMcpServerConfig {
  /** Human-readable name for the MCP server (required by ACP SDK) */
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

export type WorkspaceMcpGrant = {
  token: string;
  environment: Record<string, string>;
  revoke: () => void;
};

export interface AcpClientOptions {
  /** Captured caller authority, checked again after creation serialization. */
  assertCurrent?: () => Promise<void>;
  assertCurrentSync?: () => void;
  /** Initialize may overlap hydration; provider load/new must wait for this owner barrier. */
  beforeSessionCreation?: () => Promise<void>;
  provider: AcpProvider;
  /** Trusted session owner policy; never accepted from a public transport. */
  ownedProcessGroup?: boolean;
  eventLifecycleGeneration?: number;
  /** Server-resolved immutable profile; never accepted directly from clients. */
  codexAccountContext?: AcpCodexAccountContext;
  /** Server-resolved Claude profile environment. */
  claudeAccountContext?: AcpClaudeAccountContext;
  /** Whether the adapter is serving an active turn or read-only history browsing. */
  purpose?: 'active' | 'browse';
  /** Lifecycle setup must finish before this incarnation accepts prompts. */
  deferPromptReadiness?: boolean;
  workingDir: string;
  /** Optional test hook to override the ACP adapter binary path. */
  adapterBinaryPath?: string;
  model?: string;
  /** User-configured permission preset for this session (STRICT/RELAXED/YOLO). */
  permissionPreset?: PermissionPreset;
  sessionId: string; // FF database session ID for logging
  /** Stored provider session ID for session resume via loadSession */
  resumeProviderSessionId?: string;
  resumePolicy?: 'allow_fallback' | 'require_existing';
  /** MCP servers to register with the agent session */
  mcpServers?: AcpMcpServerConfig[];
  /** Trusted, incarnation-scoped factory for the workspace MCP process. */
  prepareWorkspaceMcpGrant?: (incarnationId: string) => Promise<WorkspaceMcpGrant | null>;
}

export interface AcpSessionState {
  providerSessionId: string;
  agentCapabilities: Record<string, unknown>;
  isPromptInFlight: boolean;
}
