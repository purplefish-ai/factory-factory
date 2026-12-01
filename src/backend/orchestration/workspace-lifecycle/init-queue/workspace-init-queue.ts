import { applicationUpdateAdmission } from '@/backend/services/application-update-admission.service';
import { configService } from '@/backend/services/config.service';
import { type InitializationPriority, InitializationSlotPool } from './workspace-init-slots';

/** Serializes initializations of one workspace; a retry never overlaps its first attempt. */
const workspaceInitializationTails = new Map<string, Promise<unknown>>();
// Process-wide, like the tails above: every initializer in this process shares it.
const createInitializationSlots = () =>
  new InitializationSlotPool(() => configService.getWorkspaceInitConcurrency());
let initializationSlots = createInitializationSlots();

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
  initializationSlots = createInitializationSlots();
}

export function enqueueWorkspaceInitializationTask<T>(
  workspaceId: string,
  task: () => Promise<T>,
  options?: { slot?: InitializationPriority }
): Promise<T> {
  const priority = options?.slot;
  const queuedTask = priority
    ? async () => {
        const slot = await initializationSlots.acquire({ workspaceId, priority });
        try {
          return await task();
        } finally {
          slot.release();
        }
      }
    : task;
  return applicationUpdateAdmission.run(() =>
    enqueueAdmittedInitialization(workspaceId, queuedTask)
  );
}

/**
 * Initializations ahead of this workspace's in the provisioning queue, or null
 * when it is not waiting. A launch that has queued but not yet asked for a slot
 * counts as last in line, unless a slot is free for it.
 */
export function getWorkspaceInitQueuePosition(workspaceId: string): number | null {
  const { active, waiting } = initializationSlots.snapshot();
  const index = waiting.findIndex((waiter) => waiter.workspaceId === workspaceId);
  if (index !== -1) {
    return index;
  }
  if (active.includes(workspaceId) || !workspaceInitializationTails.has(workspaceId)) {
    return null;
  }
  const slotFree =
    waiting.length === 0 &&
    active.length < Math.max(1, configService.getWorkspaceInitConcurrency());
  return slotFree ? null : waiting.length;
}

/**
 * Whether this process has an initialization queued, waiting for a slot or
 * running for the workspace. An event launch waits for its slot before it joins
 * the workspace's tail, so the slot pool is checked too.
 */
export function isWorkspaceInitializationPending(workspaceId: string): boolean {
  if (workspaceInitializationTails.has(workspaceId)) {
    return true;
  }
  const { active, waiting } = initializationSlots.snapshot();
  return (
    active.includes(workspaceId) || waiting.some((waiter) => waiter.workspaceId === workspaceId)
  );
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
