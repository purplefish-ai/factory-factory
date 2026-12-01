import { createLogger } from '@/backend/services/logger.service';
import { sessionDomainService } from '@/backend/services/session';
import { type MessageAttachment, MessageState, resolveSelectedModel } from '@/shared/acp-protocol';
import { AttachmentSchema } from '@/shared/websocket';
import {
  buildInitialPromptFromGitHubIssue,
  buildInitialPromptFromLinearIssue,
} from './workspace-init-issue-prompts';

// The initial prompt a new workspace's default session receives, read from its
// creation metadata or built from its issue, and queued before setup finishes.
const logger = createLogger('workspace-init-orchestrator');
const initialAttachmentsSchema = AttachmentSchema.array();

/**
 * Enqueue an auto-generated message through the session queue pipeline.
 * Used for rename instructions and initial prompts during workspace init.
 */
export function enqueueAutoMessage(
  sessionId: string,
  workspaceId: string,
  text: string,
  model: string,
  attachments?: MessageAttachment[]
): void {
  const messageId = `auto-init-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  const queued = {
    id: messageId,
    text,
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
    timestamp: new Date().toISOString(),
    settings: {
      selectedModel: model,
      reasoningEffort: null,
      thinkingEnabled: false,
      planModeEnabled: false,
    },
  };
  const enqueueResult = sessionDomainService.enqueueInitialMessage(sessionId, queued);
  if (!enqueueResult) {
    return;
  }
  if ('error' in enqueueResult) {
    logger.warn('Failed to enqueue auto message for session', {
      workspaceId,
      sessionId,
      error: enqueueResult.error,
    });
  } else {
    sessionDomainService.emitDelta(sessionId, {
      type: 'message_state_changed',
      id: messageId,
      newState: MessageState.ACCEPTED,
      queuePosition: enqueueResult.position,
      userMessage: {
        text: queued.text,
        timestamp: queued.timestamp,
        attachments: queued.attachments,
        settings: {
          ...queued.settings,
          selectedModel: resolveSelectedModel(queued.settings.selectedModel),
          reasoningEffort: queued.settings.reasoningEffort,
        },
      },
    });
  }
}

interface InitialAutoMessageContent {
  text: string;
  attachments?: MessageAttachment[];
}

type WorkspaceStartupModePreset = 'non_interactive' | 'plan';

function readInitialAttachmentsFromMetadata(
  metadata: Record<string, unknown> | null,
  workspaceId: string
): MessageAttachment[] | undefined {
  if (!(metadata && 'initialAttachments' in metadata)) {
    return undefined;
  }

  const parsedAttachments = initialAttachmentsSchema.safeParse(metadata.initialAttachments);
  if (parsedAttachments.success) {
    return parsedAttachments.data;
  }

  logger.warn('Invalid initial attachments in workspace creation metadata', {
    workspaceId,
  });
  return undefined;
}

export function readStartupModePresetFromMetadata(
  metadata: Record<string, unknown> | null,
  workspaceId: string
): WorkspaceStartupModePreset {
  if (!(metadata && 'startupModePreset' in metadata)) {
    return 'non_interactive';
  }

  const startupModePreset = metadata.startupModePreset;
  if (startupModePreset === 'non_interactive' || startupModePreset === 'plan') {
    return startupModePreset;
  }

  logger.warn('Invalid startup mode preset in workspace creation metadata', {
    workspaceId,
  });
  return 'non_interactive';
}

function readInitialPromptFromMetadata(
  metadata: Record<string, unknown> | null,
  workspaceId: string
): { provided: boolean; text: string } {
  if (!(metadata && Object.hasOwn(metadata, 'initialPrompt'))) {
    return { provided: false, text: '' };
  }

  if (typeof metadata.initialPrompt === 'string') {
    // Deliver saved prompts verbatim, including edited and legacy issue prompts.
    return { provided: true, text: metadata.initialPrompt };
  }

  logger.warn('Invalid initial prompt in workspace creation metadata', {
    workspaceId,
  });
  return { provided: false, text: '' };
}

export async function resolveInitialAutoMessageContent(
  workspaceId: string,
  creationMetadata: Record<string, unknown> | null
): Promise<InitialAutoMessageContent | null> {
  const metadataPrompt = readInitialPromptFromMetadata(creationMetadata, workspaceId);
  const metadataAttachments = readInitialAttachmentsFromMetadata(creationMetadata, workspaceId);

  const hasAttachments = metadataAttachments !== undefined && metadataAttachments.length > 0;
  if (metadataPrompt.provided || hasAttachments) {
    // A provided-but-blank prompt means the user cleared it: send nothing rather
    // than enqueueing an empty message the agent adapter would reject (#1689),
    // and don't fall through to rebuilding the issue prompt.
    if (!(metadataPrompt.text.trim() || hasAttachments)) {
      return null;
    }
    return {
      text: metadataPrompt.text,
      ...(hasAttachments ? { attachments: metadataAttachments } : {}),
    };
  }

  const issuePromptText =
    (await buildInitialPromptFromGitHubIssue(workspaceId, logger)) ||
    (await buildInitialPromptFromLinearIssue(workspaceId, logger));
  if (issuePromptText) {
    return { text: issuePromptText };
  }

  return null;
}
