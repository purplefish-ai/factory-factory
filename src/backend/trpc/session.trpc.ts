import { createHash } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { ApplicationError } from '@/backend/lib/application-error';
import { externalizeChatImages } from '@/backend/lib/chat-image-externalizer';
import { promptStorageScope } from '@/backend/lib/prompt-storage-scope';
import { getProviderUnavailableMessage } from '@/backend/lib/provider-cli-availability';
import { sessionStopTargetParamsSchema } from '@/shared/acp-protocol/subagents';
import {
  subagentListParamsSchema,
  subagentReadParamsSchema,
} from '@/shared/acp-protocol/subagents';
import { SessionStatus } from '@/shared/core';
import { providerPlanUsageSchema, usageProviderSchema } from '@/shared/provider-usage';
import { sessionLaunchSettingsSchema } from '@/shared/session-launch';
import { SessionProvider } from '@prisma-gen/client';
import { providerHistoryProcedures } from './provider-history.procedures';
import { startFreshAgentSession } from './session-start-rollback';
import {
  assertTrustedLocalContext,
  type Context,
  isTrustedLocalContext,
  publicProcedure,
  router,
  trustedLocalProcedure,
} from './trpc';

const createSessionInputSchema = sessionLaunchSettingsSchema.extend({
  workspaceId: z.string(),
  name: z.string().optional(),
  workflow: z.string(),
  model: z.string().optional(),
  provider: z.nativeEnum(SessionProvider).optional(),
  initialMessage: z.string().optional(),
  initialSubmissionId: z.uuid().optional(),
  codexAccountId: z.string().trim().min(1).optional(),
  claudeAccountId: z.string().trim().min(1).optional(),
});

const SUBAGENT_APPLICATION_ERROR_CODES = [
  'INVALID_INPUT',
  'NOT_FOUND',
  'PRECONDITION_FAILED',
  'INTERNAL_ERROR',
] as const;

type SubagentApplicationErrorCode = (typeof SUBAGENT_APPLICATION_ERROR_CODES)[number];

function isAcpSubagentBrowseError(
  error: unknown
): error is Error & { code: SubagentApplicationErrorCode } {
  return (
    error instanceof Error &&
    error.name === 'AcpSubagentBrowseError' &&
    SUBAGENT_APPLICATION_ERROR_CODES.some((code) => code === (error as { code?: unknown }).code)
  );
}

function toSubagentApplicationError(error: unknown): unknown {
  if (isAcpSubagentBrowseError(error)) {
    return new ApplicationError(error.code, error.message, { cause: error });
  }
  return error;
}

// Capture only the original client request. Resolved defaults and the session
// itself can both change after a successful admission.
function initialRequest(input: z.infer<typeof createSessionInputSchema>) {
  if (!input.initialSubmissionId) {
    return undefined;
  }
  if (!input.initialMessage?.trim()) {
    throw new ApplicationError('INVALID_INPUT', 'A submission ID requires an initial message');
  }
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        input.workspaceId,
        input.workflow,
        input.name,
        input.initialMessage.trim(),
        input.provider,
        input.model,
        input.codexAccountId,
        input.claudeAccountId,
        input.reasoningEffort,
        input.planModeEnabled,
        input.accessMode,
      ])
    )
    .digest('hex');
  return { id: input.initialSubmissionId, digest };
}

function createAgentSessionFromInput(
  ctx: Context,
  input: z.infer<typeof createSessionInputSchema>
) {
  return ctx.appContext.services.applicationUpdateAdmission.run(() =>
    createAdmittedAgentSession(ctx, input)
  );
}

