import {
  type SlashCommandCacheState,
  type UpdateUserSettingsInput,
  type UserSettingsRecord,
  userSettingsAccessor,
  type VoiceSettings,
} from '@/backend/services/settings/resources/user-settings.accessor';
import type { Prisma, SessionProvider } from '@prisma-gen/client';

export type { UpdateUserSettingsInput };

class UserSettingsService {
  /**
   * Settings without the slash-command cache or the encrypted Deepgram key;
   * procedures return this to clients.
   */
  get(): Promise<UserSettingsRecord> {
    return userSettingsAccessor.get();
  }

  update(data: UpdateUserSettingsInput): Promise<UserSettingsRecord> {
    return userSettingsAccessor.update(data);
  }

  getTurnLimitMinutes(): Promise<number | null> {
    return userSettingsAccessor.getTurnLimitMinutes();
  }

  getTimeZone(): Promise<string> {
    return userSettingsAccessor.getTimeZone();
  }

  getIdleSessionSuspendMinutes(): Promise<number | null> {
    return userSettingsAccessor.getIdleSessionSuspendMinutes();
  }

  getDefaultSessionProvider(): Promise<SessionProvider> {
    return userSettingsAccessor.getDefaultSessionProvider();
  }

  getWorkspaceOrder(projectId: string): Promise<string[]> {
    return userSettingsAccessor.getWorkspaceOrder(projectId);
  }

  updateWorkspaceOrder(projectId: string, workspaceIds: string[]): Promise<UserSettingsRecord> {
    return userSettingsAccessor.updateWorkspaceOrder(projectId, workspaceIds);
  }

  getSlashCommandCache(): Promise<SlashCommandCacheState> {
    return userSettingsAccessor.getSlashCommandCache();
  }

  /** Voice mode configuration with the encrypted Deepgram key, for backend use only. */
  getVoiceSettings(): Promise<VoiceSettings> {
    return userSettingsAccessor.getVoiceSettings();
  }

  compareAndSetCachedSlashCommands(
    expectedUpdatedAt: Date,
    cachedSlashCommands: Prisma.InputJsonValue
  ): Promise<boolean> {
    return userSettingsAccessor.compareAndSetCachedSlashCommands(
      expectedUpdatedAt,
      cachedSlashCommands
    );
  }
}

export const userSettingsService = new UserSettingsService();
