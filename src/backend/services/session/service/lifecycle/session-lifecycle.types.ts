import type { AcpClientOptions } from '@/backend/services/session/service/acp';

export type SessionStartupLease = Readonly<{
  sessionId: string;
  generation: number;
}>;

export interface SessionAcpEnvironmentPort {
  getBackendPort(): number;
  getMcpServers(context: {
    workspaceId: string;
    parentWorkspaceId: string | null;
    /** The session's workflow; tools that only a chatting user may use are gated on it. */
    workflow?: string | null;
  }): AcpClientOptions['mcpServers'];
}
