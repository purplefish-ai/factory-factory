import { prisma } from '@/backend/db';
import { normalizeSessionModelForProvider } from '@/backend/lib/session-model';
import { workspaceOrderMapSchema } from '@/shared/schemas/persisted-stores.schema';
import { isValidTimeZone, serverTimeZone } from '@/shared/time-zone';
import type {
  RatchetReviewTriggerMode,
  SessionPermissionPreset,
  SessionProvider,
  UserSettings,
} from '@prisma-gen/client';
import { Prisma } from '@prisma-gen/client';

export interface UpdateUserSettingsInput {
  turnLimitMinutes?: number | null;
  idleSessionSuspendMinutes?: number | null;
  timeZone?: string | null;
  preferredIde?: string;
  customIdeCommand?: string | null;
  newProjectDirectory?: string | null;
  playSoundOnComplete?: boolean;
  childWorkspacesEnabled?: boolean;
  ticketDispatchPrompt?: string | null;
  notificationSoundPath?: string | null;
  // Ratchet settings
  ratchetEnabled?: boolean;
  ratchetReplyToPrComments?: boolean;
  ratchetReviewTriggerMode?: RatchetReviewTriggerMode;
  defaultSessionProvider?: SessionProvider;
  defaultClaudeModel?: string;
  defaultCodexModel?: string;
  defaultClaudeReasoningEffort?: string | null;
  defaultCodexReasoningEffort?: string | null;
  defaultWorkspacePermissions?: SessionPermissionPreset;
  automationPermissions?: SessionPermissionPreset;
  reviewerSessionProvider?: SessionProvider;
  reviewerClaudeModel?: string | null;
  reviewerCodexModel?: string | null;
  postReviewToGitHub?: boolean;
  maxConcurrentChildReviews?: number;
  voiceModeEnabled?: boolean;
  deepgramApiKeyEncrypted?: string | null;
  voiceTtsModel?: string;
  voiceTtsSpeed?: number;
  voiceUtteranceEndMs?: number;
  voiceBargeInSustainedMs?: number;
  appearanceColorScheme?: string;
  appearanceBackgroundColor?: string | null;
  appearanceForegroundColor?: string | null;
  appearanceFontScale?: number;
  appearanceFontSans?: string | null;
  appearanceFontMono?: string | null;
}

// Type for workspace order storage: { [projectId]: workspaceId[] }
export type WorkspaceOrderMap = Record<string, string[]>;

/**
 * Settings reads run on every page load and session start, and procedures
 * return them to the browser. Every settings read leaves out the columns only
 * the backend reads, each of which has its own finder: the slash-command
 * cache, a large provider blob, and the encrypted Deepgram key, a secret.
 */
const BACKEND_ONLY_COLUMNS = { cachedSlashCommands: true, deepgramApiKeyEncrypted: true } as const;

export type UserSettingsRecord = Omit<UserSettings, keyof typeof BACKEND_ONLY_COLUMNS>;

export interface SlashCommandCacheState {
  cachedSlashCommands: Prisma.JsonValue | null;
  updatedAt: Date;
}

const VOICE_SETTINGS_COLUMNS = {
  voiceModeEnabled: true,
  deepgramApiKeyEncrypted: true,
  voiceTtsModel: true,
  voiceTtsSpeed: true,
  voiceUtteranceEndMs: true,
  voiceBargeInSustainedMs: true,
} as const;

/** Voice mode configuration, including the encrypted key; never sent to clients. */
export type VoiceSettings = Pick<UserSettings, keyof typeof VOICE_SETTINGS_COLUMNS>;

const WORKSPACE_ORDER_UPDATE_MAX_ATTEMPTS = 5;

