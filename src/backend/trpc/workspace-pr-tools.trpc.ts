import { TRPCError } from '@trpc/server';
import {
  linkPullRequestInputSchema,
  linkPullRequestResultSchema,
  listLinkedPullRequestsInputSchema,
  listLinkedPullRequestsResultSchema,
} from '@/shared/workspace-pr-tools';
import { type Context, router, trustedLocalProcedure } from './trpc';

function requireCurrent(isCurrent: () => boolean): void {
  if (!isCurrent()) {
    throw new TRPCError({
      code: 'UNAUTHORIZED',
      message: 'Workspace PR tools require an active runtime.',
    });
  }
}

function authorize(ctx: Context) {
  const runtime = ctx.appContext.services.workspacePrMcpGrants?.authorize(
    ctx.workspaceMcpAuthorization
  );
  if (!runtime) {
    throw new TRPCError({
      code: 'UNAUTHORIZED',
      message: 'Workspace PR tools require an active runtime.',
    });
  }
  return runtime;
}

export const workspacePrToolsRouter = router({
  link: trustedLocalProcedure
    .input(linkPullRequestInputSchema)
    .output(linkPullRequestResultSchema)
    .mutation(async ({ ctx, input: { url } }) => {
      const { workspaceId, isCurrent } = authorize(ctx);
      const { workspaceDataService, prSnapshotService } = ctx.appContext.services;
      const workspace = await workspaceDataService.findWorktreeContext(workspaceId);
      requireCurrent(isCurrent);
      if (!workspace?.worktreePath) {
        return { url, outcome: 'workspace_unavailable' as const };
      }
      const result = await prSnapshotService.attachToolDiscoveredPRAndRefresh(
        workspaceId,
        workspace.worktreePath,
        url,
        isCurrent
      );
      if (result.outcome === 'workspace_unavailable') {
        requireCurrent(isCurrent);
      }
      return { url, ...result };
    }),
  list: trustedLocalProcedure
    .input(listLinkedPullRequestsInputSchema)
    .output(listLinkedPullRequestsResultSchema)
    .query(async ({ ctx, input: { cursor, limit } }) => {
      const { workspaceId, isCurrent } = authorize(ctx);
      const rows = await ctx.appContext.services.workspacePrSnapshotService.listLinkedPage(
        workspaceId,
        cursor ? { cursor, limit } : { limit }
      );
      requireCurrent(isCurrent);
      const items = rows.slice(0, limit).map(({ id, syncedAt, ...row }) => ({
        ...row,
        prId: id,
        syncStatus: syncedAt ? ('synced' as const) : ('pending' as const),
      }));
      return { items, nextCursor: rows.length > limit ? (items.at(-1)?.prId ?? null) : null };
    }),
});
