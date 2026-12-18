import { createLogger } from '@/backend/services/logger.service';
import {
  sessionDispatchService,
  sessionDataService,
  sessionNotificationDeliveryService,
  sessionDomainService,
} from '@/backend/services/session';
import {
  workspaceNotificationService,
  workspaceRelationshipsService,
} from '@/backend/services/workspace';
import type { AgentMessage } from '@/shared/acp-protocol';
import type { WorkspaceMailSendMetadata } from '@/shared/workspace-mail';
import {
  persistChildNotification,
  persistParentNotification,
} from './workspace-notification-persistence.orchestrator';

const logger = createLogger('workspace-notification-delivery-orchestrator');

export type WorkspaceNotificationDirection = 'CHILD_TO_PARENT' | 'PARENT_TO_CHILD';

export interface WorkspaceNotificationSource {
  id: string;
  name: string;
  projectName: string;
}

interface WorkspaceNotificationUiEventContext {
  sourceWorkspace: WorkspaceNotificationSource;
  message: string;
  timestamp: string;
}

export interface DeliverWorkspaceNotificationInput extends WorkspaceMailSendMetadata {
  direction: WorkspaceNotificationDirection;
  targetWorkspaceId: string;
  sourceWorkspace: WorkspaceNotificationSource;
  message: string;
  buildUiEvent: (context: WorkspaceNotificationUiEventContext) => AgentMessage;
}

interface WorkspaceNotificationDispatchDependencies {
  sessionDispatch: Partial<Pick<typeof sessionDispatchService, 'hasHumanHold'>> &
    Pick<typeof sessionDispatchService, 'tryDispatchNextMessage' | 'steerWorkspaceMailSignal'>;
}

const defaultWorkspaceNotificationDispatchDependencies: WorkspaceNotificationDispatchDependencies =
  {
    sessionDispatch: sessionDispatchService,
  };

export async function deliverWorkspaceNotification(
  input: DeliverWorkspaceNotificationInput,
  dependencies: WorkspaceNotificationDispatchDependencies = defaultWorkspaceNotificationDispatchDependencies
): Promise<{ delivered: boolean; queued?: boolean; persisted?: boolean; notificationId?: string }> {
  const notification =
    input.direction === 'CHILD_TO_PARENT'
      ? await persistChildNotification({
          parentWorkspaceId: input.targetWorkspaceId,
          sourceWorkspaceId: input.sourceWorkspace.id,
          message: input.message,
          subject: input.subject,
          kind: input.kind,
          taskKey: input.taskKey,
          taskRevision: input.taskRevision,
        })
      : await persistParentNotification({
          parentWorkspaceId: input.sourceWorkspace.id,
          targetChildWorkspaceId: input.targetWorkspaceId,
          message: input.message,
          subject: input.subject,
          kind: input.kind,
          taskKey: input.taskKey,
          taskRevision: input.taskRevision,
        });
  if (!notification) {
    return { delivered: false };
  }

  let queued = false;
  try {
    ({ queued } = await recoverWorkspaceMail(input.targetWorkspaceId, dependencies));
  } catch (error) {
    logger.warn('Mail persisted; recipient wake recovery deferred', {
      notificationId: notification.id,
      error,
    });
  }
  return { delivered: false, queued, persisted: true, notificationId: notification.id };
}

/** Kicks the recipient's durable body-free wake after send, acknowledgement or startup. */
export async function recoverWorkspaceMail(
  workspaceId: string,
  dependencies: WorkspaceNotificationDispatchDependencies = defaultWorkspaceNotificationDispatchDependencies
): Promise<{ queued: boolean }> {
  const sessions = await sessionDataService.findAgentSessionsByWorkspaceId(workspaceId);
  const activeSession = [...sessions]
    .reverse()
    .find((session) => session.status === 'RUNNING' || session.status === 'IDLE');
  if (!activeSession || (await dependencies.sessionDispatch.hasHumanHold?.(activeSession.id))) {
    return { queued: false };
  }
  const { dispatchableCount } = await sessionNotificationDeliveryService.recoverPending({
    sessionId: activeSession.id,
    workspaceId,
    preferSession: true,
    assertAllowed: () => undefined,
  });
  const signal = sessionDomainService
    .getQueueSnapshot(activeSession.id)
    .find((message) =>
      sessionNotificationDeliveryService.isOwnedMailSignal(
        activeSession.id,
        message.id,
        message.text
      )
    );
  // Native steering and prompt dispatch may await an entire remote operation. A
  // send_mail mutation returns after persistence/queueing, never after that turn.
  if (signal && activeSession.status === 'RUNNING') {
    void dependencies.sessionDispatch
      .steerWorkspaceMailSignal(activeSession.id, signal.id)
      .catch((error) => {
        logger.debug('Mail steering unavailable; signal remains queued for the next turn', {
          sessionId: activeSession.id,
          error,
        });
      });
  } else {
    void dependencies.sessionDispatch.tryDispatchNextMessage(activeSession.id).catch((error) => {
      logger.warn('Workspace mail queue progress deferred', { sessionId: activeSession.id, error });
    });
  }
  return { queued: dispatchableCount > 0 };
}