async function createAdmittedAgentSession(
  ctx: Context,
  input: z.infer<typeof createSessionInputSchema>
) {
  if (input.codexAccountId !== undefined || input.claudeAccountId !== undefined) {
    assertTrustedLocalContext(ctx);
  }
  const { configService, sessionDataService, sessionProviderResolverService } =
    ctx.appContext.services;
  // Replaying an accepted request does not depend on current account or CLI
  // availability. Creation checks again under the write lock for racing retries.
  const request = initialRequest(input);
  if (request) {
    const session = await sessionDataService.findInitialSession(input.workspaceId, request);
    if (session) {
      return { outcome: 'created' as const, session, duplicate: true as const };
    }
  }
  const maxSessions = configService.getMaxSessionsPerWorkspace();

  const provider = await sessionProviderResolverService.resolveSessionProvider({
    workspaceId: input.workspaceId,
    explicitProvider: input.provider,
  });

  if (input.claudeAccountId !== undefined && provider !== 'CLAUDE') {
    throw new ApplicationError('INVALID_INPUT', 'A Claude account requires a Claude conversation');
  }

  const cliHealth = await ctx.appContext.services.cliHealthService.checkHealth();
  const providerUnavailableMessage = getProviderUnavailableMessage(provider, cliHealth, {
    accountScopedCodex: true,
  });
  if (providerUnavailableMessage) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: providerUnavailableMessage,
    });
  }

  const creation = await sessionDataService.createAgentSessionWithinWorkspaceLimit({
    workspaceId: input.workspaceId,
    name: input.name,
    workflow: input.workflow,
    ...(request ? { initialRequest: request } : {}),
    ...(input.initialMessage?.trim() ? { initialMessage: input.initialMessage } : {}),
    model: input.model,
    ...(input.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort } : {}),
    ...(input.planModeEnabled !== undefined ? { planModeEnabled: input.planModeEnabled } : {}),
    provider,
    ...(input.codexAccountId !== undefined ? { codexAccountId: input.codexAccountId } : {}),
    ...(input.claudeAccountId !== undefined ? { claudeAccountId: input.claudeAccountId } : {}),
    maxSessions,
  });
  if (creation.outcome === 'limit_reached') {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: `Maximum sessions per workspace (${maxSessions}) reached`,
    });
  }

  return creation;
}

