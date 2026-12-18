/**
 * UserSettings tRPC Router
 *
 * Provides operations for managing user settings (IDE preferences, etc).
 */

import { z } from 'zod';
import type { ApplicationServices } from '@/backend/app-context';
import { ApplicationError } from '@/backend/lib/application-error';
import { type ExecResult, execCommand } from '@/backend/lib/shell';
import {
  colorSchemeIdSchema,
  fontFamilySchema,
  fontScaleSchema,
  hexColorSchema,
} from '@/shared/appearance';
import { idleSessionSuspendMinutesSchema } from '@/shared/idle-session-suspension';
import { timeZoneSchema } from '@/shared/time-zone';
import { turnLimitMinutesSchema } from '@/shared/turn-limit';
import {
  RatchetReviewTriggerMode,
  SessionPermissionPreset,
  SessionProvider,
} from '@prisma-gen/client';
import { assertTrustedLocalContext, publicProcedure, router, trustedLocalProcedure } from './trpc';

const providerModelOptionSchema = z.object({
  value: z.string(),
  label: z.string(),
  description: z.string().nullable().optional(),
});

const providerEffortOptionSchema = z.object({
  value: z.string(),
  label: z.string(),
  description: z.string().nullable().optional(),
});

type ProviderOptions = {
  models: z.infer<typeof providerModelOptionSchema>[];
  efforts: z.infer<typeof providerEffortOptionSchema>[];
  source: 'cli' | 'fallback';
  error?: string;
};

const CLAUDE_FALLBACK_OPTIONS: ProviderOptions = {
  source: 'fallback',
  models: [
    { value: 'sonnet', label: 'Sonnet' },
    { value: 'opus', label: 'Opus' },
    { value: 'haiku', label: 'Haiku' },
    { value: 'fable', label: 'Fable' },
  ],
  efforts: [
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
  ],
};

function formatEffortLabel(value: string): string {
  return value
    .split(/[-_]/)
    .filter((part) => part.length > 0)
    .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1))
    .join(' ');
}

async function getClaudeProviderOptions(
  claudeModelCatalogService: ApplicationServices['claudeModelCatalogService'],
  accountId?: string
): Promise<ProviderOptions> {
  try {
    const catalog = await (accountId === undefined
      ? claudeModelCatalogService.getModels()
      : claudeModelCatalogService.getModels(accountId));
    return {
      source: 'cli',
      models: catalog.map((model) => ({
        value: model.id,
        label: model.displayName,
        description: model.description,
      })),
      efforts: CLAUDE_FALLBACK_OPTIONS.efforts,
    };
  } catch (error) {
    return {
      ...CLAUDE_FALLBACK_OPTIONS,
      ...(accountId === undefined ? {} : { models: [], efforts: [] }),
      error:
        accountId === undefined
          ? error instanceof Error
            ? error.message
            : String(error)
          : error instanceof ApplicationError
            ? error.message
            : 'Could not discover Claude models.',
    };
  }
}

async function getClaudeAutoProviderOptions(
  services: ApplicationServices
): Promise<ProviderOptions> {
  const ids = await services.claudeAccountService.getEnabledProfileIds();
  if (!ids.length) {
    return getClaudeProviderOptions(services.claudeModelCatalogService);
  }
  // Cold catalog reads verify the profile. Cached display options never authorize a launch.
  const observations = await Promise.all(
    ids.map((id) => getClaudeProviderOptions(services.claudeModelCatalogService, id))
  );
  const models = new Map<string, ProviderOptions['models'][number]>();
  for (const observation of observations) {
    for (const model of observation.models) {
      models.set(model.value, model);
    }
  }
  return models.size
    ? { source: 'cli', models: [...models.values()], efforts: CLAUDE_FALLBACK_OPTIONS.efforts }
    : {
        source: 'fallback',
        models: [],
        efforts: [],
        error:
          observations.find((observation) => observation.error)?.error ??
          'Could not discover models from Claude profiles.',
      };
}

