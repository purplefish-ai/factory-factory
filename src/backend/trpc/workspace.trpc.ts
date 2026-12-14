import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { ApplicationError } from '@/backend/lib/application-error';
import { createConcurrencyLimit } from '@/backend/lib/concurrency-limit';
import {
  buildWorkspaceSessionSummaries,
  hasWorkingSessionSummary,
} from '@/backend/lib/session-summaries';
import { assembleWorkspaceDerivedState } from '@/backend/lib/workspace-derived-state';
import {
  computePendingRequestType,
  toWorkspaceDerivedStateInput,
  deriveWorkspaceFlowStateFromWorkspace,
} from '@/backend/services/workspace';
import { deriveWorkspaceSidebarStatus } from '@/shared/core';
import { prDeliveryModeSchema } from '@/shared/pr-monitoring';
import { sessionLaunchSettingsSchema } from '@/shared/session-launch';
import { AttachmentSchema } from '@/shared/websocket';
import { ARCHIVE_MANY_MAX_IDS } from '@/shared/workspace-archive';
import { SessionProvider, WorkspaceProviderSelection } from '@prisma-gen/client';
import { toTRPCError } from './application-error-mapper';
import { type Context, mergeRouters, publicProcedure, router, trustedLocalProcedure } from './trpc';
import { workspaceChatImagesRouter } from './workspace/chat-images.trpc';
import { workspaceChildrenRouter } from './workspace/children.trpc';
import { workspaceFilesRouter } from './workspace/files.trpc';
import { workspaceGitRouter } from './workspace/git.trpc';
import { workspaceIdeRouter } from './workspace/ide.trpc';
import { workspaceInitRouter } from './workspace/init.trpc';
import { workspaceRunScriptRouter } from './workspace/run-script.trpc';
import { getWorkspaceWithProjectOrThrow, publicWorkspace } from './workspace/workspace-helpers';

const loggerName = 'workspace-trpc';
const getLogger = (ctx: Context) => ctx.appContext.services.createLogger(loggerName);

function normalizeArchiveError(error: unknown): TRPCError | undefined {
  if (error instanceof ApplicationError) {
    return toTRPCError(error);
  }
  return error instanceof TRPCError ? error : undefined;
}

type ArchiveManyResult =
  | { id: string; success: true }
  | {
      id: string;
      success: false;
      error: string;
      code: TRPCError['code'];
      applicationErrorKind: ReturnType<typeof getApplicationErrorKind>;
    };

/** Archives at once per archiveMany request; each one stops sessions and removes a worktree. */
const ARCHIVE_MANY_CONCURRENCY = 3;

function getApplicationErrorKind(error: unknown) {
  if (error instanceof ApplicationError) {
    return error.kind ?? null;
  }
  if (error instanceof TRPCError && error.cause instanceof ApplicationError) {
    return error.cause.kind ?? null;
  }
  return null;
}

// Zod schema for workspace creation source discriminated union
const workspaceCreationSourceSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('MANUAL'),
      projectId: z.string(),
      name: z.string().min(1),
      nameIsGenerated: z.boolean().optional(),
      description: z.string().optional(),
      branchName: z.string().optional(),
      ratchetEnabled: z.boolean().optional(),
      initialPrompt: z.string().optional(),
      initialAttachments: z.array(AttachmentSchema).optional(),
      startupModePreset: z.enum(['non_interactive', 'plan']).optional(),
      provider: z.nativeEnum(SessionProvider).optional(),
      model: z.string().trim().min(1).optional(),
      codexAccountId: z.string().trim().min(1).optional(),
      claudeAccountId: z.string().trim().min(1).optional(),
      ...sessionLaunchSettingsSchema.shape,
    })
    .strict(),
  z.object({
    type: z.literal('RESUME_BRANCH'),
    projectId: z.string(),
    branchName: z.string().min(1),
    name: z.string().optional(),
    description: z.string().optional(),
    ratchetEnabled: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('GITHUB_ISSUE'),
    projectId: z.string(),
    issueNumber: z.number(),
    issueUrl: z.string(),
    name: z.string().optional(),
    description: z.string().optional(),
    ratchetEnabled: z.boolean().optional(),
    initialPrompt: z.string().optional(),
    startupModePreset: z.enum(['non_interactive', 'plan']).optional(),
    provider: z.nativeEnum(SessionProvider).optional(),
  }),
  z.object({
    type: z.literal('LINEAR_ISSUE'),
    projectId: z.string(),
    issueId: z.string(),
    issueIdentifier: z.string(),
    issueUrl: z.string(),
    name: z.string().optional(),
    description: z.string().optional(),
    ratchetEnabled: z.boolean().optional(),
    initialPrompt: z.string().optional(),
    startupModePreset: z.enum(['non_interactive', 'plan']).optional(),
    provider: z.nativeEnum(SessionProvider).optional(),
  }),
]);

