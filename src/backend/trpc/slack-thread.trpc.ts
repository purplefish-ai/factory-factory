import {
  slackThreadReadInputSchema,
  slackThreadReadResultSchema,
  slackThreadReplyInputSchema,
  slackThreadReplyResultSchema,
} from '@/shared/slack-thread';
import { router, trustedLocalProcedure } from './trpc';

export const slackThreadRouter = router({
  read: trustedLocalProcedure
    .input(slackThreadReadInputSchema)
    .output(slackThreadReadResultSchema)
    .mutation(({ ctx, input }) =>
      ctx.appContext.services.slackThread.read(ctx.workspaceMcpAuthorization, input)
    ),
  reply: trustedLocalProcedure
    .input(slackThreadReplyInputSchema)
    .output(slackThreadReplyResultSchema)
    .mutation(({ ctx, input }) =>
      ctx.appContext.services.slackThread.reply(ctx.workspaceMcpAuthorization, input)
    ),
});
