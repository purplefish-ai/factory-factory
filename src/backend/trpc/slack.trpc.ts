import { z } from 'zod';
import {
  slackClearAppTokenInputSchema,
  slackConnectInputSchema,
  slackConnectionSummarySchema,
  slackConnectionTestSchema,
  slackFollowupHistoryItemSchema,
  slackSetAppTokenInputSchema,
} from '@/shared/slack-connection';
import { router, trustedLocalProcedure } from './trpc';

const connectionInput = z.strictObject({ id: z.string().min(1) });
export const slackRouter = router({
  list: trustedLocalProcedure
    .output(z.array(slackConnectionSummarySchema))
    .query(({ ctx }) => ctx.appContext.services.slackConnectionService.list()),
  channels: trustedLocalProcedure
    .input(
      z.strictObject({
        connectionId: z.string().min(1).max(256),
        cursor: z.string().max(1000).optional(),
        direction: z.literal('forward').optional(),
      })
    )
    .output(
      z.strictObject({
        channels: z.array(z.strictObject({ id: z.string(), name: z.string() })),
        nextCursor: z.string().nullable(),
      })
    )
    .query(({ ctx, input }) =>
      ctx.appContext.services.slackConnectionService.channels(input.connectionId, input.cursor)
    ),
  followupHistory: trustedLocalProcedure
    .output(z.array(slackFollowupHistoryItemSchema).max(20))
    .query(async ({ ctx }) => {
      const items = await ctx.appContext.services.slackFollowupInbox.recentReasons();
      return items.map(({ id, channelId, status, reason, createdAt }) => ({
        id,
        channelId,
        status: slackFollowupHistoryItemSchema.shape.status.parse(status),
        reason,
        createdAt: createdAt.toISOString(),
      }));
    }),
  connect: trustedLocalProcedure
    .input(slackConnectInputSchema)
    .output(slackConnectionSummarySchema)
    .mutation(({ ctx, input }) => ctx.appContext.services.slackConnectionService.connect(input)),
  test: trustedLocalProcedure
    .input(connectionInput)
    .output(slackConnectionTestSchema)
    .mutation(({ ctx, input }) => ctx.appContext.services.slackConnectionService.test(input.id)),
  disconnect: trustedLocalProcedure
    .input(connectionInput)
    .mutation(({ ctx, input }) =>
      ctx.appContext.services.slackConnectionService.disconnect(input.id)
    ),
  setAppToken: trustedLocalProcedure
    .input(slackSetAppTokenInputSchema)
    .output(slackConnectionSummarySchema)
    .mutation(({ ctx, input }) =>
      ctx.appContext.services.slackConnectionService.setAppToken(input)
    ),
  clearAppToken: trustedLocalProcedure
    .input(slackClearAppTokenInputSchema)
    .output(slackConnectionSummarySchema)
    .mutation(({ ctx, input }) =>
      ctx.appContext.services.slackConnectionService.clearAppToken(input.connectionId)
    ),
});
