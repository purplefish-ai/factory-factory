import type { z } from 'zod';
import type { exportedUserSettingsSchema } from '@/shared/schemas/export-data.schema';
import type { Prisma } from '@prisma-gen/client';

type ExportedUserSettings = z.infer<typeof exportedUserSettingsSchema>;

/**
 * Imports the single settings row unless the local one already exists.
 * `acceptNewProjectDirectory` returns the directory to keep, or null to drop one
 * this machine would not accept in Settings (a relative path, a path from another
 * computer outside `FF_PROJECT_ROOT`, the clone folder); the setting then falls
 * back to the built-in folder instead of failing later at project creation.
 */
export async function importUserSettings(
  settings: ExportedUserSettings | null,
  tx: Pick<Prisma.TransactionClient, 'userSettings'>,
  acceptNewProjectDirectory: (directory: string) => string | null
): Promise<{ imported: boolean; skipped: boolean }> {
  if (!settings) {
    return { imported: false, skipped: false };
  }

  const existing = await tx.userSettings.findFirst({ where: { userId: 'default' } });
  if (existing) {
    return { imported: false, skipped: true };
  }

  await tx.userSettings.create({
    data: {
      userId: 'default',
      preferredIde: settings.preferredIde,
      customIdeCommand: settings.customIdeCommand,
      newProjectDirectory:
        settings.newProjectDirectory === null
          ? null
          : acceptNewProjectDirectory(settings.newProjectDirectory),
      playSoundOnComplete: settings.playSoundOnComplete,
      childWorkspacesEnabled: settings.childWorkspacesEnabled,
      ticketDispatchPrompt: settings.ticketDispatchPrompt,
      notificationSoundPath: settings.notificationSoundPath,
      // Ratchet settings
      ratchetEnabled: settings.ratchetEnabled,
      ratchetReplyToPrComments: settings.ratchetReplyToPrComments,
      ratchetReviewTriggerMode: settings.ratchetReviewTriggerMode,
      defaultSessionProvider: settings.defaultSessionProvider,
      defaultClaudeModel: settings.defaultClaudeModel,
      defaultCodexModel: settings.defaultCodexModel,
      defaultClaudeReasoningEffort: settings.defaultClaudeReasoningEffort,
      defaultCodexReasoningEffort: settings.defaultCodexReasoningEffort,
      defaultWorkspacePermissions: settings.defaultWorkspacePermissions,
      turnLimitMinutes: settings.turnLimitMinutes,
      idleSessionSuspendMinutes: settings.idleSessionSuspendMinutes,
      automationPermissions: settings.automationPermissions,
      // Adversarial review settings
      reviewerSessionProvider: settings.reviewerSessionProvider,
      reviewerClaudeModel: settings.reviewerClaudeModel,
      reviewerCodexModel: settings.reviewerCodexModel,
      postReviewToGitHub: settings.postReviewToGitHub,
      maxConcurrentChildReviews: settings.maxConcurrentChildReviews,
      voiceModeEnabled: settings.voiceModeEnabled,
      voiceTtsModel: settings.voiceTtsModel,
      voiceTtsSpeed: settings.voiceTtsSpeed,
      voiceUtteranceEndMs: settings.voiceUtteranceEndMs,
      voiceBargeInSustainedMs: settings.voiceBargeInSustainedMs,
      appearanceColorScheme: settings.appearanceColorScheme,
      appearanceBackgroundColor: settings.appearanceBackgroundColor,
      appearanceForegroundColor: settings.appearanceForegroundColor,
      appearanceFontScale: settings.appearanceFontScale,
      appearanceFontSans: settings.appearanceFontSans,
      appearanceFontMono: settings.appearanceFontMono,
      // Note: workspaceOrder and cachedSlashCommands are intentionally not imported
      // as they are rebuild-able cache data. deepgramApiKeyEncrypted is never
      // exported (secret), so it's left unset here too.
    },
  });

  return { imported: true, skipped: false };
}
