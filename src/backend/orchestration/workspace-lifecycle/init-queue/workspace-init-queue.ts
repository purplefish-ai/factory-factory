import { applicationUpdateAdmission } from '@/backend/services/application-update-admission.service';
import { configService } from '@/backend/services/config.service';
import { type InitializationPriority, InitializationSlotPool } from './workspace-init-slots';

/** Serializes initializations of one workspace; a retry never overlaps its first attempt. */
const workspaceInitializationTails = new Map<string, Promise<unknown>>();
// Process-wide, like the tails above: every initializer in this process shares it.
const createInitializationSlots = () =>
  new InitializationSlotPool(() => configService.getWorkspaceInitConcurrency());
let initializationSlots = createInitializationSlots();
/** See `expectWorkspaceSlotRequest`: the priority of each request still expected. */
const expectedSlotRequests = new Map<string, InitializationPriority[]>();

/** The shared provisioning queue: ordinary, retry and event initializations wait here. */
export const workspaceInitQueue = {
  acquire: (input: Parameters<InitializationSlotPool['acquire']>[0]) =>
    initializationSlots.acquire(input),
  snapshot: () => initializationSlots.snapshot(),
  onChange: (listener: Parameters<InitializationSlotPool['onChange']>[0]) =>
    initializationSlots.onChange(listener),
};

/** Tests only: a fresh pool, so a slot leaked by a failed test cannot block the next. */
export function clearWorkspaceInitQueueForTests(): void {
  workspaceInitializationTails.clear();
  expectedSlotRequests.clear();
  initializationSlots = createInitializationSlots();
}

/**
 * Run a task in the workspace's tail, after every earlier initialization of it.
 * The task takes a provisioning slot itself, inside the tail, so every caller
 * locks tail then slot and none can wait on the other's lock.
 */
export function enqueueWorkspaceInitializationTask<T>(
  workspaceId: string,
  task: () => Promise<T>
): Promise<T> {
  return applicationUpdateAdmission.run(() => enqueueAdmittedInitialization(workspaceId, task));
}

/**
 * Count an initialization that is queued in its tail but has not yet asked for a
 * slot, so its position can be reported before it does. The returned function
 * ends the count; calling it again does nothing.
 */
export function expectWorkspaceSlotRequest(
  workspaceId: string,
  priority: InitializationPriority
): () => void {
  const expected = expectedSlotRequests.get(workspaceId) ?? [];
  expected.push(priority);
  expectedSlotRequests.set(workspaceId, expected);
  let ended = false;
  return () => {
    if (ended) {
      return;
    }
    ended = true;
    const remaining = expectedSlotRequests.get(workspaceId) ?? [];
    remaining.splice(remaining.indexOf(priority), 1);
    if (remaining.length === 0) {
      expectedSlotRequests.delete(workspaceId);
    }
  };
}

/**
 * Initializations ahead of this workspace's in the provisioning queue, or null
 * when it is not waiting. One that is queued but has not yet asked for a slot
 * counts at the end of its priority's line, unless it would be granted at once;
 * behind its own earlier attempt it is waiting even when a slot is free.
 */
export function getWorkspaceInitQueuePosition(workspaceId: string): number | null {
  const { active, waiting } = initializationSlots.snapshot();
  const index = waiting.findIndex((waiter) => waiter.workspaceId === workspaceId);
  if (index !== -1) {
    return index;
  }
  const expected = expectedSlotRequests.get(workspaceId);
  if (!expected) {
    return null;
  }
  const behindOwnAttempt = active.includes(workspaceId);
  if (!behindOwnAttempt && initializationSlots.wouldGrantImmediately()) {
    return null;
  }
  return expected.includes('interactive')
    ? waiting.filter((waiter) => waiter.priority === 'interactive').length
    : waiting.length;
}

/** Whether this process has an initialization queued or running for the workspace. */
export function isWorkspaceInitializationPending(workspaceId: string): boolean {
  return workspaceInitializationTails.has(workspaceId);
}

function enqueueAdmittedInitialization<T>(workspaceId: string, task: () => Promise<T>): Promise<T> {
  const previousInitialization = workspaceInitializationTails.get(workspaceId) ?? Promise.resolve();
  const initialization = previousInitialization.catch(() => undefined).then(task);

  workspaceInitializationTails.set(workspaceId, initialization);

  return initialization.finally(() => {
    if (workspaceInitializationTails.get(workspaceId) === initialization) {
      workspaceInitializationTails.delete(workspaceId);
    }
  });
}
