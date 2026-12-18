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

// Only the instruction a workspace is created with. A session the user opens later in a child or
// automation workspace (`initial-session-`, `initial-create-`) is the user's own prompt.
const INITIAL_INSTRUCTION_PREFIX = 'initial-workspace-';

/**
 * One segment per queued message, tagged by how it entered the queue. Order matters:
 * the queue knows PR events by their source and mail by its id; anything else was typed by a
 * person, or is a workspace's first instruction, whose true origin the ledger resolves from how
 * the workspace was created.
 */
export function provenanceForQueuedMessage(message: QueuedMessage): PromptSegment {
  if (message.source?.type === 'pr_event') {
    // The queue id repeats for every event of a PR, so the enqueue time makes each one distinct.
    return {
      origin: 'PR_EVENT',
      sourceRef: `${message.id}@${message.timestamp}`,
      text: 'PR update',
    };
  }
  if (isWorkspaceNotificationId(message.id)) {
    return { origin: 'MAIL', sourceRef: message.id, text: 'workspace mail' };
  }
  if (message.id.startsWith(INITIAL_INSTRUCTION_PREFIX)) {
    return { origin: 'INITIAL_INSTRUCTION', sourceRef: message.id, text: message.text };
  }
  return { origin: 'HUMAN', sourceRef: message.id, text: message.text };
}

export function provenanceForQueuedMessages(messages: readonly QueuedMessage[]): PromptProvenance {
  return messages.map(provenanceForQueuedMessage);
}