async function getCodexProviderOptions(
  codexModelCatalogService: ApplicationServices['codexModelCatalogService'],
  codexAccountId?: string
): Promise<ProviderOptions> {
  try {
    const catalog = await (codexAccountId === undefined
      ? codexModelCatalogService.getModels()
      : codexModelCatalogService.getModels(codexAccountId));
    const effortsByValue = new Map<string, string | null>();
    for (const model of catalog) {
      for (const effort of model.supportedReasoningEfforts ?? []) {
        if (!effortsByValue.has(effort.reasoningEffort)) {
          effortsByValue.set(effort.reasoningEffort, effort.description ?? null);
        }
      }
    }

    return {
      source: 'cli',
      models: catalog.map((model) => ({
        value: model.id,
        label: model.displayName || model.id,
        description: model.description ?? null,
      })),
      efforts: Array.from(effortsByValue.entries()).map(([value, description]) => ({
        value,
        label: formatEffortLabel(value),
        ...(description ? { description } : {}),
      })),
    };
  } catch (error) {
    return unavailableCodexOptions(error, codexAccountId);
  }
}

function unavailableCodexOptions(error: unknown, codexAccountId?: string): ProviderOptions {
  if (codexAccountId !== undefined) {
    return {
      source: 'fallback',
      error: error instanceof Error ? error.message : String(error),
      models: [],
      efforts: [],
    };
  }
  return {
    source: 'fallback',
    error: error instanceof Error ? error.message : String(error),
    models: [
      { value: 'default', label: 'Default' },
      { value: 'gpt-5-codex', label: 'GPT-5 Codex' },
    ],
    efforts: [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
    ],
  };
}

const MAX_COMMAND_FAILURE_STDERR_CHARS = 500;

