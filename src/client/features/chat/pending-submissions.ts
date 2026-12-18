import type { z } from 'zod';
import type { WebSocketSend } from '@/hooks/use-websocket-transport';
import { PROMPT_CAPABILITY, PromptStatusSchema } from '@/lib/chat-protocol';
import type { QueueMessageInput } from '@/shared/websocket';
import { discardPendingOnSignOut, type PendingStore } from './pending-submission-storage';

export type PromptStatus = z.infer<typeof PromptStatusSchema>;
type Attempt = PromptStatus['attempts'][number];
type Decision = 'continue' | 'resend';
type DecisionResult = 'resolved' | 'stale' | 'blocked' | 'full';
export interface PromptHandoff {
  sessionId: string;
  generation: string;
  save(frame: QueueMessageInput): Promise<void>;
  refresh(): Promise<void>;
}
export interface PromptReview {
  hold: string | null;
  attempts: Attempt[];
  missing: QueueMessageInput[];
  busy: boolean;
  error?: string;
  failure?: PromptStatus['failure'];
  startNew?: () => Promise<void>;
  resume?: () => Promise<void>;
  decide(attempt: Attempt, action: Decision): Promise<void>;
  replace(id: string): Promise<void>;
  discard(id: string): Promise<void>;
}

interface Options {
  sessionId: string;
  store: PendingStore;
  lookup(input: { sessionId: string; messageIds: string[] }): Promise<unknown>;
  resume(input: {
    startNew?: boolean;
    sessionId: string;
    generation: string;
    revision: number;
  }): Promise<DecisionResult>;
  resolve(input: {
    generation: string;
    sessionId: string;
    id: string;
    revision: number;
    action: Decision;
  }): Promise<DecisionResult>;
  send: WebSocketSend;
  onChange(): void;
  settled(ids: string[]): void;
}

const upgrade = 'Upgrade Factory Factory and reload this page to enable tracked delivery.';

function hasRpcCode(error: unknown, code: string) {
  return (
    typeof error === 'object' &&
    error !== null &&
    'data' in error &&
    typeof error.data === 'object' &&
    error.data !== null &&
    'code' in error.data &&
    error.data.code === code
  );
}

// One instance per socket and selected session. A reconnect is a read, including
// when a restored server has no record of a previously submitted ID.
export class PendingSession {
  private closed = false;
  private acting = false;
  private reading?: Promise<void>;
  private refreshRequested = false;
  private stopVersion = 0;
  private scope?: string;
  private revision = -1;
  handoff?: PromptHandoff;
  view: PromptReview = {
    attempts: [],
    missing: [],
    hold: null,
    busy: false,
    decide: (attempt, action) => this.decide(attempt, action),
    replace: (id) => this.replace(id),
    discard: (id) => this.discard(id),
  };
  constructor(private readonly options: Options) {}

  close() {
    this.closed = true;
    this.handoff = undefined;
  }

  private publish(update: Partial<Omit<PromptReview, 'busy'>>) {
    if (this.closed) {
      return;
    }
    // Keep recovery evidence visible while Stop withdraws the handoff, but
    // only enable its actions when they can use a current generation.
    this.view = { ...this.view, ...update, busy: this.acting || !this.handoff };
    this.options.onChange();
  }

  private async status(messageIds: string[]) {
    const response = await this.options.lookup({ sessionId: this.options.sessionId, messageIds });
    const status = PromptStatusSchema.parse(response);
    if (
      this.handoff &&
      this.scope === status.storageScope &&
      status.generation !== this.handoff.generation
    ) {
      this.handoff = undefined;
      this.publish({});
    }
    return status;
  }

  // Serialize status reads so a slow connection still makes progress under
  // repeated queue notifications. One more read covers everything that changed.
  refresh(reason?: 'stopping'): Promise<void> {
    if (reason === 'stopping') {
      // Stop rotates the server generation. Withdraw it immediately, including
      // from a status read that started before the stop.
      this.stopVersion++;
      this.handoff = undefined;
      this.publish({});
    }
    if (this.reading) {
      this.refreshRequested = true;
      return this.reading;
    }
    this.reading = this.drain();
    return this.reading;
  }

  private async drain() {
    do {
      this.refreshRequested = false;
      await this.refreshOnce();
    } while (this.refreshRequested && !this.closed);
    this.reading = undefined;
  }

  private async lookupPending(
    scope: string,
    pending: QueueMessageInput[],
    first: PromptStatus | null
  ) {
    const ids = [
      ...new Set(pending.flatMap((row) => (row.replaces ? [row.id, row.replaces] : [row.id]))),
    ];
    const limit = 256;
    const committed = new Set<string>();
    let status = first && !ids.length ? first : await this.status(ids.slice(0, limit));
    for (let offset = limit; ; offset += limit) {
      for (const row of status.submissions) {
        committed.add(row.messageId);
        if (row.replaces) {
          committed.add(row.replaces);
        }
      }
      if (offset >= ids.length || this.closed || scope !== status.storageScope) {
        return { status, committed };
      }
      const next = await this.status(ids.slice(offset, offset + limit));
      if (next.generation !== status.generation && next.storageScope === scope) {
        // Restart the read without removing any drafts across a lifecycle change.
        this.refreshRequested = true;
        return null;
      }
      status = next;
    }
  }