export const sessionRouter = router({
  promptStatus: publicProcedure
    .input(
      z.object({ sessionId: z.string().min(1), messageIds: z.array(z.string().min(1)).max(256) })
    )
    .query(({ ctx, input }) => ctx.appContext.services.humanPrompts.promptStatus(input)),
  resolvePrompt: publicProcedure
    .input(
      z.object({
        sessionId: z.string().min(1),
        id: z.string().min(1),
        revision: z.number().int().nonnegative(),
        action: z.enum(['continue', 'resend']),
        generation: z.string().min(1),
      })
    )
    .mutation(({ ctx, input }) => ctx.appContext.services.humanPrompts.decide(input)),
  resumePrompts: publicProcedure
    .input(
      z.object({
        startNew: z.boolean().optional(),
        sessionId: z.string().min(1),
        generation: z.string().min(1),
        revision: z.number().int().nonnegative(),
      })
    )
    .mutation(({ ctx, input }) => ctx.appContext.services.humanPrompts.decide(input)),
  getLaunchOptions: trustedLocalProcedure
    .input(
      z
        .object({
          provider: z.nativeEnum(SessionProvider),
          model: z.string().trim().min(1).optional(),
          codexAccountId: z.string().trim().min(1).optional(),
          claudeAccountId: z.string().trim().min(1).optional(),
        })
        .refine(
          (input) => input.provider === 'CLAUDE' || input.claudeAccountId === undefined,
          'A Claude account requires Claude'
        )
        .refine(
          (input) => input.provider === 'CODEX' || input.codexAccountId === undefined,
          'A Codex account requires Codex'
        )
    )
    .query(({ ctx, input }) =>
      ctx.appContext.services.sessionConfigService.getLaunchOptions(input)
    ),
  getProviderUsage: trustedLocalProcedure
    .input(
      z
        .object({
          provider: usageProviderSchema,
          codexAccountId: z.string().trim().min(1).optional(),
          claudeAccountId: z.string().trim().min(1).optional(),
        })
        .refine(
          (input) => input.provider === 'CODEX' || input.codexAccountId === undefined,
          'A Codex account requires Codex'
        )
        .refine(
          (input) => input.provider === 'CLAUDE' || input.claudeAccountId === undefined,
          'A Claude account requires Claude'
        )
    )
    .output(providerPlanUsageSchema)
    .query(({ ctx, input }) => {
      const accountId = input.provider === 'CLAUDE' ? input.claudeAccountId : input.codexAccountId;
      const usage = ctx.appContext.services.providerUsageService;
      return accountId === undefined
        ? usage.getUsage(input.provider)
        : usage.getUsage(input.provider, accountId);
    }),

  // Session limits

  // Get the maximum number of sessions allowed per workspace
  getMaxSessionsPerWorkspace: publicProcedure.query(({ ctx }) => {
    return ctx.appContext.services.configService.getMaxSessionsPerWorkspace();
  }),

  // Quick Actions

  // List all available quick actions
  listQuickActions: publicProcedure.query(({ ctx }) => ctx.appContext.services.listQuickActions()),

  // Get a specific quick action by ID
  getQuickAction: publicProcedure
    .input(z.object({ id: z.string() }))
    .query(({ ctx, input }) => ctx.appContext.services.getQuickAction(input.id)),

  // Sessions

  ...providerHistoryProcedures,

  markAttentionDone: publicProcedure
    .input(
      z
        .object({
          sessionId: z.string().min(1),
          turnId: z.string().min(1).nullable(),
          key: z.string().min(1).max(128).nullable(),
        })
        .refine(({ turnId, key }) => Boolean(turnId || key))
    )
    .mutation(({ ctx, input }) =>
      ctx.appContext.services.sessionDataService.markAttentionDone(
        input.sessionId,
        input.turnId,
        input.key
      )
    ),

  undoAttentionDone: publicProcedure
    .input(z.object({ sessionId: z.string().min(1), token: z.uuid() }))
    .mutation(({ ctx, input }) =>
      ctx.appContext.services.sessionDataService.undoAttentionDone(input.sessionId, input.token)
    ),

  dismissInferredAction: publicProcedure
    .input(z.object({ sessionId: z.string().min(1), turnId: z.string().min(1) }))
    .mutation(({ ctx, input }) =>
      ctx.appContext.services.sessionDataService.dismissInferredAction(
        input.sessionId,
        input.turnId
      )
    ),

  // List sessions for a workspace
  listSessions: publicProcedure
    .input(
      z.object({
        workspaceId: z.string(),
        status: z.nativeEnum(SessionStatus).optional(),
        limit: z.number().min(1).max(100).optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const { acpRuntimeManager, sessionDataService } = ctx.appContext.services;
      const { workspaceId, ...filters } = input;
      const sessions = await sessionDataService.findAgentSessionsByWorkspaceId(workspaceId, {
        ...filters,
        hidePendingProviderHistory: true,
      });
      return sessions.map((session) => ({
        ...session,
        isWorking: acpRuntimeManager.isSessionWorking(session.id),
      }));
    }),

  // Get session by ID
  getSession: publicProcedure.input(z.object({ id: z.string() })).query(async ({ ctx, input }) => {
    const { sessionDataService } = ctx.appContext.services;
    const session = await sessionDataService.findAgentSessionById(input.id);
    if (!session) {
      throw new Error(`Session not found: ${input.id}`);
    }
    return session;
  }),

  stopTarget: publicProcedure
    .input(sessionStopTargetParamsSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        await ctx.appContext.services.acpRuntimeManager.stopTarget(input.sessionId, input.target);
      } catch (error) {
        throw toSubagentApplicationError(error);
      }
    }),

  readTranscriptPage: publicProcedure
    .input(z.object({ sessionId: z.string().min(1), beforeMessageId: z.string().min(1).max(1000) }))
    .query(async ({ ctx, input }) => {
      const { chatImageStore, sessionLoadService } = ctx.appContext.services;
      // Pages render like the live transcript, so images go as references too.
      return externalizeChatImages(
        await sessionLoadService.readTranscriptPage(input),
        chatImageStore
      );
    }),

  listSubagents: publicProcedure.input(subagentListParamsSchema).query(async ({ ctx, input }) => {
    const { acpRuntimeManager, sessionLifecycleService } = ctx.appContext.services;
    await sessionLifecycleService.ensureSubagentBrowseSession(input.sessionId);
    if (!acpRuntimeManager.getSubagentBrowseCapability(input.sessionId)) {
      return { supported: false as const };
    }

    const { sessionId, ...browseInput } = input;
    try {
      const result = await acpRuntimeManager.listSubagents(sessionId, browseInput);
      return { supported: true as const, ...result };
    } catch (error) {
      throw toSubagentApplicationError(error);
    }
  }),

  readSubagentTranscript: publicProcedure
    .input(subagentReadParamsSchema)
    .query(async ({ ctx, input }) => {
      const { acpRuntimeManager, sessionLifecycleService } = ctx.appContext.services;
      await sessionLifecycleService.ensureSubagentBrowseSession(input.sessionId);
      if (!acpRuntimeManager.getSubagentBrowseCapability(input.sessionId)) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: `Sub-agent browsing is unavailable for session ${input.sessionId}`,
        });
      }

      const { sessionId, ...readInput } = input;
      try {
        return await acpRuntimeManager.readSubagentTranscript(sessionId, readInput);
      } catch (error) {
        throw toSubagentApplicationError(error);
      }
    }),

  // Create a new session
  createSession: publicProcedure
    .input(createSessionInputSchema)
    .mutation(async ({ ctx, input }) => {
      return (await createAgentSessionFromInput(ctx, input)).session;
    }),

  // Create and start a session as one atomic user action.
  createAndStartSession: publicProcedure
    .input(
      createSessionInputSchema.extend({
        initialPrompt: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { sessionDataService, sessionLifecycleService } = ctx.appContext.services;
      if (input.initialMessage?.trim() && input.initialPrompt?.trim()) {
        throw new ApplicationError('INVALID_INPUT', 'Specify only one initial message');
      }
      const initialMessage = input.initialMessage?.trim() || input.initialPrompt?.trim();
      const { session, duplicate } = await createAgentSessionFromInput(ctx, {
        ...input,
        initialMessage,
      });
      if (duplicate) {
        return session;
      }
      const start = () =>
        sessionLifecycleService.startSession(session.id, {
          initialPrompt: initialMessage ? '' : input.initialPrompt,
        });
      if (initialMessage) {
        // Admission already committed. Keep the session available for reconciliation on startup failure.
        await start().catch(() => undefined);
      } else {
        await startFreshAgentSession(ctx, session.id, start);
      }

      return (await sessionDataService.findAgentSessionById(session.id)) ?? session;
    }),

  // Update a session (metadata only - use start/stop for status changes)
  updateSession: publicProcedure
    .input(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        workflow: z.string().optional(),
        model: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { sessionDataService, sessionLifecycleService } = ctx.appContext.services;
      const { id, ...updates } = input;
      const session = await sessionDataService.updateAgentSession(id, updates);
      if (!updates.name?.trim() || !session.providerSessionId || !isTrustedLocalContext(ctx)) {
        return session;
      }

      try {
        const providerTitleSync = await sessionLifecycleService.synchronizeTitle(session);
        return { ...session, providerTitleSync };
      } catch {
        return { ...session, providerTitleSync: 'failed' as const };
      }
    }),

  // Start a session
  startSession: publicProcedure
    .input(
      z.object({
        id: z.string(),
        initialPrompt: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { sessionDataService, sessionLifecycleService } = ctx.appContext.services;
      await sessionLifecycleService.startSession(input.id, {
        initialPrompt: input.initialPrompt,
      });
      return sessionDataService.findAgentSessionById(input.id);
    }),

  // Stop a session
  stopSession: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const { sessionDataService, sessionLifecycleService } = ctx.appContext.services;
      await sessionLifecycleService.stopSession(input.id, {
        cleanupTransientRatchetSession: false,
        reason: 'USER_STOP',
      });
      return sessionDataService.findAgentSessionById(input.id);
    }),

  // Restart a session (stop if running, then start with context resumption)
  restartSession: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const { sessionDataService, sessionLifecycleService } = ctx.appContext.services;
      await sessionLifecycleService.restartSession(input.id);
      return sessionDataService.findAgentSessionById(input.id);
    }),

  // Delete a session
  deleteSession: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const { sessionDataService, sessionLifecycleService, sessionDomainService } =
        ctx.appContext.services;
      // Stop process first to prevent orphaned session processes
      await sessionLifecycleService.stopSession(input.id, {
        cleanupTransientRatchetSession: false,
        reason: 'SESSION_CLOSED',
      });
      await sessionLifecycleService.persistClosedSession(input.id);
      // Clear any in-memory session store state
      sessionDomainService.clearSession(input.id);
      const deleted = await sessionDataService.deleteAgentSession(input.id);
      return { ...deleted, storageScope: promptStorageScope() };
    }),

  // Terminal Sessions

  // List terminal sessions for a workspace
  listTerminalSessions: publicProcedure
    .input(
      z.object({
        workspaceId: z.string(),
        status: z.nativeEnum(SessionStatus).optional(),
        limit: z.number().min(1).max(100).optional(),
      })
    )
    .query(({ ctx, input }) => {
      const { terminalSessionService } = ctx.appContext.services;
      const { workspaceId, ...filters } = input;
      return terminalSessionService.findWorkspaceSessions(workspaceId, filters);
    }),

  // Get terminal session by ID
  getTerminalSession: publicProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      const { terminalSessionService } = ctx.appContext.services;
      const session = await terminalSessionService.findSession(input.id);
      if (!session) {
        throw new Error(`Terminal session not found: ${input.id}`);
      }
      return session;
    }),

  // Create a new terminal session
  createTerminalSession: publicProcedure
    .input(
      z.object({
        workspaceId: z.string(),
        name: z.string().optional(),
      })
    )
    .mutation(({ ctx, input }) => {
      const { terminalSessionService } = ctx.appContext.services;
      return terminalSessionService.registerSession(input);
    }),

  // Update a terminal session
  updateTerminalSession: publicProcedure
    .input(
      z.object({
        id: z.string(),
        name: z.string(),
      })
    )
    .mutation(({ ctx, input }) => {
      const { terminalSessionService } = ctx.appContext.services;
      return terminalSessionService.renameSession(input.id, input.name);
    }),

  // Delete a terminal session
  deleteTerminalSession: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ ctx, input }) => {
      return ctx.appContext.services.terminalSessionService.removeSession(input.id);
    }),
});