export const userSettingsRouter = router({
  /**
   * Get user settings
   */
  get: publicProcedure.query(async ({ ctx }) => {
    return await ctx.appContext.services.userSettingsQueryService.get();
  }),

  getProviderOptions: publicProcedure
    .input(
      z
        .object({
          codexAccountId: z.string().trim().min(1).optional(),
          claudeAccountId: z.string().trim().min(1).optional(),
          claudeAuto: z.literal(true).optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      if (input?.claudeAccountId !== undefined || input?.claudeAuto) {
        assertTrustedLocalContext(ctx);
      }
      const [claude, codex] = await Promise.all([
        input?.claudeAuto && input.claudeAccountId === undefined
          ? getClaudeAutoProviderOptions(ctx.appContext.services)
          : getClaudeProviderOptions(
              ctx.appContext.services.claudeModelCatalogService,
              input?.claudeAccountId
            ),
        getCodexProviderOptions(
          ctx.appContext.services.codexModelCatalogService,
          input?.codexAccountId
        ),
      ]);
      return {
        CLAUDE: claude,
        CODEX: codex,
      };
    }),

  /**
   * Update user settings
   */
  update: trustedLocalProcedure
    .input(
      z.object({
        turnLimitMinutes: turnLimitMinutesSchema.optional(),
        idleSessionSuspendMinutes: idleSessionSuspendMinutesSchema.optional(),
        // IANA zone for grouping activity by local day; null falls back to the server's zone.
        timeZone: timeZoneSchema.optional(),
        preferredIde: z.enum(['cursor', 'vscode', 'custom']).optional(),
        customIdeCommand: z
          .string()
          .min(1, 'Command cannot be empty')
          .refine(
            (cmd) => cmd.includes('{workspace}'),
            'Command must include {workspace} placeholder'
          )
          .refine(
            (cmd) => !/[;&|`$()[\]]/.test(cmd),
            'Command contains invalid shell metacharacters'
          )
          .nullable()
          .optional(),
        // Parent directory for projects created in the app; null restores the built-in default.
        newProjectDirectory: z.string().trim().min(1).max(1024).nullable().optional(),
        playSoundOnComplete: z.boolean().optional(),
        childWorkspacesEnabled: z.boolean().optional(),
        ticketDispatchPrompt: z.string().trim().min(1).max(20_000).nullable().optional(),
        notificationSoundPath: z.string().nullable().optional(),
        // Ratchet settings
        ratchetEnabled: z.boolean().optional(),
        ratchetReplyToPrComments: z.boolean().optional(),
        ratchetReviewTriggerMode: z.nativeEnum(RatchetReviewTriggerMode).optional(),
        // Session provider defaults
        defaultSessionProvider: z.nativeEnum(SessionProvider).optional(),
        defaultClaudeModel: z.string().trim().min(1, 'Claude model cannot be empty').optional(),
        defaultCodexModel: z.string().trim().min(1, 'Codex model cannot be empty').optional(),
        defaultClaudeReasoningEffort: z.string().trim().min(1).nullable().optional(),
        defaultCodexReasoningEffort: z.string().trim().min(1).nullable().optional(),
        // Permission preset defaults
        defaultWorkspacePermissions: z.nativeEnum(SessionPermissionPreset).optional(),
        automationPermissions: z.nativeEnum(SessionPermissionPreset).optional(),
        // Adversarial review settings
        reviewerSessionProvider: z.nativeEnum(SessionProvider).optional(),
        reviewerClaudeModel: z.string().trim().min(1).nullable().optional(),
        reviewerCodexModel: z.string().trim().min(1).nullable().optional(),
        postReviewToGitHub: z.boolean().optional(),
        maxConcurrentChildReviews: z.number().int().min(1).max(10).optional(),
        // Appearance
        appearanceColorScheme: colorSchemeIdSchema.optional(),
        appearanceBackgroundColor: hexColorSchema.nullable().optional(),
        appearanceForegroundColor: hexColorSchema.nullable().optional(),
        appearanceFontScale: fontScaleSchema.optional(),
        appearanceFontSans: fontFamilySchema.nullable().optional(),
        appearanceFontMono: fontFamilySchema.nullable().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Additional validation: if preferredIde is custom, customIdeCommand must be provided
      if (input.preferredIde === 'custom' && !input.customIdeCommand) {
        throw new Error('Custom IDE command is required when using custom IDE');
      }
      const { newProjectDirectory, ...rest } = input;
      return await ctx.appContext.services.userSettingsQueryService.update({
        ...rest,
        // Stored absolute (a leading ~ expanded), inside FF_PROJECT_ROOT, outside the clone folder.
        ...(typeof newProjectDirectory === 'string'
          ? {
              newProjectDirectory:
                ctx.appContext.services.newProject.normalizeDirectory(newProjectDirectory),
            }
          : newProjectDirectory === null
            ? { newProjectDirectory: null }
            : {}),
      });
    }),

  /**
   * Test custom IDE command from a trusted local client
   */
  testCustomCommand: trustedLocalProcedure
    .input(
      z.object({
        customCommand: z.string(),
      })
    )
    .mutation(async ({ input }) => {
      // Validate command format
      if (!input.customCommand.includes('{workspace}')) {
        throw new Error('Command must include {workspace} placeholder');
      }

      if (/[;&|`$()[\]]/.test(input.customCommand)) {
        throw new Error('Command contains invalid shell metacharacters');
      }

      // Test with a safe test path (current directory)
      const testPath = process.cwd();
      // Always escape for consistent parsing/unescaping
      const escapedPath = testPath.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const quotedPath = testPath.includes(' ') ? `"${escapedPath}"` : escapedPath;
      const command = input.customCommand.replace(/\{workspace\}/g, quotedPath);

      const parts = command.match(/(?:[^\s"]+|"[^"]*")+/g) || [];
      // Strip quotes then unescape backslashes that were escaped for parsing
      const cmd = parts[0]?.replace(/"/g, '').replace(/\\\\/g, '\\');
      const args = parts.slice(1).map((arg) => arg.replace(/"/g, '').replace(/\\\\/g, '\\'));

      if (!cmd) {
        throw new Error('Invalid command format');
      }

      let result: ExecResult;
      try {
        result = await execCommand(cmd, args);
      } catch (error) {
        throw new Error(
          `Command failed: ${error instanceof Error ? error.message : 'Unknown error'}`
        );
      }
      // execCommand resolves (rather than rejects) when the command exits
      // non-zero or times out.
      if (result.code !== 0 || result.timedOut) {
        const reason = result.timedOut ? 'timed out' : `exited with code ${result.code}`;
        const stderr = result.stderr.trim().slice(0, MAX_COMMAND_FAILURE_STDERR_CHARS);
        throw new Error(`Command failed: ${reason}${stderr ? `: ${stderr}` : ''}`);
      }
      return { success: true, message: 'Command executed successfully' };
    }),

  /**
   * Get workspace order for a project
   */
  getWorkspaceOrder: publicProcedure
    .input(z.object({ projectId: z.string() }))
    .query(async ({ ctx, input }) => {
      return await ctx.appContext.services.userSettingsQueryService.getWorkspaceOrder(
        input.projectId
      );
    }),

  /**
   * Update workspace order for a project
   */
  updateWorkspaceOrder: publicProcedure
    .input(
      z.object({
        projectId: z.string(),
        workspaceIds: z.array(z.string()),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await ctx.appContext.services.userSettingsQueryService.updateWorkspaceOrder(
        input.projectId,
        input.workspaceIds
      );
      return { success: true };
    }),
});
