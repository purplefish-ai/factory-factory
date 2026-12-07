import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { toError } from '@/backend/lib/error-utils';
import type { WorkspaceWithProject } from '@/backend/orchestration/types';
import { getWorkspaceInitPolicy } from '@/backend/services/workspace';
import { type Context, publicProcedure, router, trustedLocalProcedure } from '@/backend/trpc/trpc';
import type { WorkspaceInitGuard } from '@/shared/workspace-init-retry';

const getLogger = (ctx: Context) => ctx.appContext.services.createLogger('workspace-init-trpc');

function maxRetriesExceededError(maxRetries: number) {
  return new TRPCError({
    code: 'TOO_MANY_REQUESTS',
    message: `Maximum retry attempts (${maxRetries}) exceeded`,
  });
}

async function retryFailedWorkspaceWithExistingWorktree(
  ctx: Context,
  workspace: WorkspaceWithProject,
  maxRetries: number,
  guard?: WorkspaceInitGuard
) {
  const { initializeWorkspaceWorktree, workspaceStateMachine } = ctx.appContext.services;
  const logger = getLogger(ctx);
  const updatedWorkspace = await workspaceStateMachine.startProvisioning(workspace.id, {
    maxRetries,
    ...(guard && { guard }),
  });
  if (!updatedWorkspace) {
    throw maxRetriesExceededError(maxRetries);
  }

  // Re-run full initialization orchestration in the background. The orchestrator
  // reuses the existing worktree, runs the full setup/startup pipeline, and
  // restores terminal/session state without blocking tRPC.
  initializeWorkspaceWorktree(workspace.id, {
    branchName: workspace.branchName ?? undefined,
    provisioningAlreadyStarted: true,
    priority: 'interactive',
    ...(guard && { guard }),
  }).catch((error) => {
    logger.error(
      'Unexpected error during background workspace initialization retry',
      toError(error),
      {
        workspaceId: workspace.id,
      }
    );
  });
}

async function retryWorkspaceWithoutWorktree(
  ctx: Context,
  workspace: WorkspaceWithProject,
  useExistingBranch: boolean | undefined,
  maxRetries: number,
  guard?: WorkspaceInitGuard
) {
  const { initializeWorkspaceWorktree, workspaceStateMachine, worktreeLifecycleService } =
    ctx.appContext.services;
  const logger = getLogger(ctx);
  // Persist the init mode before transitioning, so a failure here cannot leave
  // the workspace restarted without an initialization queued.
  const resumeMode =
    useExistingBranch ?? (await worktreeLifecycleService.getInitMode(workspace.id));
  await guard?.check();
  guard?.assertCurrent();
  if (resumeMode !== undefined) {
    await worktreeLifecycleService.setInitMode(
      workspace.id,
      resumeMode,
      ...(guard ? ([guard] as const) : [])
    );
  }
  // FAILED resets to NEW so initializeWorkspaceWorktree starts provisioning
  // itself. READY cannot return to NEW, so it starts provisioning here.
  const isFailed = workspace.status === 'FAILED';
  const restartedWorkspace = isFailed
    ? await workspaceStateMachine.resetToNew(
        workspace.id,
        maxRetries,
        ...(guard ? ([guard] as const) : [])
      )
    : await workspaceStateMachine.startProvisioningFromReady(
        workspace.id,
        maxRetries,
        ...(guard ? ([guard] as const) : [])
      );
  if (!restartedWorkspace) {
    throw maxRetriesExceededError(maxRetries);
  }
  // Run full initialization (creates worktree + runs startup script)
  initializeWorkspaceWorktree(workspace.id, {
    branchName: workspace.branchName ?? undefined,
    useExistingBranch: resumeMode,
    ...(guard && { guard }),
    ...(!isFailed && { provisioningAlreadyStarted: true }),
    priority: 'interactive',
  }).catch((error) => {
    logger.error('Unexpected error during background workspace initialization', toError(error), {
      workspaceId: workspace.id,
    });
  });
}

