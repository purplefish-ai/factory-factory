import { z } from 'zod';
/**
 * Shared schema for export/import data validation.
 *
 * This schema is used by both the backend (for export/import operations)
 * and the frontend (for pre-validation of import files).
 *
 * Note: Uses string enums instead of Prisma enums to avoid pulling
 * Prisma client into the browser bundle.
 */
import {
  DEFAULT_COLOR_SCHEME,
  DEFAULT_FONT_SCALE,
  fontFamilySchema,
  fontScaleSchema,
  hexColorSchema,
  normalizeColorScheme,
} from '@/shared/appearance';
import { claudeAccountMetadataSchema } from '@/shared/claude-account-backup';
import { codexAccountMetadataSchema } from '@/shared/codex-account-backup';
import {
  CIStatus as CoreCIStatus,
  IssueProvider as CoreIssueProvider,
  PRState as CorePRState,
  RatchetReviewTriggerMode as CoreRatchetReviewTriggerMode,
  RatchetState as CoreRatchetState,
  RunScriptStatus as CoreRunScriptStatus,
  SessionPermissionPreset as CoreSessionPermissionPreset,
  SessionProvider as CoreSessionProvider,
  SessionStatus as CoreSessionStatus,
  WorkspaceCreationSource as CoreWorkspaceCreationSource,
  WorkspaceProviderSelection as CoreWorkspaceProviderSelection,
  WorkspaceStatus as CoreWorkspaceStatus,
} from '@/shared/core';
import {
  DEFAULT_DEEPGRAM_TTS_MODEL,
  DEFAULT_DEEPGRAM_TTS_SPEED,
  normalizeDeepgramTtsSpeed,
  normalizeDeepgramVoiceModel,
} from '@/shared/deepgram-voices';
import {
  DEFAULT_IDLE_SESSION_SUSPEND_MINUTES,
  idleSessionSuspendMinutesSchema,
} from '@/shared/idle-session-suspension';
import { turnLimitMinutesSchema } from '@/shared/turn-limit';
import {
  DEFAULT_VOICE_BARGE_IN_SUSTAINED_MS,
  DEFAULT_VOICE_UTTERANCE_END_MS,
  VOICE_BARGE_IN_SUSTAINED_MS_MAX,
  VOICE_BARGE_IN_SUSTAINED_MS_MIN,
  VOICE_UTTERANCE_END_MS_MAX,
  VOICE_UTTERANCE_END_MS_MIN,
} from '@/shared/voice-vad';
import { validateBackupPRs, validateLegacyFixerOwnership } from './export-data-pr-validation';
import {
  prAssociationBackupSchema,
  prDiscoveryBackupSchema,
  prEventBackupSchema,
  prMonitoringBackupSchema,
} from './pr-monitoring-backup.schema';
import { questionResponsesRecoveryProfile } from './question-responses-recovery.schema';
import { recoveryMetadataSchema, recoverySectionsSchema } from './recovery-envelope.schema';
import { validateBaseJsonTargets } from './recovery-json-storage.schema';

function enumValues<const T extends Record<string, string>>(enumObject: T) {
  return Object.values(enumObject) as [T[keyof T], ...T[keyof T][]];
}

// Use core as the single enum source-of-truth (browser-safe, no Prisma dependency).
const WorkspaceStatus = z.enum(enumValues(CoreWorkspaceStatus));
const WorkspaceCreationSource = z.enum(enumValues(CoreWorkspaceCreationSource));
const IssueProvider = z.enum(enumValues(CoreIssueProvider));
const RunScriptStatus = z.enum(enumValues(CoreRunScriptStatus));
const PRState = z.enum(enumValues(CorePRState));
const CIStatus = z.enum(enumValues(CoreCIStatus));
const RatchetState = z.enum(enumValues(CoreRatchetState));
const RatchetReviewTriggerMode = z.enum(enumValues(CoreRatchetReviewTriggerMode));
const SessionStatus = z.enum(enumValues(CoreSessionStatus));
const SessionProvider = z.enum(enumValues(CoreSessionProvider));
const SessionPermissionPreset = z.enum(enumValues(CoreSessionPermissionPreset));
const WorkspaceProviderSelection = z.enum(enumValues(CoreWorkspaceProviderSelection));

const exportedProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string().min(1),
  repoPath: z.string(),
  worktreeBasePath: z.string().min(1),
  defaultBranch: z.string(),
  githubOwner: z.string().nullable(),
  githubRepo: z.string().nullable(),
  issueProvider: IssueProvider,
  issueTrackerConfig: z.unknown().nullable(),
  isArchived: z.boolean(),
  startupScriptCommand: z.string().nullable(),
  startupScriptPath: z.string().nullable(),
  startupScriptTimeout: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const exportedWorkspaceMetadataSchema = z.object({
  requestId: z.string(),
  title: z.string().nullable(),
  branch: z.string().nullable(),
  summary: z.string().nullable(),
  sidebarSummary: z.string().nullable(),
  generatedAt: z.iso.datetime().nullable(),
  sourceSessionId: z.string().nullable(),
  sourceMessageId: z.string().nullable(),
});

// Zod strips retired mode/autoIteration fields from old backups at this boundary.
const exportedWorkspaceSchema = z.object({
  conversationMetadata: exportedWorkspaceMetadataSchema.nullable().optional(),
  prs: z.array(prAssociationBackupSchema).optional().default([]),
  prDiscovery: prDiscoveryBackupSchema.nullable().optional().default(null),
  prMonitoring: prMonitoringBackupSchema.nullable().optional().default(null),
  prEvents: z.array(prEventBackupSchema).optional().default([]),
  id: z.string(),
  projectId: z.string(),
  parentWorkspaceId: z.string().nullable().optional().default(null),
  name: z.string(),
  description: z.string().nullable(),
  status: WorkspaceStatus,
  worktreePath: z.string().nullable(),
  branchName: z.string().nullable(),
  isAutoGeneratedBranch: z.boolean(),
  creationSource: WorkspaceCreationSource,
  creationMetadata: z.unknown().nullable(),
  initErrorMessage: z.string().nullable(),
  archiveIncomplete: z.boolean().optional(),
  initOutput: z.string().nullable(),
  initStartedAt: z.string().nullable(),
  initCompletedAt: z.string().nullable(),
  initRetryCount: z.number(),
  runScriptCommand: z.string().nullable(),
  runScriptCleanupCommand: z.string().nullable(),
  runScriptPid: z.number().nullable(),
  runScriptPort: z.number().nullable(),
  runScriptStartedAt: z.string().nullable(),
  runScriptStatus: RunScriptStatus,
  prUrl: z.string().nullable(),
  githubIssueNumber: z.number().nullable(),
  githubIssueUrl: z.string().nullable(),
  linearIssueId: z.string().nullable(),
  linearIssueIdentifier: z.string().nullable(),
  linearIssueUrl: z.string().nullable(),
  defaultSessionProvider: WorkspaceProviderSelection,
  ratchetSessionProvider: WorkspaceProviderSelection.optional(),
  prNumber: z.number().nullable(),
  prState: PRState,
  prReviewState: z.string().nullable(),
  prCiStatus: CIStatus,
  prUpdatedAt: z.string().nullable(),
  prCiFailedAt: z.string().nullable(),
  prCiLastNotifiedAt: z.string().nullable(),
  prReviewLastCheckedAt: z.string().nullable(),
  prReviewLastCommentId: z.string().nullable(),
  ratchetEnabled: z.boolean(),
  ratchetState: RatchetState,
  ratchetLastCheckedAt: z.string().nullable(),
  ratchetActiveSessionId: z.string().nullable(),
  // Carries what the database now calls `WorkspaceRatchet.dispatchSnapshotKey`.
  // The export name is deliberately left alone: it is required at
  // `schemaVersion: 4` with no migration path, so renaming it would make every
  // backup file already on disk fail validation.
  ratchetLastCiRunId: z.string().nullable(),
  hasHadSessions: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const exportedAgentSessionSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string().nullable(),
  workflow: z.string(),
  workspacePrId: z.string().nullable().optional().default(null),
  model: z.string(),
  status: SessionStatus,
  provider: SessionProvider,
  codexAccountId: z.string().nullable().optional().default(null),
  claudeAccountId: z.string().nullable().optional(),
  providerSessionId: z.string().nullable(),
  providerProjectPath: z.string().nullable(),
  providerProcessPid: z.number().nullable(),
  providerMetadata: z.unknown().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const exportedTerminalSessionSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string().nullable(),
  status: SessionStatus,
  pid: z.number().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const exportedUserSettingsSchema = z.object({
  turnLimitMinutes: turnLimitMinutesSchema.optional().default(null),
  idleSessionSuspendMinutes: idleSessionSuspendMinutesSchema
    .optional()
    .default(DEFAULT_IDLE_SESSION_SUSPEND_MINUTES),
  preferredIde: z.string(),
  customIdeCommand: z.string().nullable(),
  newProjectDirectory: z.string().nullable().optional().default(null),
  playSoundOnComplete: z.boolean(),
  childWorkspacesEnabled: z.boolean().default(true),
  ticketDispatchPrompt: z.string().nullable().optional().default(null),
  notificationSoundPath: z.string().nullable(),
  ratchetEnabled: z.boolean(),
  ratchetReplyToPrComments: z.boolean().optional().default(true),
  ratchetReviewTriggerMode: RatchetReviewTriggerMode.optional().default('CHANGES_REQUESTED'),
  defaultSessionProvider: SessionProvider,
  defaultClaudeModel: z.string().optional().default('sonnet'),
  defaultCodexModel: z.string().optional().default('default'),
  defaultClaudeReasoningEffort: z.string().nullable().optional().default(null),
  defaultCodexReasoningEffort: z.string().nullable().optional().default(null),
  defaultWorkspacePermissions: SessionPermissionPreset.optional().default('STRICT'),
  automationPermissions: SessionPermissionPreset.optional().default('RELAXED'),
  ratchetPermissions: SessionPermissionPreset.optional(),
  // Adversarial review settings
  reviewerSessionProvider: SessionProvider.optional().default('CODEX'),
  reviewerClaudeModel: z.string().nullable().optional().default(null),
  reviewerCodexModel: z.string().nullable().optional().default(null),
  postReviewToGitHub: z.boolean().optional().default(true),
  maxConcurrentChildReviews: z.number().int().min(1).max(10).optional().default(3),
  // Voice mode: the Deepgram API key is intentionally excluded (secret, and
  // scoped per-install), but the enabled toggle and selected voice/speed are
  // just preferences. A restored install still needs its own key before
  // voiceModeEnabled has any effect (getConfig/mintGrantToken both require
  // deepgramApiKeyEncrypted), so restoring the toggle as-is is safe.
  // A backup taken before the Flux upgrade still carries an `aura-2-*` voice
  // (and possibly a speed below the current floor). Import writes these
  // straight to UserSettings without replaying the migration, so normalize
  // here instead of letting a restore reinstate a value Flux rejects.
  voiceModeEnabled: z.boolean().optional().default(false),
  voiceTtsModel: z
    .string()
    .optional()
    .default(DEFAULT_DEEPGRAM_TTS_MODEL)
    .transform(normalizeDeepgramVoiceModel),
  voiceTtsSpeed: z
    .number()
    .optional()
    .default(DEFAULT_DEEPGRAM_TTS_SPEED)
    .transform(normalizeDeepgramTtsSpeed),
  voiceUtteranceEndMs: z
    .number()
    .int()
    .min(VOICE_UTTERANCE_END_MS_MIN)
    .max(VOICE_UTTERANCE_END_MS_MAX)
    .optional()
    .default(DEFAULT_VOICE_UTTERANCE_END_MS),
  voiceBargeInSustainedMs: z
    .number()
    .int()
    .min(VOICE_BARGE_IN_SUSTAINED_MS_MIN)
    .max(VOICE_BARGE_IN_SUSTAINED_MS_MAX)
    .optional()
    .default(DEFAULT_VOICE_BARGE_IN_SUSTAINED_MS),
  // Appearance: pure display preferences. A scheme that no longer exists maps
  // back to the default instead of rejecting the whole backup.
  appearanceColorScheme: z
    .string()
    .optional()
    .default(DEFAULT_COLOR_SCHEME)
    .transform(normalizeColorScheme),
  appearanceBackgroundColor: hexColorSchema.nullable().optional().default(null),
  appearanceForegroundColor: hexColorSchema.nullable().optional().default(null),
  appearanceFontScale: fontScaleSchema.optional().default(DEFAULT_FONT_SCALE),
  appearanceFontSans: fontFamilySchema.nullable().optional().default(null),
  appearanceFontMono: fontFamilySchema.nullable().optional().default(null),
});

const legacyAndCurrentSchema = z.object({
  meta: z.object({
    exportedAt: z.string(),
    version: z.string(),
    schemaVersion: z.union([z.literal(4), z.literal(5), z.literal(6), z.literal(7)]),
  }),
  data: z.object({
    projects: z.array(exportedProjectSchema),
    workspaces: z.array(exportedWorkspaceSchema),
    agentSessions: z.array(exportedAgentSessionSchema),
    codexAccounts: z.array(codexAccountMetadataSchema).optional().default([]),
    claudeAccounts: z.array(claudeAccountMetadataSchema).optional(),
    terminalSessions: z.array(exportedTerminalSessionSchema),
    userSettings: exportedUserSettingsSchema.nullable(),
  }),
});

const legacyPRSchema = prAssociationBackupSchema.extend({
  ratchet: z.object({
    lastCheckedAt: z.string().nullable(),
    activeSessionId: z.string().nullable(),
    dispatchSnapshotKey: z.string().nullable(),
    dispatchOutcome: z.enum(['RUNNING', 'COMPLETED', 'DIED']).nullable(),
    dispatchRetryCount: z.number().int().nonnegative(),
    dispatchStalled: z.boolean(),
  }),
});
const publishedVersion5Schema = legacyAndCurrentSchema
  .extend({
    meta: legacyAndCurrentSchema.shape.meta.extend({ schemaVersion: z.literal(5) }),
    data: legacyAndCurrentSchema.shape.data.extend({
      workspaces: z.array(
        exportedWorkspaceSchema
          .omit({
            prUrl: true,
            prNumber: true,
            prState: true,
            prReviewState: true,
            prCiStatus: true,
            prUpdatedAt: true,
            prCiFailedAt: true,
            prCiLastNotifiedAt: true,
            prReviewLastCheckedAt: true,
            prReviewLastCommentId: true,
            ratchetLastCiRunId: true,
            ratchetState: true,
          })
          .extend({
            prs: z.array(legacyPRSchema),
            ratchetActivePrId: z.string().nullable(),
          })
      ),
    }),
  })
  .superRefine(validateLegacyFixerOwnership);

function normalizePublishedVersion5(data: z.infer<typeof publishedVersion5Schema>) {
  return {
    ...data,
    meta: { ...data.meta, schemaVersion: 6 as const },
    data: {
      ...data.data,
      workspaces: data.data.workspaces.map((workspace) => {
        const legacySessionIds = [
          ...new Set([
            ...(workspace.ratchetActiveSessionId ? [workspace.ratchetActiveSessionId] : []),
            ...workspace.prs.flatMap((pr) =>
              pr.ratchet.activeSessionId ? [pr.ratchet.activeSessionId] : []
            ),
            ...data.data.agentSessions
              .filter((s) => s.workspaceId === workspace.id && s.workflow === 'ratchet')
              .map((s) => s.id),
          ]),
        ];
        return exportedWorkspaceSchema.parse({
          ...workspace,
          prs: workspace.prs.map(({ ratchet: _ratchet, ...pr }) => pr),
          prUrl: null,
          prNumber: null,
          prState: 'NONE',
          prReviewState: null,
          prCiStatus: 'UNKNOWN',
          prUpdatedAt: null,
          prCiFailedAt: null,
          prCiLastNotifiedAt: null,
          prReviewLastCheckedAt: null,
          prReviewLastCommentId: null,
          ratchetLastCiRunId: null,
          ratchetState: 'IDLE',
          ratchetActiveSessionId: null,
          prMonitoring: {
            enabled: workspace.ratchetEnabled,
            deliveryMode: 'MAIN' as const,
            recipientSessionId: null,
            bindingRevision: 0,
            eventEpoch: workspace.ratchetEnabled ? 1 : 0,
            deliveryPauseReason: legacySessionIds.length ? 'LEGACY_FIXER' : null,
            legacySessionIds,
            lastCheckedAt: workspace.ratchetLastCheckedAt,
          },
        });
      }),
    },
  };
}
function normalizeLegacyAndCurrent(data: z.infer<typeof legacyAndCurrentSchema>) {
  if (data.meta.schemaVersion === 6 || data.meta.schemaVersion === 7) {
    return { ...data, meta: { ...data.meta, schemaVersion: data.meta.schemaVersion } };
  }
  const workspaces = data.data.workspaces.map((workspace) => {
    const legacySessionIds = [
      ...new Set([
        ...(workspace.ratchetActiveSessionId ? [workspace.ratchetActiveSessionId] : []),
        ...data.data.agentSessions
          .filter((s) => s.workspaceId === workspace.id && s.workflow === 'ratchet')
          .map((s) => s.id),
      ]),
    ];
    const prs =
      data.meta.schemaVersion === 4
        ? workspace.prUrl
          ? [
              prAssociationBackupSchema.parse({
                id: `legacy-pr-${workspace.id}`,
                url: workspace.prUrl,
                number: workspace.prNumber,
                title: null,
                headRefName: null,
                baseRefName: null,
                state: workspace.prState,
                reviewState: workspace.prReviewState,
                ciStatus: workspace.prCiStatus,
                hasMergeConflict: workspace.ratchetState === 'MERGE_CONFLICT',
                syncedAt: workspace.prUpdatedAt,
                detachedAt: null,
                revision: 0,
                ciFailedAt: workspace.prCiFailedAt,
                ciLastNotifiedAt: workspace.prCiLastNotifiedAt,
                reviewLastCheckedAt: workspace.prReviewLastCheckedAt,
                reviewLastCommentId: workspace.prReviewLastCommentId,
              }),
            ]
          : []
        : workspace.prs;
    return {
      ...workspace,
      prs,
      prMonitoring: workspace.prMonitoring ?? {
        enabled: workspace.ratchetEnabled,
        deliveryMode: 'MAIN' as const,
        recipientSessionId: null,
        bindingRevision: 0,
        eventEpoch: workspace.ratchetEnabled ? 1 : 0,
        deliveryPauseReason: legacySessionIds.length ? 'LEGACY_FIXER' : null,
        legacySessionIds,
        lastCheckedAt: workspace.ratchetLastCheckedAt,
      },
    };
  });
  const agentSessions = data.data.agentSessions.map((session) => {
    const workspace = workspaces.find((w) => w.id === session.workspaceId);
    return data.meta.schemaVersion === 4 && workspace?.ratchetActiveSessionId === session.id
      ? { ...session, workspacePrId: workspace.prs[0]?.id ?? null }
      : session;
  });
  return {
    ...data,
    meta: { ...data.meta, schemaVersion: 6 as const },
    data: { ...data.data, workspaces, agentSessions },
  };
}
function safelyNormalize<T, R>(
  input: T,
  ctx: z.RefinementCtx,
  normalize: (input: T) => R
): R | typeof z.NEVER {
  try {
    return normalize(input);
  } catch (error) {
    if (!(error instanceof z.ZodError)) {
      throw error;
    }
    for (const issue of error.issues) {
      ctx.addIssue({ ...issue });
    }
    return z.NEVER;
  }
}
function validateAccountReferences(
  backup: Pick<z.infer<typeof legacyAndCurrentSchema>, 'data'>,
  ctx: z.RefinementCtx
) {
  const ids = new Set(backup.data.codexAccounts.map((account) => account.id));
  const claudeIds = new Set(backup.data.claudeAccounts?.map((account) => account.id));
  if (claudeIds.size !== (backup.data.claudeAccounts?.length ?? 0)) {
    ctx.addIssue({
      code: 'custom',
      path: ['data', 'claudeAccounts'],
      message: 'Duplicate Claude account ID',
    });
  }
  backup.data.agentSessions.forEach((session, index) => {
    if (
      session.claudeAccountId != null &&
      (session.provider !== CoreSessionProvider.CLAUDE || !claudeIds.has(session.claudeAccountId))
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['data', 'agentSessions', index, 'claudeAccountId'],
        message:
          'Claude account binding requires a Claude session with saved Claude account metadata',
      });
    }
    if (session.codexAccountId !== null && !ids.has(session.codexAccountId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['data', 'agentSessions', index, 'codexAccountId'],
        message: 'Saved Codex account metadata is required',
      });
    }
  });
}
const version8Schema = z
  .strictObject({
    meta: z.strictObject({
      ...legacyAndCurrentSchema.shape.meta.shape,
      schemaVersion: z.literal(8),
      recovery: recoveryMetadataSchema,
    }),
    data: z.strictObject({
      ...legacyAndCurrentSchema.shape.data.shape,
      recovery: recoverySectionsSchema,
    }),
  })
  .superRefine((backup, ctx) => {
    if (
      backup.data.claudeAccounts?.length &&
      !backup.meta.recovery.coverage.some(({ model }) => model === 'ClaudeAccount')
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['meta', 'recovery', 'coverage'],
        message: 'Claude account coverage is required when the backup contains Claude accounts',
      });
    }
    const slack = backup.meta.recovery.capabilities.slackConnections === 1;
    if (
      slack !== Object.hasOwn(backup.data.recovery, 'slackConnections') ||
      (slack && !backup.data.recovery.slackConnections)
    ) {
      ctx.addIssue({ code: 'custom', message: 'Slack profile sections do not match' });
    }
  })
  .superRefine((backup, ctx) => {
    const covered = backup.meta.recovery.profile === questionResponsesRecoveryProfile;
    const section = backup.data.recovery.questionResponses;
    if (
      covered !== Object.hasOwn(backup.data.recovery, 'questionResponses') ||
      (covered && !section)
    ) {
      ctx.addIssue({ code: 'custom', message: 'Question response profile sections do not match' });
    }
    if (!section?.responses.length) {
      return;
    }
    const sessionCounts = new Map<string, number>();
    for (const session of backup.data.agentSessions) {
      sessionCounts.set(session.id, (sessionCounts.get(session.id) ?? 0) + 1);
    }
    section.responses.forEach((row, index) => {
      if (sessionCounts.get(row.sessionId) !== 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['data', 'recovery', 'questionResponses', 'responses', index, 'sessionId'],
          message: 'Question response parent is absent or ambiguous',
        });
      }
    });
  })
  .superRefine((backup, ctx) => {
    const covered = backup.meta.recovery.profile !== 'base-1';
    const section = backup.data.recovery.baseJson;
    if (covered !== Object.hasOwn(backup.data.recovery, 'baseJson') || (covered && !section)) {
      ctx.addIssue({ code: 'custom', message: 'Profile sections do not match' });
    }
    const periodic = backup.meta.recovery.capabilities.periodicConfig === 1;
    const config = backup.data.recovery.periodicConfig;
    if (
      periodic !== Object.hasOwn(backup.data.recovery, 'periodicConfig') ||
      (periodic && !config)
    ) {
      ctx.addIssue({ code: 'custom', message: 'Periodic profile sections do not match' });
    }
  })
  .superRefine((backup, ctx) => {
    const automation = backup.data.recovery.automationDefinitions;
    const hasAutomation = backup.meta.recovery.capabilities.automationDefinitions === 1;
    if (
      hasAutomation !== Object.hasOwn(backup.data.recovery, 'automationDefinitions') ||
      (hasAutomation && !automation)
    ) {
      ctx.addIssue({ code: 'custom', message: 'Automation profile sections do not match' });
    }
    const projectIds = new Set(backup.data.projects.map((row) => row.id));
    automation?.definitions.forEach((row, index) => {
      if (!projectIds.has(row.projectId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['data', 'recovery', 'automationDefinitions', 'definitions', index, 'projectId'],
          message: 'Automation definition project is absent from backup',
        });
      }
    });
    const config = backup.data.recovery.periodicConfig;
    const covered = backup.meta.recovery.profile !== 'base-1';
    const section = backup.data.recovery.baseJson;
    const history = backup.data.recovery.periodicHistory;
    const hasHistory = backup.meta.recovery.capabilities.periodicHistory === 1;
    if (
      hasHistory !== Object.hasOwn(backup.data.recovery, 'periodicHistory') ||
      (hasHistory && !history)
    ) {
      ctx.addIssue({ code: 'custom', message: 'History profile sections do not match' });
    }
    const tasks = new Map(config?.tasks.map((task) => [task.id, task]));
    const workspaces = new Set(backup.data.workspaces.map((row) => row.id));
    history?.executions.forEach((row, index) => {
      const task = tasks.get(row.periodicTaskId);
      for (const [field, valid] of [
        ['periodicTaskId', !!task],
        ['workspaceId', row.workspaceId === null || workspaces.has(row.workspaceId)],
        [
          'launchSnapshot',
          row.launchSnapshot === null || row.launchSnapshot.projectId === task?.projectId,
        ],
      ] as const) {
        if (!valid) {
          ctx.addIssue({
            code: 'custom',
            message: 'Execution source dependency does not match backup',
            path: ['data', 'recovery', 'periodicHistory', 'executions', index, field],
          });
        }
      }
    });
    const projects = new Set(backup.data.projects.map((project) => project.id));
    for (const [index, task] of (config?.tasks ?? []).entries()) {
      if (!projects.has(task.projectId)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Periodic task project is absent from backup',
          path: ['data', 'recovery', 'periodicConfig', 'tasks', index, 'projectId'],
        });
      }
    }
    if (covered && section) {
      validateBaseJsonTargets(
        backup.data,
        section,
        !backup.meta.recovery.exclusions.includes('PHYSICAL_NULLABLE_JSON_FIDELITY'),
        ctx
      );
    }
  });
