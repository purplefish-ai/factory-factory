import type { UseChatWebSocketReturn } from '@/client/features/chat';
import type { SubagentSelection } from '@/client/features/subagents';
import type { WorkspaceInitBanner } from '@/shared/workspace-init';
import type { WorkspaceRetryAvailability } from '@/shared/workspace-init-retry';

export type SendChatMessage = UseChatWebSocketReturn['sendMessage'];

/** What the chat takes from the workspace around it. */
export interface ChatWorkspaceView {
  workspaceId: string;
  retryAvailability?: WorkspaceRetryAvailability;
  /** The setup banner to show above the transcript, already filtered for dismissal. */
  initBanner: WorkspaceInitBanner | null;
  /** The workspace banner owns a failed setup script's warning. */
  isScriptFailed: boolean;
  onViewSetupOutput?: () => void;
  resolveFileLink?: (href: string) => string | null;
  onFileLink?: (path: string) => void;
  onOpenSubagent?: (selection: SubagentSelection) => void;
  /** Runs a quick action in a new chat; the composer's menu offers it next to this chat. */
  onRunQuickActionInNewChat?: (name: string, prompt: string) => void;
  newChatUnavailableReason?: string | null;
}
