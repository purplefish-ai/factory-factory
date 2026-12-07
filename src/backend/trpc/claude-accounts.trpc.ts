import { z } from 'zod';
import { claudeAccountSummarySchema } from '@/shared/claude-accounts';
import { providerPlanUsageSchema } from '@/shared/provider-usage';
import { router, trustedLocalProcedure } from './trpc';

const accountInput = z.object({ id: z.string().trim().min(1) });
const label = z.string().trim().min(1).max(100);

export const claudeAccountsRouter = router({
  list: trustedLocalProcedure
    .output(z.array(claudeAccountSummarySchema))
    .query(({ ctx }) => ctx.appContext.services.claudeAccountService.getAccounts()),
  register: trustedLocalProcedure
    .input(z.object({ label, configDir: z.string().trim().min(1).max(4096) }))
    .output(claudeAccountSummarySchema)
    .mutation(({ ctx, input }) =>
      ctx.appContext.services.claudeAccountService.registerAccount(input)
    ),
  update: trustedLocalProcedure
    .input(
      accountInput
        .extend({ label: label.optional(), enabled: z.boolean().optional() })
        .refine(
          (input) => input.label !== undefined || input.enabled !== undefined,
          'Choose an account setting to update'
        )
    )
    .output(claudeAccountSummarySchema)
    .mutation(({ ctx, input: { id, ...updates } }) =>
      ctx.appContext.services.claudeAccountService.updateAccount(id, updates)
    ),
  refresh: trustedLocalProcedure
    .input(accountInput)
    .output(claudeAccountSummarySchema)
    .mutation(({ ctx, input }) =>
      ctx.appContext.services.claudeAccountService.refreshAccount(input.id)
    ),
  getUsage: trustedLocalProcedure
    .input(accountInput)
    .output(providerPlanUsageSchema)
    .query(({ ctx, input }) => ctx.appContext.services.claudeAccountService.getUsage(input.id)),
});
