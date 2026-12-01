import { ApplicationError } from '@/backend/lib/application-error';
import { WidgetPublicationSchema } from '@/shared/acp-protocol/protocol/widget-surface';
import { router, trustedLocalProcedure } from './trpc';

export const widgetRouter = router({
  publish: trustedLocalProcedure.input(WidgetPublicationSchema).mutation(async ({ ctx, input }) => {
    const widgets = ctx.appContext.services.widgetSpike;
    if (!widgets) {
      throw new ApplicationError(
        'NOT_FOUND',
        'Widget publication is unavailable for this runtime.'
      );
    }
    await widgets.publish(ctx.workspaceMcpAuthorization, input);
    return { published: true };
  }),
});
