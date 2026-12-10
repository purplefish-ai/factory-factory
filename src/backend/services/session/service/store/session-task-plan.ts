import type { SessionDeltaEvent } from '@/shared/acp-protocol';
import {
  applyAcpPlanOperation,
  allowLegacyAcpChecklist,
  parseAcpPlanNotification,
} from '@/shared/acp-protocol/task-plan';
import type { SessionStore } from './session-store.types';

type PlanEvent = Extract<SessionDeltaEvent, { type: 'task_notification' | 'acp_plan_operation' }>;

/** Store plan state before publishing the matching live event. */
export function applySessionPlanEvent(event: PlanEvent, getStore: () => SessionStore): boolean {
  if (event.type === 'task_notification') {
    const plan = parseAcpPlanNotification(event.message);
    if (plan) {
      const store = getStore();
      store.taskPlan = plan;
      store.acpPlans = allowLegacyAcpChecklist(store.acpPlans ?? null) ?? undefined;
    }
    return true;
  }

  const store = getStore();
  const before = store.acpPlans ?? null;
  const after = applyAcpPlanOperation(before, event.operation);
  if (before === after) {
    return false;
  }
  store.acpPlans = after ?? undefined;
  return true;
}
