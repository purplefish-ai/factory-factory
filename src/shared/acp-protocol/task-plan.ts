import { z } from 'zod';

const planEntriesSchema = z.array(
  z.object({
    content: z.string(),
    status: z.enum(['pending', 'in_progress', 'completed']),
    priority: z.enum(['high', 'medium', 'low']),
  })
);

export const acpPlanNotificationSchema = z.object({
  type: z.literal('acp_plan'),
  entries: planEntriesSchema,
});

const planId = z.string().min(1);
const acpIdentifiedPlanSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('items'), planId, entries: planEntriesSchema }),
  z.object({
    type: z.literal('markdown'),
    planId,
    content: z.string(),
    path: z.string().nullish(),
  }),
]);

export const acpPlanOperationSchema = z.discriminatedUnion('sessionUpdate', [
  z.object({ sessionUpdate: z.literal('plan_update'), plan: acpIdentifiedPlanSchema }),
  z.object({ sessionUpdate: z.literal('plan_removed'), planId }),
]);

export const acpPlanCollectionSchema = z.object({
  plans: z.array(acpIdentifiedPlanSchema),
  // An identified checklist supersedes legacy checklist sources even after it is removed.
  supersedesLegacyChecklist: z.boolean(),
});

export type AcpIdentifiedPlan = z.infer<typeof acpIdentifiedPlanSchema>;
export type AcpPlanOperation = z.infer<typeof acpPlanOperationSchema>;
export type AcpPlanCollection = z.infer<typeof acpPlanCollectionSchema>;

export function applyAcpPlanOperation(
  current: AcpPlanCollection | null,
  operation: AcpPlanOperation
): AcpPlanCollection | null {
  if (operation.sessionUpdate === 'plan_removed') {
    if (!current?.plans.some((plan) => plan.planId === operation.planId)) {
      return current;
    }
    return { ...current, plans: current.plans.filter((plan) => plan.planId !== operation.planId) };
  }
  const { plan } = operation;
  const plans = current?.plans.slice() ?? [];
  const index = plans.findIndex((previous) => previous.planId === plan.planId);
  if (index < 0) {
    plans.push(plan);
  } else {
    plans[index] = plan;
  }
  return {
    plans,
    supersedesLegacyChecklist: Boolean(current?.supersedesLegacyChecklist) || plan.type === 'items',
  };
}

export type AcpPlanNotification = z.infer<typeof acpPlanNotificationSchema>;

/** Task notifications also carry plain-text subagent notices. */
export function parseAcpPlanNotification(message: string | undefined): AcpPlanNotification | null {
  if (!message) {
    return null;
  }
  try {
    const parsed = acpPlanNotificationSchema.safeParse(JSON.parse(message));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
