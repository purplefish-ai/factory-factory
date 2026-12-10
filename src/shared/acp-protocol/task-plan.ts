import { z } from 'zod';

const planEntrySchema = z.object({
  content: z.string(),
  status: z.enum(['pending', 'in_progress', 'completed']),
  priority: z.enum(['high', 'medium', 'low']),
});

export const acpPlanNotificationSchema = z.object({
  type: z.literal('acp_plan'),
  entries: z.array(planEntrySchema),
});

const MAX_IDENTIFIED_PLANS = 32;
const MAX_IDENTIFIED_PLAN_BYTES = 96 * 1024;
const planEncoder = new TextEncoder();
const planId = z.string().min(1).max(256);
const acpIdentifiedPlanSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('items'),
    planId,
    entries: z.array(planEntrySchema.extend({ content: z.string().max(4096) })).max(200),
  }),
  z.object({
    type: z.literal('markdown'),
    planId,
    content: z.string().max(64 * 1024),
    path: z.string().max(4096).nullish(),
  }),
]);

export const acpPlanOperationSchema = z
  .discriminatedUnion('sessionUpdate', [
    z.object({ sessionUpdate: z.literal('plan_update'), plan: acpIdentifiedPlanSchema }),
    z.object({ sessionUpdate: z.literal('plan_removed'), planId }),
  ])
  .refine(
    (operation) => operation.sessionUpdate === 'plan_removed' || fitsPlanBudget([operation.plan]),
    { path: ['plan'], message: 'Identified plan exceeds the session size limit' }
  );

export const acpPlanCollectionSchema = z
  .object({
    plans: z.array(acpIdentifiedPlanSchema).max(MAX_IDENTIFIED_PLANS),
    // Removal hides stale fallback until the provider explicitly reports a legacy checklist.
    supersedesLegacyChecklist: z.boolean(),
  })
  .refine(({ plans }) => fitsPlanBudget(plans), 'Identified plans exceed the session size limit');

export type AcpIdentifiedPlan = z.infer<typeof acpIdentifiedPlanSchema>;
export type AcpPlanOperation = z.infer<typeof acpPlanOperationSchema>;
export type AcpPlanCollection = z.infer<typeof acpPlanCollectionSchema>;

function fitsPlanBudget(plans: AcpIdentifiedPlan[]): boolean {
  return (
    plans.length <= MAX_IDENTIFIED_PLANS &&
    planEncoder.encode(JSON.stringify(plans)).byteLength <= MAX_IDENTIFIED_PLAN_BYTES
  );
}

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
  if (!fitsPlanBudget(plans)) {
    return current;
  }
  return {
    plans,
    supersedesLegacyChecklist: Boolean(current?.supersedesLegacyChecklist) || plan.type === 'items',
  };
}

export function allowLegacyAcpChecklist(
  current: AcpPlanCollection | null
): AcpPlanCollection | null {
  if (!current?.supersedesLegacyChecklist || current.plans.some((plan) => plan.type === 'items')) {
    return current;
  }
  return { ...current, supersedesLegacyChecklist: false };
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