const fullVersion8Schema = version8Schema.safeExtend({
  meta: version8Schema.shape.meta.extend({
    recovery: recoveryMetadataSchema.safeExtend({
      profile: z.enum(['base-json-1', 'base-json-periodic-config-1']),
    }),
  }),
  data: version8Schema.shape.data.extend({
    workspaces: z.array(
      exportedWorkspaceSchema.extend({
        prs: z
          .array(
            prAssociationBackupSchema.extend({
              observation: prAssociationBackupSchema.shape.observation.removeDefault(),
            })
          )
          .optional()
          .default([]),
      })
    ),
  }),
});
const periodicLinksVersion8Schema = version8Schema
  .safeExtend({
    meta: version8Schema.shape.meta.extend({
      recovery: recoveryMetadataSchema.safeExtend({
        profile: z.enum([
          'base-json-periodic-links-1',
          'base-json-periodic-history-1',
          'base-json-automation-definitions-1',
          'base-json-slack-connections-1',
          questionResponsesRecoveryProfile,
        ]),
      }),
    }),
    data: fullVersion8Schema.shape.data.extend({
      workspaces: z.array(
        fullVersion8Schema.shape.data.shape.workspaces.element.extend({
          periodicTaskId: z.string().nullable(),
        })
      ),
    }),
  })
  .superRefine((backup, ctx) => {
    const tasks = new Set(backup.data.recovery.periodicConfig?.tasks.map((task) => task.id));
    backup.data.workspaces.forEach((workspace, index) => {
      if (workspace.periodicTaskId !== null && !tasks.has(workspace.periodicTaskId)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Workspace periodic task is absent from backup',
          path: ['data', 'workspaces', index, 'periodicTaskId'],
        });
      }
    });
  });
const historicalVersion8Schema = version8Schema.safeExtend({
  meta: version8Schema.shape.meta.extend({
    recovery: recoveryMetadataSchema.safeExtend({
      profile: z.enum(['base-1', 'base-json-workspace-1']),
    }),
  }),
});
export const exportDataSchema = z
  .union([
    publishedVersion5Schema.transform((input, ctx) =>
      safelyNormalize(input, ctx, normalizePublishedVersion5)
    ),
    legacyAndCurrentSchema.transform((input, ctx) =>
      safelyNormalize(input, ctx, normalizeLegacyAndCurrent)
    ),
    historicalVersion8Schema,
    fullVersion8Schema,
    periodicLinksVersion8Schema,
  ])
  .superRefine(validateBackupPRs)
  .superRefine(validateAccountReferences);

export {
  exportedAgentSessionSchema,
  exportedProjectSchema,
  exportedTerminalSessionSchema,
  exportedUserSettingsSchema,
  exportedWorkspaceSchema,
};

export type ExportData = z.infer<typeof exportDataSchema>;