/** The READY+warning workspace still matches what the retry was requested for. */
function isUnchangedReadyWarning(
  current: WorkspaceWithProject | null | undefined,
  requested: WorkspaceWithProject,
  worktreePath: string
): current is WorkspaceWithProject {
  return (
    current?.status === 'READY' &&
    current.worktreePath === worktreePath &&
    current.initRetryCount === requested.initRetryCount &&
    current.initErrorMessage === requested.initErrorMessage
  );
}

async function retryReadyWorkspaceWithWarning(
  ctx: Context,
  requested: WorkspaceWithProject,
  worktreePath: string,
  maxRetries: number,
  endSlotExpectation: () => void,
  onStarted: () => void,
  guard?: WorkspaceInitGuard
) {
  const {
    factoryConfigService,
    workspaceDataService,
    workspaceStateMachine,
    executeStartupScriptPipeline,
    retryQueuedDispatchAfterWorkspaceReady,
    workspaceInitQueue,
  } = ctx.appContext.services;
  // The slot covers the setup scripts only: the dispatch below can run a whole
  // agent turn, which must not hold up every other workspace's setup.
  endSlotExpectation();
  const slot = await workspaceInitQueue.acquire({
    workspaceId: requested.id,
    priority: 'interactive',
  });
  try {
    await guard?.check();
    guard?.assertCurrent();
    // Read after the wait: the workspace may have changed while queued.
    const workspace = await workspaceDataService.findByIdWithProject(requested.id);
    if (!isUnchangedReadyWarning(workspace, requested, worktreePath)) {
      return;
    }
    await guard?.check();
    guard?.assertCurrent();
    // Read config before state transition so a readConfig failure
    // doesn't leave the workspace stuck in PROVISIONING.
    const factoryConfig = await factoryConfigService.readConfig(worktreePath);

    const updatedWorkspace = await workspaceStateMachine.startProvisioningFromReady(
      workspace.id,
      maxRetries,
      ...(guard ? ([guard] as const) : [])
    );
    if (!updatedWorkspace) {
      throw maxRetriesExceededError(maxRetries);
    }

    onStarted();

    try {
      const startupScriptPipelineResult = await executeStartupScriptPipeline({
        workspaceId: workspace.id,
        workspaceWithProject: workspace,
        worktreePath,
        factoryConfig,
        ...(guard && { guard }),
      });

      if (!startupScriptPipelineResult.handled) {
        await workspaceStateMachine.markReady(
          workspace.id,
          ...(guard ? ([{ guard }] as const) : [])
        );
      }
    } catch (error) {
      getLogger(ctx).error('Workspace setup retry failed', toError(error), {
        workspaceId: workspace.id,
      });
      await workspaceStateMachine.markReadyWithWarning(
        workspace.id,
        `Setup retry failed: ${toError(error).message}`,
        ...(guard ? ([guard] as const) : [])
      );
      return;
    }
  } finally {
    slot.release();
  }

  if (guard) {
    await retryQueuedDispatchAfterWorkspaceReady(requested.id, null, undefined, guard);
  } else {
    await retryQueuedDispatchAfterWorkspaceReady(requested.id, null);
  }
}

// =============================================================================
// Router
// =============================================================================

