import { expect, it } from 'vitest';
import {
  type AcpIdentifiedPlan,
  acpPlanCollectionSchema,
  acpPlanNotificationSchema,
  acpPlanOperationSchema,
} from './task-plan';

const entry = { content: 'A step', status: 'pending', priority: 'medium' } as const;

it.each([
  { type: 'markdown', planId: 'i'.repeat(257), content: '# Plan' },
  { type: 'markdown', planId: 'plan', content: 'a'.repeat(64 * 1024 + 1) },
  { type: 'markdown', planId: 'plan', content: '📄'.repeat(28_000) },
  { type: 'markdown', planId: 'plan', content: '\\'.repeat(55 * 1024) },
  { type: 'markdown', planId: 'plan', content: '# Plan', path: `/${'a'.repeat(4096)}` },
  { type: 'items', planId: 'plan', entries: Array.from({ length: 201 }, () => entry) },
  { type: 'items', planId: 'plan', entries: [{ ...entry, content: 'x'.repeat(4097) }] },
] satisfies AcpIdentifiedPlan[])('rejects oversized native input (%#)', (plan) => {
  expect(acpPlanOperationSchema.safeParse({ sessionUpdate: 'plan_update', plan }).success).toBe(
    false
  );
});

it('keeps the legacy checklist parser compatible', () => {
  const entries = Array.from({ length: 201 }, () => ({ ...entry, content: 'x'.repeat(4097) }));
  expect(acpPlanNotificationSchema.safeParse({ type: 'acp_plan', entries }).success).toBe(true);
});

it('validates the aggregate serialized size and plan count at hydration', () => {
  const overBytes = Array.from({ length: 2 }, (_, index) => ({
    type: 'markdown',
    planId: `plan-${index}`,
    content: '📄'.repeat(16_000),
  }));
  const overCount = Array.from({ length: 33 }, (_, index) => ({
    type: 'items',
    planId: `plan-${index}`,
    entries: [],
  }));
  for (const plan of overBytes) {
    expect(acpPlanOperationSchema.safeParse({ sessionUpdate: 'plan_update', plan }).success).toBe(
      true
    );
  }
  for (const plans of [overBytes, overCount]) {
    expect(
      acpPlanCollectionSchema.safeParse({ plans, supersedesLegacyChecklist: false }).success
    ).toBe(false);
  }
});
