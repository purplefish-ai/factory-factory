import { ACTIVITY_RETENTION_DAYS } from '@/shared/activity-ledger';
import { router, trustedLocalProcedure } from './trpc';

export const activityRouter = router({
  /** What the ledger keeps and for how long; the settings screen will show it. */
  retention: trustedLocalProcedure.query(() => ({ days: ACTIVITY_RETENTION_DAYS })),

  /** Deletes every activity ledger row. The user's prompts and turn history are not recoverable. */
  clearHistory: trustedLocalProcedure.mutation(({ ctx }) =>
    ctx.appContext.services.activityLedger.clear()
  ),
});
