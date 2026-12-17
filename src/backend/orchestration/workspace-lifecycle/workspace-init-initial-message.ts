import { z } from 'zod';
import { createLogger } from '@/backend/services/logger.service';
import { admitInitial, projectQueue, sessionDomainService } from '@/backend/services/session';
import { workspaceDataService } from '@/backend/services/workspace';
import type { MessageAttachment } from '@/shared/acp-protocol';
import { AttachmentSchema } from '@/shared/websocket';

const logger = createLogger('workspace-init-orchestrator');

const pendingInstruction = z.object({
  initialInstruction: z.object({ state: z.literal('pending') }),
  initialPrompt: z.string().default(''),
  initialAttachments: AttachmentSchema.array().optional(),
});

export function readPendingInstruction(metadata: Record<string, unknown> | null) {
  // Unmarked legacy prompts are provenance only. They may have already run.
  if (!z.object({ state: z.literal('pending') }).safeParse(metadata?.initialInstruction).success) {
    return null;
  }
  const { initialPrompt: text, initialAttachments: attachments } =
    pendingInstruction.parse(metadata);
  return { text, attachments };
}

export async function admitWorkspaceInstruction(
  sessionId: string,
  workspaceId: string,
  text: string,
  model: string,
  planModeEnabled: boolean,
  attachments?: MessageAttachment[]
) {
  const message = {
    id: `initial-workspace-${workspaceId}`,
    text,
    ...(attachments?.length ? { attachments } : {}),
    timestamp: new Date().toISOString(),
    settings: {
      selectedModel: model,
      reasoningEffort: null,
      thinkingEnabled: false,
      planModeEnabled,
    },
  };
  await workspaceDataService.bindInitialInstruction(workspaceId, sessionId, (tx) =>
    admitInitial(tx, { sessionId, workspaceId, message })
  );
  await projectQueue(sessionId, sessionDomainService);
}

type WorkspaceStartupModePreset = 'non_interactive' | 'plan';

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
