import { processAttachmentsAndBuildContent } from '@/backend/services/session/service/attachments/attachment-processing';
import { VOICE_MODE_BREVITY_INSTRUCTION } from '@/backend/services/session/service/voice/voice-mode-instructions';
import type { AgentContentItem, QueuedMessage } from '@/shared/acp-protocol';
import type { PromptProvenance, PromptSegment } from '@/shared/activity-ledger';
import { isWorkspaceNotificationId } from '@/shared/workspace-notifications';

export function buildMessageContent(msg: QueuedMessage): string | AgentContentItem[] {
  const content = processAttachmentsAndBuildContent(msg.text, msg.attachments);
  if (!msg.voiceMode) {
    return content;
  }
  const blocks: AgentContentItem[] =
    typeof content === 'string' ? [{ type: 'text', text: content }] : content;
  return [...blocks, { type: 'text', text: VOICE_MODE_BREVITY_INSTRUCTION }];
}

const INITIAL_INSTRUCTION_PREFIXES = ['initial-workspace-', 'initial-session-', 'initial-create-'];

/**
 * One segment per queued message, tagged by how it entered the queue. Order matters:
 * the queue knows PR events by their source and mail by its id; anything else was typed by a
 * person, or is a workspace's first instruction, whose true origin the ledger resolves from how
 * the workspace was created.
 */
export function provenanceForQueuedMessage(message: QueuedMessage): PromptSegment {
  if (message.source?.type === 'pr_event') {
    return { origin: 'PR_EVENT', sourceRef: message.id, text: 'PR update' };
  }
  if (isWorkspaceNotificationId(message.id)) {
    return { origin: 'MAIL', sourceRef: message.id, text: 'workspace mail' };
  }
  if (INITIAL_INSTRUCTION_PREFIXES.some((prefix) => message.id.startsWith(prefix))) {
    return { origin: 'INITIAL_INSTRUCTION', sourceRef: message.id, text: message.text };
  }
  return { origin: 'HUMAN', sourceRef: message.id, text: message.text };
}

export function provenanceForQueuedMessages(messages: readonly QueuedMessage[]): PromptProvenance {
  return messages.map(provenanceForQueuedMessage);
}
