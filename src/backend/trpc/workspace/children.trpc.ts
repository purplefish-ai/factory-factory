import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { buildChildReviewStatuses, describeChildAgent } from '@/backend/lib/child-review-status';
import {
  buildWorkspaceSessionSummaries,
  hasWorkingSessionSummary,
} from '@/backend/lib/session-summaries';
import { assembleWorkspaceDerivedState } from '@/backend/lib/workspace-derived-state';
import {
  computePendingRequestType,
  toWorkspaceDerivedStateInput,
} from '@/backend/services/workspace';
import { publicProcedure, router, trustedLocalProcedure } from '@/backend/trpc/trpc';
import { ADVERSARIAL_REVIEW_WORKFLOW } from '@/shared/adversarial-review';
import { deriveWorkspaceSidebarStatus } from '@/shared/core';
import {
  ackMailInputSchema,
  unreadMailCountsInputSchema,
  unreadMailCountsResultSchema,
  listMailInputSchema,
  readMailInputSchema,
  workspaceMailSendMetadataSchema,
} from '@/shared/workspace-mail';
import { publicWorkspace } from './workspace-helpers';

export const workspaceChildrenRouter = router({
  createChild: trustedLocalProcedure
    .input(
      z.object({
        parentWorkspaceId: z.string(),
        projectId: z.string(),
        name: z.string().min(1),
        description: z.string().optional(),
        initialPrompt: z.string().optional(),
        reportBackOn: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = await ctx.appContext.services.createChildWorkspace(input);
      return {
        workspaceId,
        initQueuePosition: ctx.appContext.services.getWorkspaceInitQueuePosition(workspaceId),
      };
    }),

  listChildren: publicProcedure
    .input(z.object({ parentWorkspaceId: z.string() }))
    .query(async ({ ctx, input }) => {
      const { services } = ctx.appContext;
      const {
        sessionDomainService,
        sessionLifecycleService,
        workspaceRelationshipsService,
        workspaceSnapshotStore,
      } = services;
      const children = await workspaceRelationshipsService.findChildrenWithStatus(
        input.parentWorkspaceId
      );
      const pendingRequests = sessionDomainService.getAllPendingRequests();

      const queueState = services.childReviews.queueState();

      return children.map((child) => {
        const sessionSummaries = buildWorkspaceSessionSummaries(
          child.agentSessions,
          (id) => sessionLifecycleService.getRuntimeSnapshot(id),
          pendingRequests
        );
        // Derived on read through the same function workspace.get uses. The
        // query already loads each child with its sessions, so this does not
        // wait on the snapshot store having an entry.
        const derivedState = assembleWorkspaceDerivedState(
          toWorkspaceDerivedStateInput(
            {
              ...child,
              hasMergeConflict: child.prHasMergeConflict,
              gitStats: workspaceSnapshotStore.getByWorkspaceId(child.id)?.gitStats ?? null,
            },
            {
              sessionSummaries,
              sessionIsWorking: hasWorkingSessionSummary(sessionSummaries),
              pendingRequestType: computePendingRequestType(sessionSummaries),
            }
          ),
          { deriveSidebarStatus: deriveWorkspaceSidebarStatus }
        );

        const agentSummaries = sessionSummaries.filter(
          (session) => session.workflow !== ADVERSARIAL_REVIEW_WORKFLOW
        );

        return {
          id: child.id,
          name: child.name,
          description: child.description,
          status: child.status,
          prs: child.prs,
          prSummary: child.prSummary,
          prState: child.prState,
          prUrl: child.prUrl,
          kanbanColumn: derivedState.kanbanColumn,
          // What the child's own agent is doing, from its sessions only: a
          // running review is the reviewer's work, and PR or CI state belongs
          // to the workspace. The board column above still counts reviews.
          agentStatus: describeChildAgent({
            isWorking: hasWorkingSessionSummary(agentSummaries),
            needsUser: computePendingRequestType(agentSummaries) !== null,
          }),
          reviews: buildChildReviewStatuses(child, queueState, services.childReviews.recentReview),
          projectId: child.projectId,
          projectName: child.project.name,
          projectSlug: child.project.slug,
          createdAt: child.createdAt,
        };
      });
    }),

  getParent: publicProcedure
    .input(z.object({ childWorkspaceId: z.string() }))
    .query(async ({ ctx, input }) => {
      const { workspaceRelationshipsService } = ctx.appContext.services;
      const parent = await workspaceRelationshipsService.findParent(input.childWorkspaceId);
      if (!parent) {
        return null;
      }
      return {
        id: parent.id,
        name: parent.name,
        projectId: parent.projectId,
        projectName: parent.project.name,
        projectSlug: parent.project.slug,
      };
    }),

  sendMessageToParent: publicProcedure
    .input(
      z.object({
        childWorkspaceId: z.string(),
        message: z.string().min(1),
        ...workspaceMailSendMetadataSchema.shape,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { deliverWorkspaceNotification, workspaceDataService } = ctx.appContext.services;
      const child = await workspaceDataService.findByIdWithProject(input.childWorkspaceId);
      if (!child) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `Workspace not found: ${input.childWorkspaceId}`,
        });
      }
      if (!child.parentWorkspaceId) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'This workspace has no parent',
        });
      }

      return deliverWorkspaceNotification({
        direction: 'CHILD_TO_PARENT',
        targetWorkspaceId: child.parentWorkspaceId,
        sourceWorkspace: {
          id: child.id,
          name: child.name,
          projectName: child.project.name,
        },
        message: input.message,
        ...workspaceMailSendMetadataSchema.parse(input),
        buildUiEvent: ({ sourceWorkspace, message, timestamp }) => ({
          type: 'child_workspace_update',
          childWorkspaceId: sourceWorkspace.id,
          childWorkspaceName: sourceWorkspace.name,
          childProjectName: sourceWorkspace.projectName,
          text: message,
          timestamp,
        }),
      });
    }),

  sendMessageToChild: publicProcedure
    .input(
      z.object({
        parentWorkspaceId: z.string(),
        childWorkspaceId: z.string(),
        message: z.string().min(1),
        ...workspaceMailSendMetadataSchema.shape,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { deliverWorkspaceNotification, workspaceDataService } = ctx.appContext.services;
      const child = await workspaceDataService.findByIdWithProject(input.childWorkspaceId);
      if (!child) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `Workspace not found: ${input.childWorkspaceId}`,
        });
      }
      if (child.parentWorkspaceId !== input.parentWorkspaceId) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'The specified child workspace does not belong to this parent',
        });
      }

      const parent = await workspaceDataService.findByIdWithProject(input.parentWorkspaceId);
      if (!parent) {
        return { delivered: false };
      }

      return deliverWorkspaceNotification({
        direction: 'PARENT_TO_CHILD',
        targetWorkspaceId: child.id,
        sourceWorkspace: {
          id: parent.id,
          name: parent.name,
          projectName: parent.project.name,
        },
        message: input.message,
        ...workspaceMailSendMetadataSchema.parse(input),
        buildUiEvent: ({ sourceWorkspace, message, timestamp }) => ({
          type: 'parent_workspace_update',
          parentWorkspaceId: sourceWorkspace.id,
          parentWorkspaceName: sourceWorkspace.name,
          parentProjectName: sourceWorkspace.projectName,
          text: message,
          timestamp,
        }),
      });
    }),

  archiveChild: publicProcedure
    .input(
      z.object({
        parentWorkspaceId: z.string(),
        childWorkspaceId: z.string(),
        removeGitIndexLock: z.literal(true).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { archiveWorkspace, workspaceDataService } = ctx.appContext.services;
      const child = await workspaceDataService.findByIdWithProject(input.childWorkspaceId);
      if (!child) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `Workspace not found: ${input.childWorkspaceId}`,
        });
      }
      if (child.parentWorkspaceId !== input.parentWorkspaceId) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'The specified child workspace does not belong to this parent',
        });
      }
      return publicWorkspace(
        await archiveWorkspace(
          child,
          input.removeGitIndexLock ? { removeGitIndexLock: true } : {},
          ctx.appContext.services
        )
      );
    }),

  wakeChildren: trustedLocalProcedure
    .input(
      z.object({
        parentWorkspaceId: z.string(),
        childWorkspaceIds: z.array(z.string().min(1)).min(1).max(50).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { wakeChildWorkspaceMail, workspaceDataService } = ctx.appContext.services;
      if (!(await workspaceDataService.findByIdWithProject(input.parentWorkspaceId))) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `Workspace not found: ${input.parentWorkspaceId}`,
        });
      }
      return wakeChildWorkspaceMail({
        parentWorkspaceId: input.parentWorkspaceId,
        ...(input.childWorkspaceIds && { childWorkspaceIds: input.childWorkspaceIds }),
      });
    }),

  unreadMailCounts: trustedLocalProcedure
    .input(unreadMailCountsInputSchema)
    .output(unreadMailCountsResultSchema)
    .query(({ ctx, input }) =>
      ctx.appContext.services.workspaceNotificationService.unreadCountsForProject(input)
    ),

  listMail: trustedLocalProcedure
    .input(listMailInputSchema)
    .query(({ ctx, input }) =>
      ctx.appContext.services.workspaceNotificationService.listMail(input)
    ),

  readMail: trustedLocalProcedure
    .input(readMailInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.appContext.services.workspaceNotificationService.readMail(input)
    ),

  ackMail: trustedLocalProcedure.input(ackMailInputSchema).mutation(async ({ ctx, input }) => {
    const result = await ctx.appContext.services.workspaceNotificationService.ackMail(input);
    // The inbox ACK is durable before attempting a new body-free wake. Recovery
    // owns retries; do not wait for the recipient's next complete agent turn.
    void ctx.appContext.services.recoverWorkspaceMail(input.workspaceId).catch((error: unknown) => {
      ctx.appContext.services
        .createLogger('workspace-mail')
        .warn('Mail wake recovery deferred after acknowledgement', {
          workspaceId: input.workspaceId,
          error,
        });
    });
    return result;
  }),

  retryMailWake: trustedLocalProcedure
    .input(z.object({ workspaceId: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const retried = await ctx.appContext.services.workspaceNotificationService.retryWake(input);
      if (retried) {
        void ctx.appContext.services
          .recoverWorkspaceMail(input.workspaceId)
          .catch((error: unknown) => {
            ctx.appContext.services
              .createLogger('workspace-mail')
              .warn('Explicit mail retry deferred', { workspaceId: input.workspaceId, error });
          });
      }
      return { retried };
    }),

  getPendingNotificationCount: publicProcedure
    .input(z.object({ workspaceId: z.string() }))
    .query(({ ctx, input }) =>
      ctx.appContext.services.workspaceNotificationService.countPending(input.workspaceId)
    ),
});
