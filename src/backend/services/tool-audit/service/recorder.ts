/**
 * The only thing the hot path calls: `observe(event)`.
 *
 * `observe` pushes a small object onto a bounded queue and returns. Building,
 * redacting, hashing, encrypting and writing happen later in `drain`, in slices
 * that yield to the event loop, so a burst of tool calls never holds it. The
 * queue is bounded by count and an estimate of bytes; on overflow the oldest
 * items are dropped, counted, and reported by a `gap` record.
 */
import type {
  ToolAuditEvent,
  ToolAuditObserver,
} from '@/backend/interceptors/tool-audit-observers';
import type { AwsIdentity, ToolAuditRecord } from '@/shared/tool-audit';
import { estimateBytes } from './input-size';
import {
  buildRecord,
  type CapturedItem,
  type Decision,
  type RecordEnv,
  type SessionFacts,
} from './record-builder';
import type { Spool } from './spool';

export type LossReason = 'queue_full' | 'spool_full' | 'record_failed' | 'write_failed';

export const OBSERVER_NAME = 'tool-audit';

const MAX_TRACKED = 5000;
/** A session's facts are asked again after this long, since a model can change. */
const FACTS_TTL_MS = 60_000;
/** A slow lookup costs a record its session fields, never a hung drain, disable or shutdown. */
const FACTS_LOOKUP_MS = 2000;