  private async refreshOnce() {
    if (this.closed) {
      return;
    }
    const stopVersion = this.stopVersion;
    const { store, sessionId } = this.options;
    try {
      const first = this.scope ? null : await this.status([]);
      const scope = first?.storageScope ?? this.scope;
      if (!scope || this.closed) {
        return;
      }
      let invalid = false;
      const pending = await store.list(scope, sessionId, () => {
        invalid = true;
      });
      if (this.closed) {
        return;
      }
      const result = await this.lookupPending(scope, pending, first);
      if (this.closed || !result) {
        return;
      }
      const { status, committed } = result;
      if (scope !== status.storageScope) {
        this.scope = undefined;
        this.handoff = undefined;
        this.revision = -1;
        this.publish({
          attempts: [],
          hold: null,
          failure: undefined,
          startNew: undefined,
          resume: undefined,
          missing: [],
          error: 'The signed-in user changed. Checking this session again.',
        });
        return;
      }
      if (status.generation === this.handoff?.generation && status.revision < this.revision) {
        return;
      }
      const missing = pending.filter(
        (row) => !committed.has(row.id) && !(row.replaces && committed.has(row.replaces))
      );
      const confirmed = pending
        .filter((row) => committed.has(row.id) || (row.replaces && committed.has(row.replaces)))
        .map((row) => row.id);
      await store.remove(scope, sessionId, confirmed);
      if (this.closed) {
        return;
      }
      if (confirmed.length) {
        this.options.settled(confirmed);
      }
      if (stopVersion !== this.stopVersion) {
        return;
      }
      this.scope = scope;
      this.revision = status.revision;
      if (status.hold === 'stop') {
        this.handoff = undefined;
      } else if (this.handoff?.generation !== status.generation) {
        this.handoff = {
          sessionId,
          generation: status.generation,
          save: (frame) => store.write(scope, sessionId, frame),
          refresh: () => this.refresh(),
        };
      }
      const { hold, generation, revision } = status;
      const resume =
        hold &&
        [
          'delivery',
          'startup',
          'missing',
          'restore',
          'archive',
          'authority',
          'interrupted-stop',
        ].includes(hold)
          ? () => this.act(() => this.options.resume({ sessionId, generation, revision }))
          : undefined;
      this.publish({
        hold,
        resume,
        failure: status.failure,
        startNew:
          hold === 'missing'
            ? () =>
                this.act(() =>
                  this.options.resume({ sessionId, generation, revision, startNew: true })
                )
            : undefined,
        decide: (attempt, action) => this.decide(attempt, action, generation),
        attempts: status.attempts,
        missing,
        error: invalid
          ? 'Some saved messages could not be read. They remain in browser storage.'
          : undefined,
      });
    } catch (error) {
      if (this.closed) {
        return;
      }
      this.handoff = undefined;
      if (hasRpcCode(error, 'UNAUTHORIZED')) {
        this.publish({
          attempts: [],
          hold: null,
          failure: undefined,
          startNew: undefined,
          resume: undefined,
          missing: [],
          error: 'Sign in again to send messages.',
        });
        await discardPendingOnSignOut().catch(() =>
          this.publish({ error: 'Could not clear saved messages. Clear this site’s data.' })
        );
        return;
      }
      this.publish({
        error:
          hasRpcCode(error, 'NOT_FOUND') || (error instanceof Error && error.name === 'ZodError')
            ? upgrade
            : 'Could not check delivery. Check the connection, browser storage and server version.',
      });
    }
  }

  private async act(action: (handoff: PromptHandoff) => Promise<DecisionResult> | Promise<void>) {
    if (this.closed || this.acting) {
      return;
    }
    const handoff = this.handoff;
    if (!handoff) {
      this.publish({
        error: 'That action was not sent. Reconnect and review delivery before trying again.',
      });
      return;
    }
    this.acting = true;
    this.publish({ error: undefined });
    try {
      const result = await action(handoff);
      await this.refresh();
      if (result === 'full') {
        this.publish({ error: 'Queue full. Cancel a waiting message to make room.' });
      }
      if (result === 'blocked') {
        this.publish({
          error: 'Resolve the earlier hold or wait for the previous runtime to stop.',
        });
      }
    } catch {
      await this.refresh();
      this.publish({
        error: 'Could not confirm that action. Review delivery before trying again.',
      });
    } finally {
      this.acting = false;
      this.publish({});
    }
  }

  decide(attempt: Attempt, action: Decision, generation?: string) {
    if (!attempt.canResolve) {
      return Promise.resolve();
    }
    return this.act((handoff) => {
      return this.options.resolve({
        generation: generation ?? handoff.generation,
        sessionId: this.options.sessionId,
        id: attempt.id,
        revision: attempt.revision,
        action,
      });
    });
  }

  discard(id: string) {
    return this.act(async () => {
      if (this.scope) {
        await this.options.store.remove(this.scope, this.options.sessionId, [id]);
        if (!this.closed) {
          this.options.settled([id]);
        }
      }
    });
  }

  replace(id: string) {
    return this.act(async (handoff) => {
      const previous = this.view.missing.find((row) => row.id === id);
      const { scope } = this;
      if (!(previous && scope)) {
        return;
      }
      const frame: QueueMessageInput = {
        ...previous,
        id: crypto.randomUUID(),
        replaces: previous.replaces ?? id,
        capability: PROMPT_CAPABILITY,
        generation: handoff.generation,
      };
      await this.options.store.write(scope, this.options.sessionId, frame, id);
      if (!this.closed) {
        this.options.settled([id]);
      }
      if (!this.closed && handoff === this.handoff) {
        this.options.send(frame, { queuePolicy: 'drop' });
      }
    });
  }
}