function parseWorkspaceOrderMap(value: Prisma.JsonValue | null): WorkspaceOrderMap {
  const parsed = workspaceOrderMapSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

function normalizeDefaultSessionModels(data: UpdateUserSettingsInput): {
  normalizedClaudeModel: string | undefined;
  normalizedCodexModel: string | undefined;
} {
  const normalizedClaudeModel =
    data.defaultClaudeModel === undefined
      ? undefined
      : normalizeSessionModelForProvider(data.defaultClaudeModel, 'CLAUDE');
  if (data.defaultClaudeModel !== undefined && !normalizedClaudeModel) {
    throw new Error('Invalid default Claude model');
  }

  const normalizedCodexModel =
    data.defaultCodexModel === undefined
      ? undefined
      : normalizeSessionModelForProvider(data.defaultCodexModel, 'CODEX');
  if (data.defaultCodexModel !== undefined && !normalizedCodexModel) {
    throw new Error('Invalid default Codex model');
  }

  return { normalizedClaudeModel, normalizedCodexModel };
}

function normalizeReviewerModels(data: UpdateUserSettingsInput): {
  normalizedReviewerClaudeModel: string | null | undefined;
  normalizedReviewerCodexModel: string | null | undefined;
} {
  const normalizedReviewerClaudeModel =
    data.reviewerClaudeModel === undefined
      ? undefined
      : (normalizeSessionModelForProvider(data.reviewerClaudeModel, 'CLAUDE') ?? null);
  if (
    data.reviewerClaudeModel !== undefined &&
    data.reviewerClaudeModel !== null &&
    normalizedReviewerClaudeModel === null
  ) {
    throw new Error('Invalid reviewer Claude model');
  }

  const normalizedReviewerCodexModel =
    data.reviewerCodexModel === undefined
      ? undefined
      : (normalizeSessionModelForProvider(data.reviewerCodexModel, 'CODEX') ?? null);
  if (
    data.reviewerCodexModel !== undefined &&
    data.reviewerCodexModel !== null &&
    normalizedReviewerCodexModel === null
  ) {
    throw new Error('Invalid reviewer Codex model');
  }

  return { normalizedReviewerClaudeModel, normalizedReviewerCodexModel };
}

function normalizeOptionalEffort(value: string | null | undefined): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

function isUniqueConstraintError(error: unknown): error is Prisma.PrismaClientKnownRequestError {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

class UserSettingsAccessor {
  /**
   * Get user settings for the default user.
   * Creates default settings if they don't exist.
   */
  async get(): Promise<UserSettingsRecord> {
    const existing = await prisma.userSettings.findUnique({
      where: { userId: 'default' },
      omit: BACKEND_ONLY_COLUMNS,
    });
    return existing ?? this.createDefaultSettings();
  }

  private async createDefaultSettings(): Promise<UserSettingsRecord> {
    const userId = 'default';
    try {
      return await prisma.userSettings.create({
        data: { userId },
        omit: BACKEND_ONLY_COLUMNS,
      });
    } catch (error) {
      if (!isUniqueConstraintError(error)) {
        throw error;
      }

      const settings = await prisma.userSettings.findUnique({
        where: { userId },
        omit: BACKEND_ONLY_COLUMNS,
      });

      if (!settings) {
        throw error;
      }

      return settings;
    }
  }

  async getTurnLimitMinutes(): Promise<number | null> {
    const settings = await prisma.userSettings.findUnique({
      where: { userId: 'default' },
      select: { turnLimitMinutes: true },
    });
    return (settings ?? (await this.createDefaultSettings())).turnLimitMinutes;
  }

  /** The user's IANA time zone, or the server's when none is stored or the stored one is invalid. */
  async getTimeZone(): Promise<string> {
    const settings = await prisma.userSettings.findUnique({
      where: { userId: 'default' },
      select: { timeZone: true },
    });
    const stored = settings?.timeZone;
    return stored && isValidTimeZone(stored) ? stored : serverTimeZone();
  }

  async getIdleSessionSuspendMinutes(): Promise<number | null> {
    const settings = await prisma.userSettings.findUnique({
      where: { userId: 'default' },
      select: { idleSessionSuspendMinutes: true },
    });
    return (settings ?? (await this.createDefaultSettings())).idleSessionSuspendMinutes;
  }

  async getDefaultSessionProvider(): Promise<SessionProvider> {
    const settings = await this.get();
    return settings.defaultSessionProvider;
  }

  /**
   * Update user settings for the default user.
   * Uses upsert to avoid race conditions.
   */
  async update(data: UpdateUserSettingsInput): Promise<UserSettingsRecord> {
    const userId = 'default';
    const { normalizedClaudeModel, normalizedCodexModel } = normalizeDefaultSessionModels(data);
    const normalizedClaudeEffort = normalizeOptionalEffort(data.defaultClaudeReasoningEffort);
    const normalizedCodexEffort = normalizeOptionalEffort(data.defaultCodexReasoningEffort);
    const { normalizedReviewerClaudeModel, normalizedReviewerCodexModel } =
      normalizeReviewerModels(data);

    const patch = {
      ...data,
      defaultClaudeModel: normalizedClaudeModel,
      defaultCodexModel: normalizedCodexModel,
      defaultClaudeReasoningEffort: normalizedClaudeEffort,
      defaultCodexReasoningEffort: normalizedCodexEffort,
      reviewerClaudeModel: normalizedReviewerClaudeModel,
      reviewerCodexModel: normalizedReviewerCodexModel,
    };
    return prisma.userSettings.upsert({
      where: { userId },
      update: patch,
      create: { ...patch, userId },
      omit: BACKEND_ONLY_COLUMNS,
    });
  }

  /**
   * Read the slash-command cache with the `updatedAt` its compare-and-set
   * write expects, creating the default settings first if needed.
   */
  async getSlashCommandCache(): Promise<SlashCommandCacheState> {
    const where = { userId: 'default' };
    const select = { cachedSlashCommands: true, updatedAt: true } as const;
    const existing = await prisma.userSettings.findUnique({ where, select });
    if (existing) {
      return existing;
    }
    await this.get();
    return await prisma.userSettings.findUniqueOrThrow({ where, select });
  }

  /**
   * Read the voice mode configuration with the encrypted Deepgram key,
   * creating the default settings first if needed.
   */
  async getVoiceSettings(): Promise<VoiceSettings> {
    const where = { userId: 'default' };
    const select = VOICE_SETTINGS_COLUMNS;
    const existing = await prisma.userSettings.findUnique({ where, select });
    if (existing) {
      return existing;
    }
    await this.get();
    return await prisma.userSettings.findUniqueOrThrow({ where, select });
  }

  async compareAndSetCachedSlashCommands(
    expectedUpdatedAt: Date,
    cachedSlashCommands: Prisma.InputJsonValue
  ): Promise<boolean> {
    const result = await prisma.userSettings.updateMany({
      where: { userId: 'default', updatedAt: expectedUpdatedAt },
      data: { cachedSlashCommands },
    });
    return result.count === 1;
  }

  /**
   * Get the workspace order for a specific project.
   */
  async getWorkspaceOrder(projectId: string): Promise<string[]> {
    const settings = await this.get();
    const orderMap = parseWorkspaceOrderMap(settings.workspaceOrder);
    return orderMap[projectId] ?? [];
  }

  /**
   * Update the workspace order for a specific project.
   */
  async updateWorkspaceOrder(
    projectId: string,
    workspaceIds: string[]
  ): Promise<UserSettingsRecord> {
    const userId = 'default';

    for (let attempt = 0; attempt < WORKSPACE_ORDER_UPDATE_MAX_ATTEMPTS; attempt += 1) {
      const settings = await this.get();
      const orderMap = parseWorkspaceOrderMap(settings.workspaceOrder);
      const nextOrderMap = {
        ...orderMap,
        [projectId]: workspaceIds,
      };

      const result = await prisma.userSettings.updateMany({
        where: {
          userId,
          updatedAt: settings.updatedAt,
        },
        data: {
          workspaceOrder: nextOrderMap,
        },
      });

      if (result.count === 1) {
        return await prisma.userSettings.findUniqueOrThrow({
          where: { userId },
          omit: BACKEND_ONLY_COLUMNS,
        });
      }
    }

    throw new Error(
      `Failed to update workspace order for project ${projectId} after ${WORKSPACE_ORDER_UPDATE_MAX_ATTEMPTS} attempts`
    );
  }
}

export const userSettingsAccessor = new UserSettingsAccessor();