async function withinBudget<T>(lookup: () => Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([
      Promise.resolve()
        .then(lookup)
        .catch(() => undefined),
      expired,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export interface RecorderOptions {
  env: RecordEnv;
  spool: Spool;
  getIdentity: () => AwsIdentity | null;
  /**
   * Looks up a session's model, workflow and the like. Called in the drain, never on the
   * hot path, and cached per session. A failure leaves those fields null.
   */
  resolveSession?: (sessionId: string) => Promise<SessionFacts | undefined>;
  /** Continue a sequence, so a replacement recorder never repeats an event ID. */
  startSeq?: number;
  maxQueue?: number;
  maxQueueBytes?: number;
  batchSize?: number;
  /** Called when records could not be kept, so the status can say so. */
  onLoss?: (reason: LossReason, count: number) => void;
  /** Called when a batch was written to the spool, so a storage error can clear. */
  onStored?: () => void;
}

function utcPartition(at: Date, account: string) {
  const iso = at.toISOString();
  return { account, dt: iso.slice(0, 10), hr: iso.slice(11, 13) };
}

function trim<V>(map: Map<string, V>): void {
  while (map.size > MAX_TRACKED) {
    const oldest = map.keys().next();
    if (oldest.done) {
      return;
    }
    map.delete(oldest.value);
  }
}

export class Recorder implements ToolAuditObserver {
  readonly name = OBSERVER_NAME;
  private readonly options: RecorderOptions;
  private queue: { item: CapturedItem; bytes: number }[] = [];
  private queueBytes = 0;
  private seq: number;
  private readonly lost = new Map<LossReason, number>();
  private droppedTotal = 0;
  private scheduled = false;
  private running: Promise<void> | null = null;
  private closed = false;
  private readonly started = new Map<string, number>();
  private readonly decisions = new Map<string, Decision>();
  /** Session facts that were found, each with when. A miss or a failure is never kept. */
  private readonly facts = new Map<string, { facts: SessionFacts; at: number }>();

  constructor(options: RecorderOptions) {
    this.options = options;
    this.seq = options.startSeq ?? 0;
  }

  /** The hot path. Synchronous, allocation-light, no I/O. */
  observe(event: ToolAuditEvent): void {
    if (this.closed) {
      return;
    }
    // Provider tool IDs are only unique within a session.
    const id = `${event.context.sessionId}\u0000${event.toolUseId}`;
    let durationMs: number | null = null;
    let decision: Decision | null = null;
    if (event.phase === 'intent') {
      this.started.set(id, event.context.timestamp.getTime());
      trim(this.started);
    } else if (event.phase === 'permission' && event.permission) {
      this.decisions.set(id, {
        decision: event.permission.decision,
        decidedBy: event.permission.decidedBy,
      });
      trim(this.decisions);
    } else if (event.phase === 'completed' || event.phase === 'orphaned') {
      const began = this.started.get(id);
      durationMs =
        began === undefined ? null : Math.max(0, event.context.timestamp.getTime() - began);
      decision = this.decisions.get(id) ?? null;
      this.started.delete(id);
      this.decisions.delete(id);
    }
    this.push(
      {
        kind: 'event',
        seq: ++this.seq,
        identity: this.options.getIdentity(),
        event,
        durationMs,
        decision,
      },
      estimateBytes(event)
    );
  }

  /** A record that belongs to no tool call: `config`, `heartbeat`. */
  system(phase: 'config' | 'heartbeat', payload?: Pick<ToolAuditRecord, 'config'>): void {
    if (this.closed) {
      return;
    }
    this.push(
      {
        kind: 'system',
        seq: ++this.seq,
        identity: this.options.getIdentity(),
        at: new Date(),
        phase,
        payload,
      },
      256
    );
  }

  private push(item: CapturedItem, bytes: number): void {
    this.queue.push({ item, bytes });
    this.queueBytes += bytes;
    const maxQueue = this.options.maxQueue ?? 5000;
    const maxBytes = this.options.maxQueueBytes ?? 8 * 1024 * 1024;
    let overflow = 0;
    while (this.queue.length > maxQueue || this.queueBytes > maxBytes) {
      const evicted = this.queue.shift();
      if (!evicted) {
        break;
      }
      this.queueBytes -= evicted.bytes;
      overflow += 1;
    }
    if (overflow > 0) {
      this.noteLoss('queue_full', overflow);
    }
    this.schedule();
  }

  private noteLoss(reason: LossReason, count: number): void {
    this.lost.set(reason, (this.lost.get(reason) ?? 0) + count);
    this.droppedTotal += count;
    this.options.onLoss?.(reason, count);
  }

  private schedule(): void {
    if (this.scheduled || this.running) {
      return;
    }
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      this.drain().catch(() => undefined);
    });
  }

  /** Write everything queued to the spool, slice by slice. */
  drain(): Promise<void> {
    if (!this.running) {
      this.running = this.drainAll().finally(() => {
        this.running = null;
        if (this.queue.length > 0) {
          this.schedule();
        }
      });
    }
    return this.running;
  }

  /** One `gap` record per reason records were lost, so each count has its own cause. */
  private takeGaps(): CapturedItem[] {
    const gaps = [...this.lost].map(([reason, dropped]): CapturedItem => ({
      kind: 'system',
      seq: ++this.seq,
      identity: this.options.getIdentity(),
      at: new Date(),
      phase: 'gap',
      payload: { gap: { dropped, reason } },
    }));
    this.lost.clear();
    return gaps;
  }

  private async drainAll(): Promise<void> {
    const batchSize = this.options.batchSize ?? 200;
    // A gap record goes at the start of a run. A loss while writing it (the spool
    // is full) waits for the next run, or the run would never end.
    let first = true;
    while (this.queue.length > 0 || (first && this.lost.size > 0)) {
      first = false;
      const taken = this.queue.splice(0, batchSize);
      for (const entry of taken) {
        this.queueBytes -= entry.bytes;
      }
      const items = taken.map((entry) => entry.item);
      items.unshift(...this.takeGaps());
      await this.write(items);
      if (this.queue.length > 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }
    // Records lost during this run for a reason other than a full spool (one that could
    // not be built) get their gap record now. A full spool cannot take its own gap record,
    // so those losses wait for the next run.
    const writable = [...this.lost].filter(
      ([reason]) => reason !== 'spool_full' && reason !== 'write_failed'
    );
    if (writable.length > 0) {
      const pending = new Map(this.lost);
      this.lost.clear();
      for (const [reason, count] of pending) {
        if (reason === 'spool_full' || reason === 'write_failed') {
          this.lost.set(reason, count);
        }
      }
      const gaps = writable.map(([reason, dropped]): CapturedItem => ({
        kind: 'system',
        seq: ++this.seq,
        identity: this.options.getIdentity(),
        at: new Date(),
        phase: 'gap',
        payload: { gap: { dropped, reason } },
      }));
      await this.write(gaps);
    }
  }

  private async write(items: CapturedItem[]): Promise<void> {
    let group: {
      key: string;
      partition: ReturnType<typeof utcPartition>;
      firstSeq: number;
      lines: string[];
    } | null = null;
    const flush = async () => {
      if (!group) {
        return;
      }
      const written = await this.options.spool
        .append(group.partition, group.firstSeq, this.options.env.bootId, group.lines)
        .catch(() => 'failed' as const);
      if (written === true) {
        this.options.onStored?.();
      } else if (written === false) {
        this.noteLoss('spool_full', group.lines.length);
      } else if (written === 'failed') {
        // A key, permission or filesystem failure is not a full spool.
        this.noteLoss('write_failed', group.lines.length);
      }
      group = null;
    };
    await this.resolveFacts(items);
    for (const item of items) {
      let record: ToolAuditRecord;
      try {
        record = buildRecord(
          item,
          this.options.env,
          item.kind === 'event' ? this.facts.get(item.event.context.sessionId)?.facts : undefined
        );
      } catch {
        // A record that cannot be built (a throwing lookup, an unserialisable input)
        // costs that record, never the rest of the batch.
        this.noteLoss('record_failed', 1);
        continue;
      }
      const partition = utcPartition(
        new Date(record.occurredAt),
        record.awsIdentity?.account ?? 'unknown'
      );
      const key = `${partition.account}|${partition.dt}|${partition.hr}`;
      if (group && group.key !== key) {
        await flush();
      }
      group ??= { key, partition, firstSeq: record.seq, lines: [] };
      try {
        group.lines.push(JSON.stringify(record));
      } catch {
        this.noteLoss('record_failed', 1);
      }
    }
    await flush();
  }

  /** Look up each session in the batch once; later batches reuse the answer. */
  private async resolveFacts(items: CapturedItem[]): Promise<void> {
    const { resolveSession } = this.options;
    if (!resolveSession) {
      return;
    }
    const now = Date.now();
    const wanted = new Set<string>();
    for (const item of items) {
      if (item.kind !== 'event') {
        continue;
      }
      const known = this.facts.get(item.event.context.sessionId);
      if (!known || now - known.at > FACTS_TTL_MS) {
        wanted.add(item.event.context.sessionId);
      }
    }
    await Promise.all(
      [...wanted].map(async (sessionId) => {
        const found = await withinBudget(() => resolveSession(sessionId), FACTS_LOOKUP_MS);
        if (!found) {
          // Not kept: the next batch asks again, and a stale answer is dropped.
          this.facts.delete(sessionId);
          return;
        }
        // Oldest first: one new session never costs every other session its facts.
        this.facts.delete(sessionId);
        this.facts.set(sessionId, { facts: found, at: now });
        trim(this.facts);
      })
    );
  }

  /** Stop accepting records and write what is queued. */
  async close(): Promise<void> {
    this.closed = true;
    await this.drain();
    // A drain that started before close may leave a tail.
    while (this.queue.length > 0) {
      await this.drain();
    }
  }

  /**
   * Stop and discard everything not yet written, after any slice already being
   * written has landed, so the caller can purge the spool without a late write
   * recreating it. Returns the sequence reached.
   */
  async abandon(): Promise<number> {
    this.closed = true;
    this.queue = [];
    this.queueBytes = 0;
    this.lost.clear();
    await this.running;
    // The slice that was in flight may have left more behind; none of it is kept.
    this.queue = [];
    this.lost.clear();
    return this.seq;
  }

  /** Counters for the status. */
  counters(): { queued: number; droppedTotal: number } {
    return { queued: this.queue.length, droppedTotal: this.droppedTotal };
  }
}