export const workspaceInitRouter = router({
  // Get workspace initialization status
  getInitStatus: publicProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      const { workspaceDataService } = ctx.appContext.services;
      // Polled every second during setup, so read only the fields reported here.
      const workspace = await workspaceDataService.findInitStatus(input.id);
      if (!workspace) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `Workspace not found: ${input.id}`,
        });
      }

      const initPolicy = getWorkspaceInitPolicy(workspace);

      return {
        retryAvailability: await ctx.appContext.services.readWorkspaceRetryAvailability(workspace),
        status: workspace.status,
        initErrorMessage: workspace.initErrorMessage,
        archiveIncomplete: workspace.archiveIncomplete,
        initOutput: workspace.initOutput,
        initStartedAt: workspace.initStartedAt,
        initCompletedAt: workspace.initCompletedAt,
        phase: initPolicy.phase,
        chatBanner: initPolicy.banner,
        hasWorktreePath: !!workspace.worktreePath,
        /** Initializations ahead in the provisioning queue; null when not waiting. */
        initQueuePosition: ctx.appContext.services.getWorkspaceInitQueuePosition(workspace.id),
        /** An initialization is queued or running here, so the status can still change. */
        initPending: ctx.appContext.services.isWorkspaceInitializationPending(workspace.id),
      };
    }),

  // Retry failed initialization
  retryInit: trustedLocalProcedure
    .input(z.object({ id: z.string(), useExistingBranch: z.boolean().optional() }))
    .mutation(async ({ ctx, input }) => {
      const { workspaceDataService } = ctx.appContext.services;
      const workspace = await workspaceDataService.findByIdWithProject(input.id);
      if (!workspace?.project) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `Workspace not found: ${input.id}`,
        });
      }

      const isRetryableFromFailed = workspace.status === 'FAILED';
      const isRetryableFromReadyWarning =
        workspace.status === 'READY' && !!workspace.initErrorMessage;
      // The init policy blocks a READY workspace whose worktree is missing and
      // offers retry, which recreates the worktree.
      const isRetryableFromReadyWithoutWorktree =
        workspace.status === 'READY' && !workspace.worktreePath;

      if (
        !(
          isRetryableFromFailed ||
          isRetryableFromReadyWarning ||
          isRetryableFromReadyWithoutWorktree
        )
      ) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Can only retry failed, setup-warning, or missing-worktree initializations',
        });
      }

      // The worktree may be partly removed; only archiving again may follow.
      if (isRetryableFromFailed && workspace.archiveIncomplete) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'The archive did not finish. Archive the workspace again to finish.',
        });
      }

      const guard = await ctx.appContext.services.captureWorkspaceRetryGuard(workspace);
      const maxRetries = 3;

      // If worktree wasn't created (early failure) or is missing, re-run full initialization
      if (!workspace.worktreePath) {
        await retryWorkspaceWithoutWorktree(
          ctx,
          workspace,
          input.useExistingBranch,
          maxRetries,
          guard
        );
        return workspaceDataService.findById(input.id);
      }

      // READY+warning: workspace is functional but setup script failed.
      // Retry by re-running the full startup script pipeline.
      if (isRetryableFromReadyWarning) {
        const worktreePath = workspace.worktreePath;
        const { enqueueWorkspaceInitializationTask, expectWorkspaceSlotRequest } =
          ctx.appContext.services;
        // Report a queue position while it waits in the tail, before it asks for a slot.
        const endSlotExpectation = expectWorkspaceSlotRequest(workspace.id, 'interactive');
        const started = Promise.withResolvers<undefined>();
        let provisioningStarted = false;
        const task = enqueueWorkspaceInitializationTask(workspace.id, async () => {
          await guard?.check();
          guard?.assertCurrent();
          const current = await workspaceDataService.findByIdWithProject(workspace.id);
          if (!isUnchangedReadyWarning(current, workspace, worktreePath)) {
            return;
          }
          await guard?.check();
          guard?.assertCurrent();
          await retryReadyWorkspaceWithWarning(
            ctx,
            current,
            worktreePath,
            maxRetries,
            endSlotExpectation,
            () => {
              provisioningStarted = true;
              started.resolve(undefined);
            },
            guard
          );
        }).finally(endSlotExpectation);

        // Report admission errors to the caller. Once provisioning starts, status
        // polling reports progress while the queue still owns the background work.
        void task.then(
          () => started.resolve(undefined),
          (error) => {
            if (!provisioningStarted) {
              started.reject(error);
              return;
            }
            getLogger(ctx).error('Unexpected error during background setup retry', toError(error), {
              workspaceId: workspace.id,
            });
          }
        );
        await started.promise;

        return workspaceDataService.findById(input.id);
      }

      await retryFailedWorkspaceWithExistingWorktree(ctx, workspace, maxRetries, guard);

      return workspaceDataService.findById(input.id);
    }),
});