export type ChildMailWakeOutcome =
  | 'woken'
  | 'nothing_to_wake'
  | 'skipped_finished'
  | 'not_a_child'
  | 'failed';

export interface ChildMailWakeResult {
  childWorkspaceId: string;
  name: string | null;
  outcome: ChildMailWakeOutcome;
}

/**
 * A parent asking its children to look at their mail again. Each child with
 * unacknowledged actionable mail has a stale wake latch re-armed, then goes
 * through the normal recovery, which starts a suspended child. A child whose
 * PRs are all merged or closed and that is not mid-turn stays asleep unless the
 * caller names it. Children are never started for mail they do not have.
 */
export async function wakeChildWorkspaceMail(
  input: { parentWorkspaceId: string; childWorkspaceIds?: readonly string[] },
  dependencies: WorkspaceNotificationDispatchDependencies = defaultWorkspaceNotificationDispatchDependencies
): Promise<ChildMailWakeResult[]> {
  const children = await workspaceRelationshipsService.findChildrenWithStatus(
    input.parentWorkspaceId
  );
  const named = input.childWorkspaceIds ? new Set(input.childWorkspaceIds) : null;
  const results: ChildMailWakeResult[] = [];
  for (const id of named ?? []) {
    if (!children.some((child) => child.id === id)) {
      results.push({ childWorkspaceId: id, name: null, outcome: 'not_a_child' });
    }
  }
  for (const child of children) {
    if (named && !named.has(child.id)) {
      continue;
    }
    const base = { childWorkspaceId: child.id, name: child.name ?? null };
    const finished = child.prState === 'MERGED' || child.prState === 'CLOSED';
    const midTurn = child.agentSessions.some((session) => session.status === 'RUNNING');
    if (finished && !midTurn && !named) {
      results.push({ ...base, outcome: 'skipped_finished' });
      continue;
    }
    try {
      // A wake this process still holds keeps its claim, or its late receipt could not settle.
      if (!sessionNotificationDeliveryService.hasLiveMailWake(child.id)) {
        await workspaceNotificationService.rearmStaleWake({ workspaceId: child.id });
      }
      const { queued } = await recoverWorkspaceMail(child.id, dependencies);
      results.push({ ...base, outcome: queued ? 'woken' : 'nothing_to_wake' });
    } catch (error) {
      logger.warn('Child mail wake deferred', {
        parentWorkspaceId: input.parentWorkspaceId,
        childWorkspaceId: child.id,
        error,
      });
      results.push({ ...base, outcome: 'failed' });
    }
  }
  return results;
}

/** The mail entry points bound to one dispatch service, resolved when each is called. */
export function createWorkspaceMailServices(
  getSessionDispatch: () => WorkspaceNotificationDispatchDependencies['sessionDispatch']
) {
  return {
    recoverWorkspaceMail: (workspaceId: string) =>
      recoverWorkspaceMail(workspaceId, { sessionDispatch: getSessionDispatch() }),
    wakeChildWorkspaceMail: (input: Parameters<typeof wakeChildWorkspaceMail>[0]) =>
      wakeChildWorkspaceMail(input, { sessionDispatch: getSessionDispatch() }),
    deliverWorkspaceNotification: (input: DeliverWorkspaceNotificationInput) =>
      deliverWorkspaceNotification(input, { sessionDispatch: getSessionDispatch() }),
  };
}
