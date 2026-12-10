import type { SessionDeltaEvent } from '@/shared/acp-protocol';
import {
  applyAcpPlanOperation,
  allowLegacyAcpChecklist,
  parseAcpPlanNotification,
} from '@/shared/acp-protocol/task-plan';
import type { SessionStoreRegistry } from './session-store-registry';

type PlanEvent = Extract<SessionDeltaEvent, { type: 'task_notification' | 'acp_plan_operation' }>;

/** Store plan state before publishing the matching live event. */
export function applySessionPlanEvent(
  event: PlanEvent,
  registry: SessionStoreRegistry,
  sessionId: string
): boolean {
  if (event.type === 'task_notification') {
    const plan = parseAcpPlanNotification(event.message);
    if (plan) {
      const store = registry.getOrCreateActive(sessionId);
      store.taskPlan = plan;
      store.acpPlans = allowLegacyAcpChecklist(store.acpPlans ?? null) ?? undefined;
    }
    return true;
  }

  const before = registry.getExisting(sessionId)?.acpPlans ?? null;
  const after = applyAcpPlanOperation(before, event.operation);
  if (before === after) {
    return false;
  }
  registry.getOrCreateActive(sessionId).acpPlans = after ?? undefined;
  return true;
}
