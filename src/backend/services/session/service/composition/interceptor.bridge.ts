import { acpRuntimeManager } from '@/backend/services/session/service/acp';
import { sessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import type {
  AgentContentItem,
  AgentMessage,
  ChatMessage,
  HistoryMessage,
} from '@/shared/acp-protocol';
import { isWorkspaceNotification } from '@/shared/workspace-notifications';
import { sessionService } from './session-services';

/**
 * Session capabilities exposed to backend interceptors.
 * Keeps interceptors decoupled from session lifecycle internals.
 */
export interface SessionInterceptorBridge {
  getSessionConversationHistory(sessionId: string, workingDir: string): HistoryMessage[];
  isSessionRunning(sessionId: string): boolean;
  sendSessionMessage(sessionId: string, message: string): Promise<void>;
}

function extractMessageText(message: AgentMessage): string {
  const content = message.message?.content;
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return content
    .filter((item): item is Extract<AgentContentItem, { type: 'text' }> => item.type === 'text')
    .map((item) => item.text)
    .join('\n')
    .trim();
}

function mapTranscriptEntryToHistory(entry: ChatMessage): HistoryMessage[] {
  if (entry.source === 'user') {
    return entry.text
      ? [
          {
            type: 'user',
            content: entry.text,
            timestamp: entry.timestamp,
          },
        ]
      : [];
  }

  const message = entry.message;
  if (!message || (message.type !== 'assistant' && message.type !== 'user')) {
    return [];
  }

  const content = extractMessageText(message);
  if (!content) {
    return [];
  }

  return [
    {
      type: message.type,
      uuid: entry.id,
      content,
      timestamp: entry.timestamp,
    },
  ];
}

export const sessionInterceptorBridge: SessionInterceptorBridge = {
  getSessionConversationHistory: (sessionId, _workingDir) => {
    // A PR delivery and its replies must not replace the human's last result
    // when the transcript is rehydrated or a summary is still in flight.
    let automated = false;
    return sessionDomainService.getTranscriptSnapshot(sessionId).flatMap((row) => {
      if (row.source === 'user') {
        automated = isWorkspaceNotification(row);
      } else if (row.message?.type === 'pr_update' && !row.message.prDeliveryState) {
        automated = true;
      }
      return automated ? [] : mapTranscriptEntryToHistory(row);
    });
  },
  isSessionRunning: (sessionId) => acpRuntimeManager.isSessionRunning(sessionId),
  sendSessionMessage: (sessionId, message) => sessionService.sendSessionMessage(sessionId, message),
};