// =============================================================================
// Router
// =============================================================================

export const workspaceCoreRouter = router({
  // The one project-scoped workspace list: rows plus derived state for the
  // sidebar and the Kanban board, which select the fields they render.
  listForProject: publicProcedure
    .input(z.object({ projectId: z.string() }))
    .query(({ ctx, input }) =>
      ctx.appContext.services.workspaceQueryService.listForProject(input.projectId)
    ),

  // Get workspace by ID. Reads the client detail shape, which leaves out the
  // init log, session provider metadata and creation metadata (whose initial
  // attachments can be megabytes of base64) and exposes only `initialPrompt`.
  get: publicProcedure.input(z.object({ id: z.string() })).query(async ({ ctx, input }) => {
    const {
      sessionDomainService,
      sessionLifecycleService,
      workspaceDataService,
      workspaceSnapshotStore,
    } = ctx.appContext.services;
    const workspace = await workspaceDataService.findDetailById(input.id);
    if (!workspace) {
      throw new TRPCError({ code: 'NOT_FOUND', message: `Workspace not found: ${input.id}` });
    }
    const flowState = deriveWorkspaceFlowStateFromWorkspace(workspace);
    const pendingRequests = sessionDomainService.getAllPendingRequests();
    const sessionSummaries = buildWorkspaceSessionSummaries(
      workspace.agentSessions ?? [],
      (id) => sessionLifecycleService.getRuntimeSnapshot(id),
      pendingRequests
    );
    const pendingRequestType = computePendingRequestType(sessionSummaries);
    const derivedState = assembleWorkspaceDerivedState(
      toWorkspaceDerivedStateInput(
        {
          ...workspace,
          hasMergeConflict: workspace.prHasMergeConflict,
          // The live snapshot's Git stats, so this read places the card where
          // the stream does without spawning `git`.
          gitStats: workspaceSnapshotStore.getByWorkspaceId(workspace.id)?.gitStats ?? null,
        },
        {
          sessionSummaries,
          sessionIsWorking: hasWorkingSessionSummary(sessionSummaries),
          pendingRequestType,
          flowState,
        }
      ),
      {
        deriveSidebarStatus: deriveWorkspaceSidebarStatus,
      }
    );
    return {
      ...workspace,
      sessionSummaries,
      kanbanColumn: derivedState.kanbanColumn,
      sidebarStatus: derivedState.sidebarStatus,
      ratchetButtonAnimated: derivedState.ratchetButtonAnimated,
      flowPhase: derivedState.flowPhase,
      ciObservation: derivedState.ciObservation,
      statusReason: derivedState.statusReason,
      pendingRequestType,
    };
  }),

  // Create a new workspace
  create: trustedLocalProcedure
    .input(workspaceCreationSourceSchema)
    .mutation(async ({ ctx, input }) => {
      const { workspace } = await ctx.appContext.services.launchWorkspace(input);

      return publicWorkspace(workspace);
    }),

  // Rename a workspace
  rename: publicProcedure
    .input(z.object({ id: z.string(), name: z.string().trim().min(1).max(255) }))
    .mutation(async ({ ctx, input }) => {
      const { workspaceDataService } = ctx.appContext.services;
      const workspace = await workspaceDataService.findById(input.id);
      if (!workspace) {
        throw new TRPCError({ code: 'NOT_FOUND', message: `Workspace not found: ${input.id}` });
      }
      return ctx.appContext.services.renameWorkspace(input.id, input.name);
    }),

  // Manually associate a GitHub PR URL with a workspace
  attachPR: publicProcedure
    .input(
      z.object({
        id: z.string(),
        prUrl: z
          .string()
          .trim()
          .regex(
            /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+$/,
            'Must be a valid GitHub PR URL (https://github.com/owner/repo/pull/N)'
          ),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { prSnapshotService, workspaceDataService } = ctx.appContext.services;
      const workspace = await workspaceDataService.findById(input.id);
      if (!workspace) {
        throw new TRPCError({ code: 'NOT_FOUND', message: `Workspace not found: ${input.id}` });
      }
      const result = await prSnapshotService.attachAndRefreshPR(input.id, input.prUrl);
      if (!result.success && result.reason === 'workspace_not_found') {
        throw new TRPCError({ code: 'NOT_FOUND', message: `Workspace not found: ${input.id}` });
      }
      // A retained association succeeds even when its initial GitHub refresh fails.
      if (!result.success && result.reason !== 'fetch_failed' && !result.prId) {
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Failed to attach PR' });
      }
      const updatedWorkspace = await workspaceDataService.findById(input.id);
      if (!updatedWorkspace) {
        throw new TRPCError({ code: 'NOT_FOUND', message: `Workspace not found: ${input.id}` });
      }
      return {
        ...updatedWorkspace,
        attachedPrId: result.prId,
        prSyncStatus: result.success ? ('synced' as const) : ('pending' as const),
      };
    }),

  detachPR: publicProcedure
    .input(z.object({ workspaceId: z.string(), prId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const { prSnapshotService } = ctx.appContext.services;
      const { removed } = await prSnapshotService.detachPR(input);
      return { removed };
    }),

  // Toggle workspace-level ratcheting
  toggleRatcheting: publicProcedure
    .input(
      z.object({
        workspaceId: z.string(),
        enabled: z.boolean(),
        recipientSessionId: z.string().nullable().optional(),
        deliveryMode: prDeliveryModeSchema.optional(),
        resume: z.boolean().optional(),
        expectedBindingRevision: z.number().int().nonnegative().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { ratchetService } = ctx.appContext.services;
      const result = await ratchetService.setWorkspaceRatcheting(
        input.workspaceId,
        input.enabled,
        input
      );
      if (result.status === 'updated' && input.enabled) {
        void ratchetService
          .checkWorkspaceById(input.workspaceId)
          .catch((error) => getLogger(ctx).warn('Background PR check failed', { error }));
      }
      return result;
    }),

  // Discard quarantined PR deliveries; their evidence is kept and nothing is resent.
  discardBlockedPRDeliveries: trustedLocalProcedure
    .input(z.object({ workspaceId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const { ratchetService } = ctx.appContext.services;
      const result = await ratchetService.discardBlockedPRDeliveries(input.workspaceId);
      if (result.discarded) {
        void ratchetService
          .wakePendingEvents(input.workspaceId)
          .catch((error) => getLogger(ctx).warn('PR delivery wake deferred', { error }));
      }
      return result;
    }),

  // Update workspace provider defaults (session + ratchet).
  updateProviderDefaults: publicProcedure
    .input(
      z.object({
        workspaceId: z.string(),
        defaultSessionProvider: z.nativeEnum(WorkspaceProviderSelection).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return publicWorkspace(
          await ctx.appContext.services.workspaceDataService.update(input.workspaceId, {
            defaultSessionProvider: input.defaultSessionProvider,
          })
        );
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'P2025') {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `Workspace not found: ${input.workspaceId}`,
          });
        }
        throw error;
      }
    }),

  // Archive a workspace
  archive: publicProcedure
    .input(z.object({ id: z.string(), removeGitIndexLock: z.literal(true).optional() }))
    .mutation(async ({ ctx, input }) => {
      const { archiveWorkspace, workspaceDataService } = ctx.appContext.services;
      const workspace = await getWorkspaceWithProjectOrThrow(workspaceDataService, input.id);
      return publicWorkspace(
        await archiveWorkspace(
          workspace,
          input.removeGitIndexLock ? { removeGitIndexLock: true } : {},
          ctx.appContext.services
        )
      );
    }),

  // Archive the workspaces the user chose. Each ID is checked against the
  // project and archived through archiveWorkspace, a few at a time; one
  // failure does not stop the rest, and each ID gets its own result.
  archiveMany: publicProcedure
    .input(
      z.object({
        projectId: z.string().min(1),
        ids: z.array(z.string().min(1)).min(1).max(ARCHIVE_MANY_MAX_IDS),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const logger = getLogger(ctx);
      const { archiveWorkspace, workspaceDataService } = ctx.appContext.services;
      const { projectId } = input;
      const ids = [...new Set(input.ids)];
      logger.info('Archiving selected workspaces', { projectId, count: ids.length });

      const limit = createConcurrencyLimit(ARCHIVE_MANY_CONCURRENCY);
      const results = await Promise.all(
        ids.map((workspaceId) =>
          limit(async (): Promise<ArchiveManyResult> => {
            try {
              const workspace = await getWorkspaceWithProjectOrThrow(
                workspaceDataService,
                workspaceId
              );
              if (workspace.projectId !== projectId) {
                throw new TRPCError({
                  code: 'NOT_FOUND',
                  message: `Workspace not found in this project: ${workspaceId}`,
                });
              }
              await archiveWorkspace(workspace, {}, ctx.appContext.services);
              return { id: workspaceId, success: true };
            } catch (error) {
              const mappedError = normalizeArchiveError(error);
              logger.error('Failed to archive a selected workspace', {
                workspaceId,
                error: error instanceof Error ? error.message : String(error),
              });
              return {
                id: workspaceId,
                success: false,
                error: error instanceof Error ? error.message : String(error),
                code: mappedError?.code ?? 'INTERNAL_SERVER_ERROR',
                applicationErrorKind: getApplicationErrorKind(error),
              };
            }
          })
        )
      );

      return { results, total: ids.length };
    }),

  // Delete a workspace
  delete: publicProcedure.input(z.object({ id: z.string() })).mutation(({ ctx, input }) => {
    const logger = getLogger(ctx);
    const {
      cleanupWorkspaceRuntimeResources,
      withArchiveExcluded,
      workspaceDataService,
      worktreeLifecycleService,
    } = ctx.appContext.services;
    // Clean up after an archive of this workspace in flight, never alongside one.
    return withArchiveExcluded(input.id, async () => {
      const workspace = await getWorkspaceWithProjectOrThrow(workspaceDataService, input.id);
      return ctx.appContext.services.workspaceActivityService.withNotificationsSuppressed(
        input.id,
        async () => {
          // Clean up running sessions, terminals, and dev processes before deleting
          await cleanupWorkspaceRuntimeResources(
            input.id,
            ctx.appContext.services,
            'delete',
            workspace
          );
          ctx.appContext.services.runScriptService.evictWorkspaceBuffers(input.id);

          try {
            await worktreeLifecycleService.cleanupWorkspaceWorktree(workspace, {});
          } catch (error) {
            logger.error('Failed to cleanup workspace worktree before delete', {
              workspaceId: workspace.id,
              error: error instanceof Error ? error.message : String(error),
            });
          }

          const deletedSessions =
            await ctx.appContext.services.sessionDataService.findAgentSessionsByWorkspaceId(
              input.id
            );
          const result = publicWorkspace(await workspaceDataService.delete(input.id));
          for (const session of deletedSessions) {
            ctx.appContext.services.sessionDomainService.forgetProviderHistoryIdentity(session.id);
          }
          ctx.appContext.services.cleanupWorkspaceScopedCaches(input.id);
          return result;
        }
      );
    });
  }),

  // Refresh factory-factory.json configuration for all workspaces
  refreshFactoryConfigs: trustedLocalProcedure
    .input(z.object({ projectId: z.string() }))
    .mutation(({ ctx, input }) =>
      ctx.appContext.services.runScriptConfigPersistenceService.refreshFactoryConfigs(
        input.projectId
      )
    ),

  // Get factory-factory.json configuration for a project
  getFactoryConfig: publicProcedure
    .input(z.object({ projectId: z.string() }))
    .query(({ ctx, input }) =>
      ctx.appContext.services.runScriptConfigPersistenceService.getFactoryConfig(input.projectId)
    ),

  // Sync PR status for a workspace. Automatic (throttled) unless `force` marks an
  // explicit user request that must read GitHub immediately.
  syncPRStatus: publicProcedure
    .input(z.object({ workspaceId: z.string(), force: z.boolean().optional() }))
    .mutation(async ({ ctx, input }) => {
      const { fireLifecycleNotification, workspaceQueryService } = ctx.appContext.services;
      const result = await workspaceQueryService.syncPRStatus(input.workspaceId, {
        force: input.force ?? false,
      });
      if (result.success && result.prState && result.previousPrState !== result.prState) {
        const { prState } = result;
        if (prState === 'MERGED') {
          fireLifecycleNotification(input.workspaceId, 'The pull request has been merged.').catch(
            () => undefined
          );
        }
      }
      return result;
    }),

  // Sync PR status for all workspaces in a project. Automatic (throttled) unless
  // `force` marks an explicit user request that must read GitHub immediately.
  syncAllPRStatuses: publicProcedure
    .input(z.object({ projectId: z.string(), force: z.boolean().optional() }))
    .mutation(({ ctx, input }) =>
      ctx.appContext.services.workspaceQueryService.syncAllPRStatuses(input.projectId, {
        force: input.force ?? false,
      })
    ),

  // Check if workspace branch has changes relative to the project's default branch
  hasChanges: publicProcedure
    .input(z.object({ workspaceId: z.string() }))
    .query(({ ctx, input }) =>
      ctx.appContext.services.workspaceQueryService.hasChanges(input.workspaceId)
    ),
});

export const workspaceRouter = mergeRouters(
  workspaceCoreRouter,
  workspaceChildrenRouter,
  workspaceFilesRouter,
  workspaceChatImagesRouter,
  workspaceGitRouter,
  workspaceIdeRouter,
  workspaceInitRouter,
  workspaceRunScriptRouter
);
