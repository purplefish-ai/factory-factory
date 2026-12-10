import {
  applyWorkspacePRRecovery,
  previewWorkspacePRRecovery,
} from '@/backend/orchestration/pull-requests/workspace-pr-recovery';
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
      previewWorkspacePRRecovery(ctx.appContext.services, input, signal)
    ),
  applySelected: trustedLocalProcedure
    .input(workspacePrRecoveryApplyInputSchema)
    .output(workspacePrRecoveryApplyResultSchema)
    .mutation(({ ctx, input, signal }) =>
      applyWorkspacePRRecovery(ctx.appContext.services, input, signal)
    ),
});
