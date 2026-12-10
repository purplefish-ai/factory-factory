import {
  workspacePrRecoveryApplyInputSchema,
  workspacePrRecoveryApplyResultSchema,
  workspacePrRecoveryPreviewInputSchema,
  workspacePrRecoveryPreviewResultSchema,
} from '@/shared/workspace-pr-recovery';
import { router, trustedLocalProcedure } from './trpc';

/** Operator-invoked history recovery. The preview has no attachment side effects. */
export const workspacePrRecoveryRouter = router({
  preview: trustedLocalProcedure
    .input(workspacePrRecoveryPreviewInputSchema)
    .output(workspacePrRecoveryPreviewResultSchema)
    .query(({ ctx, input, signal }) =>
      ctx.appContext.services.workspacePrRecovery.preview(input, signal)
    ),
  applySelected: trustedLocalProcedure
    .input(workspacePrRecoveryApplyInputSchema)
    .output(workspacePrRecoveryApplyResultSchema)
    .mutation(({ ctx, input, signal }) =>
      ctx.appContext.services.workspacePrRecovery.applySelected(input, signal)
    ),
});
