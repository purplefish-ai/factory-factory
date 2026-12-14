import { WORKSPACE_METADATA_INSTRUCTIONS } from '@/backend/prompts/workspace-metadata';
import { configService } from '@/backend/services/config.service';
import { runDisposableInference } from '@/backend/services/session/service/inference/disposable-inference';
import {
  type WorkspaceMetadataResult,
  WorkspaceMetadataResultSchema,
} from '@/shared/workspace-conversation-summary';

export interface WorkspaceMetadataGenerationInput {
  provider: 'CODEX' | 'CLAUDE';
  codexAccountId?: string | null;
  claudeAccountId?: string | null;
  input: unknown;
}

/** Disposable metadata inference: no working-session mutation, tools, or repository context. */
export function generateWorkspaceMetadata(
  input: WorkspaceMetadataGenerationInput,
  signal: AbortSignal
): Promise<WorkspaceMetadataResult> {
  const settings = configService.getWorkspaceMetadataConfig();
  return runDisposableInference(
    {
      label: 'Workspace metadata',
      provider: input.provider,
      codexAccountId: input.codexAccountId,
      ...(input.claudeAccountId ? { claudeAccountId: input.claudeAccountId } : {}),
      model: input.provider === 'CLAUDE' ? settings.claudeModel : settings.codexModel,
      instructions: WORKSPACE_METADATA_INSTRUCTIONS,
      prompt: JSON.stringify(input.input),
      // Strict structured inference requires every property, including nullable
      // actions. Older stored metadata can still omit the field entirely.
      schema: WorkspaceMetadataResultSchema.required({ action: true }),
      timeoutMs: 45_000,
    },
    signal
  );
}
