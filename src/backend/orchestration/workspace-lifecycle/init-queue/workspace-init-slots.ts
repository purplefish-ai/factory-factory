import { createLogger } from '@/backend/services/logger.service';

const logger = createLogger('workspace-init-slots');

/** A slot held longer than this is logged once; setup scripts own their own timeouts. */
const LONG_HELD_SLOT_MS = 20 * 60 * 1000;

/** People's own launches and retries go before child, periodic, event and recovery work. */
export type InitializationPriority = 'interactive' | 'background';

export interface InitializationSlot {
  /** Idempotent: the early release and the `finally` safety net may both call it. */
  release(): void;
}

export interface InitializationQueueSnapshot {
  active: string[];
  /** In service order: the first entry is next. */
  waiting: Array<{ workspaceId: string; priority: InitializationPriority }>;
}

type QueueListener = (snapshot: InitializationQueueSnapshot) => void;

interface Waiter {
  workspaceId: string;
  priority: InitializationPriority;
  enqueuedAt: number;
  grant: (slot: InitializationSlot) => void;
}

/**
 * Bounds how many workspaces provision at once, across every source. Waiters
 * are served FIFO within a priority, and `interactive` waiters go first. The
 * limit is read on every grant, so a configuration change applies to the next
 * waiter.
 */
export class InitializationSlotPool {
  private readonly active = new Map<symbol, string>();
  private readonly waiting: Waiter[] = [];
  private readonly listeners = new Set<QueueListener>();

  constructor(private readonly limit: () => number) {}

  acquire(input: {
    workspaceId: string;
    priority: InitializationPriority;
    signal?: AbortSignal;
  }): Promise<InitializationSlot> {
    const { workspaceId, priority, signal } = input;
    if (signal?.aborted) {
      return Promise.reject(signal.reason);
    }
    return new Promise<InitializationSlot>((resolve, reject) => {
      const onAbort = () => {
        const index = this.waiting.indexOf(waiter);
        if (index !== -1) {
          this.waiting.splice(index, 1);
          this.publish();
        }
        reject(signal?.reason);
      };
      const waiter: Waiter = {
        workspaceId,
        priority,
        enqueuedAt: Date.now(),
        grant: (slot) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(slot);
        },
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.insert(waiter);
      logger.debug('Workspace initialization queued', {
        workspaceId,
        priority,
        position: this.waiting.indexOf(waiter),
      });
      this.pump();
      this.publish();
    });
  }

  snapshot(): InitializationQueueSnapshot {
    return {
      active: [...this.active.values()],
      waiting: this.waiting.map(({ workspaceId, priority }) => ({ workspaceId, priority })),
    };
  }

  /** Whether a new request would be granted at once: a slot is free and nobody waits. */
  wouldGrantImmediately(): boolean {
    return this.waiting.length === 0 && this.hasFreeSlot();
  }

  /** Called after every enqueue, grant, release and cancellation. Returns an unsubscribe. */
  onChange(listener: QueueListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private insert(waiter: Waiter): void {
    if (waiter.priority === 'background') {
      this.waiting.push(waiter);
      return;
    }
    const firstBackground = this.waiting.findIndex((entry) => entry.priority === 'background');
    if (firstBackground === -1) {
      this.waiting.push(waiter);
    } else {
      this.waiting.splice(firstBackground, 0, waiter);
    }
  }

  private hasFreeSlot(): boolean {
    return this.active.size < Math.max(1, this.limit());
  }

  private pump(): void {
    while (this.hasFreeSlot() && this.waiting.length > 0) {
      const waiter = this.waiting.shift();
      if (waiter) {
        this.grant(waiter);
      }
    }
  }

  private grant(waiter: Waiter): void {
    const token = Symbol(waiter.workspaceId);
    const acquiredAt = Date.now();
    this.active.set(token, waiter.workspaceId);
    logger.info('Workspace initialization slot acquired', {
      workspaceId: waiter.workspaceId,
      priority: waiter.priority,
      waitMs: acquiredAt - waiter.enqueuedAt,
    });
    const longHeld = setTimeout(() => {
      logger.warn('Workspace initialization slot held for a long time', {
        workspaceId: waiter.workspaceId,
        heldMs: Date.now() - acquiredAt,
      });
    }, LONG_HELD_SLOT_MS);
    longHeld.unref?.();
    let released = false;
    waiter.grant({
      release: () => {
        if (released) {
          return;
        }
        released = true;
        clearTimeout(longHeld);
        this.active.delete(token);
        logger.info('Workspace initialization slot released', {
          workspaceId: waiter.workspaceId,
          heldMs: Date.now() - acquiredAt,
        });
        this.pump();
        this.publish();
      },
    });
  }

  private publish(): void {
    const snapshot = this.snapshot();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch (error) {
        logger.warn('Workspace initialization queue listener failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
}
