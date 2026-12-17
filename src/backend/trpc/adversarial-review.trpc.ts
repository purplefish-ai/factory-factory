/**
 * Adversarial Review tRPC Router
 *
 * Triggers an on-demand review of a workspace's open PR using the
 * Admin-configured reviewer provider/model. See
 * docs/decisions/2026-09-30-adversarial-reviews-comment-with-an-authenticated-marker.md.
 */

import { z } from 'zod';
import { router, trustedLocalProcedure } from './trpc';

export const adversarialReviewRouter = router({
  trigger: trustedLocalProcedure
    .input(z.object({ workspaceId: z.string(), prId: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      return await ctx.appContext.services.triggerAdversarialReview(input.workspaceId, input.prId);
    }),

  /**
   * Queues a review of the open PRs on a parent's children (all, chosen
   * children, or chosen PRs) and answers per PR right away; outcomes arrive as
   * parent mail.
   */
  triggerForChildren: trustedLocalProcedure
    .input(
      z.object({
        parentWorkspaceId: z.string(),
        childWorkspaceIds: z.array(z.string()).min(1).max(50).optional(),
        prIds: z.array(z.string()).min(1).max(100).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return await ctx.appContext.services.triggerReviewsForChildren(input);
    }),
});
