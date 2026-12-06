/**
 * Moves sealed spool segments to the bucket.
 *
 * One `run` per tick: refresh the AWS identity (also the stale-login check),
 * emit a heartbeat when due, seal the open segment once it is old enough, then
 * upload sealed segments oldest first. A segment is deleted only after its
 * `put-object` succeeded. A failure opens a circuit with exponential backoff
 * and jitter; the spool keeps growing meanwhile and delivery is never blocking.
 */
import { createHash, randomUUID } from 'node:crypto';
import { rm, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { createLogger } from '@/backend/services/logger.service';
import type { AwsIdentity, ToolAuditDeliveryCode, ToolAuditStatus } from '@/shared/tool-audit';
import { type AwsCli, AwsCliError, type AwsCliTarget } from './aws-cli';
import { deliveryMessage } from './delivery-message';
import { type SealedSegment, type Spool, SpoolKeyError } from './spool';

const logger = createLogger('tool-audit-uploader');
const gzipAsync = promisify(gzip);

export const CREDENTIAL_CHECK_MS = 3 * 60_000;
export const HEARTBEAT_MS = 5 * 60_000;
const BACKOFF_BASE_MS = 5000;
const BACKOFF_MAX_MS = 5 * 60_000;

export interface UploadTarget extends AwsCliTarget {
  prefix: string;
}

export interface UploaderOptions {
  spool: Spool;
  cli: AwsCli;
  target: () => UploadTarget;
  installationId: string;
  /** Directory for the compressed copy handed to the CLI. */
  tmpDir: string;
  intervalMs: () => number;
  /** Writes what the recorder has queued to the spool, so it can be sealed. */
  drainRecorder: () => Promise<void>;
  heartbeat: () => void;
  maxSpoolBytes: number;
  now?: () => number;
  random?: () => number;
}

/**
 * A segment's object ID is derived from its name, which never changes, so a retry
 * after an upload that was accepted but not confirmed (a cancelled call, a timeout)
 * writes the same key again instead of a second object.
 */
export function stableId(segmentName: string): string {
  return createHash('sha256').update(segmentName).digest('hex').slice(0, 16);
}

export function objectKey(
  prefix: string,
  segment: Pick<SealedSegment, 'partition' | 'firstSeq' | 'bootId'>,
  installationId: string,
  unique: string
): string {
  const { account, dt, hr } = segment.partition;
  const head = prefix ? `${prefix.replace(/\/+$/, '')}/` : '';
  return `${head}v1/account=${account}/dt=${dt}/hr=${hr}/installation=${installationId}/${segment.firstSeq}-${segment.bootId}-${unique}.ndjson.gz`;
}

export class Uploader {
  private readonly options: UploaderOptions;
  private identity: AwsIdentity | null = null;
  private failure: {
    code: Exclude<ToolAuditDeliveryCode, 'off' | 'starting' | 'ok' | 'spool_full'>;
    detail: string;
  } | null = null;
  private lastSuccessAt: number | null = null;
  private lastCheckAt = Number.NEGATIVE_INFINITY;
  private lastHeartbeatAt = Number.NEGATIVE_INFINITY;
  private failures = 0;
  private nextAttemptAt = 0;
  private spoolFull = false;
  private storageError = false;
  private checked = false;
  /** Segments sent whose local copy could not be removed yet. */
  private readonly delivered = new Set<string>();
  /** A loss worth showing after delivery recovers, such as a discarded segment. */
  private note: string | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private spoolBytes = 0;
  private oldestMtimeMs: number | null = null;

  constructor(options: UploaderOptions) {
    this.options = options;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  getIdentity(): AwsIdentity | null {
    return this.identity;
  }

  /** Records could not be written to the spool for a reason other than its cap. */
  noteStorageError(): void {
    this.storageError = true;
  }

  clearStorageError(): void {
    this.storageError = false;
  }

  /** The recorder reports a spool that refused records. */
  noteSpoolFull(): void {
    this.spoolFull = true;
  }

  private fail(error: unknown, { backoff = true }: { backoff?: boolean } = {}): void {
    const cli =
      error instanceof AwsCliError ? error : new AwsCliError('upload_failed', String(error));
    if (cli.code === 'credentials_stale' || cli.code === 'credentials_missing') {
      // The login, not the destination, is unhealthy: the identity is unknown.
      this.identity = null;
    }
    this.failure = { code: cli.code, detail: cli.message };
    logger.warn('Audit delivery failed', { code: cli.code, detail: cli.message });
    if (!backoff) {
      return;
    }
    this.failures += 1;
    const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(this.failures, 10));
    this.nextAttemptAt =
      this.now() + delay * (0.5 + (this.options.random?.() ?? Math.random()) / 2);
  }

  private succeed(): void {
    this.failure = null;
    this.failures = 0;
    this.nextAttemptAt = 0;
    this.lastSuccessAt = this.now();
  }

  /** Resolve the credentials, so a stale login shows before records pile up. */
  private async checkCredentials(target: UploadTarget, signal: AbortSignal): Promise<void> {
    this.lastCheckAt = this.now();
    this.checked = true;
    try {
      this.identity = await this.options.cli.identity(target, signal);
      if (
        this.failure?.code === 'credentials_stale' ||
        this.failure?.code === 'credentials_missing'
      ) {
        this.failure = null;
        this.failures = 0;
        this.nextAttemptAt = 0;
      }
    } catch (error) {
      // Only a failed credential check: S3 may be fine (an S3-compatible store has
      // no STS), so it does not hold back uploads. An upload failure does.
      this.fail(error, { backoff: false });
    }
  }

  /**
   * One tick. `force` skips the age check and the circuit, for a final attempt.
   * Ticks never overlap: a bounded attempt waits for the job's run, so a segment
   * is never uploaded twice at once.
   */
  run(signal: AbortSignal, force = false): Promise<void> {
    const next = this.chain.then(
      () => this.tick(signal, force),
      () => this.tick(signal, force)
    );
    this.chain = next.catch(() => undefined);
    return next;
  }

  private async tick(signal: AbortSignal, force: boolean): Promise<void> {
    const now = this.now();
    // One destination for the whole tick. A change of settings during a tick that
    // outlived its time budget cannot send what it started under to the new one.
    const target = this.options.target();
    if (now - this.lastCheckAt >= CREDENTIAL_CHECK_MS || !(this.checked || force)) {
      await this.checkCredentials(target, signal);
    }
    if (signal.aborted) {
      return;
    }
    if (now - this.lastHeartbeatAt >= HEARTBEAT_MS) {
      this.lastHeartbeatAt = now;
      this.options.heartbeat();
    }
    await this.options.drainRecorder();
    await this.options.spool.seal(force ? 0 : this.options.intervalMs());
    if (!force && this.now() < this.nextAttemptAt) {
      await this.refreshStats();
      return;
    }
    const segments = await this.options.spool.listSealed();
    for (const segment of segments) {
      if (signal.aborted) {
        break;
      }
      if (!(await this.uploadSegment(segment, target, signal))) {
        break;
      }
    }
    await this.refreshStats();
    if (this.spoolFull && this.spoolBytes < this.options.maxSpoolBytes * 0.9) {
      this.spoolFull = false;
    }
  }

  /** Remove a delivered segment. A failure is remembered, never answered by sending it again. */
  private async removeDelivered(name: string): Promise<void> {
    try {
      await this.options.spool.remove(name);
      this.delivered.delete(name);
    } catch (error) {
      this.delivered.add(name);
      logger.warn('Could not remove a delivered audit segment; will retry the removal', {
        name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async uploadSegment(
    segment: SealedSegment,
    target: UploadTarget,
    signal: AbortSignal
  ): Promise<boolean> {
    const { spool } = this.options;
    if (this.delivered.has(segment.name)) {
      await this.removeDelivered(segment.name);
      return true;
    }
    let lines: string[];
    try {
      lines = (await spool.read(segment.name)).lines;
    } catch (error) {
      if (error instanceof SpoolKeyError) {
        // Unreadable for good: discard rather than retry forever.
        logger.error('Discarding an undecryptable audit segment', { name: segment.name });
        // Kept apart from the delivery state, which the next good upload would clear.
        this.note = `Discarded an audit segment that could not be decrypted: ${error.message}`;
        await spool.remove(segment.name);
        return true;
      }
      throw error;
    }
    if (lines.length === 0) {
      await spool.remove(segment.name);
      return true;
    }
    const file = join(this.options.tmpDir, `${segment.name}.gz`);
    try {
      await mkdir(this.options.tmpDir, { recursive: true, mode: 0o700 });
      await writeFile(file, await gzipAsync(`${lines.join('\n')}\n`), { mode: 0o600 });
      await this.options.cli.put(
        target,
        objectKey(target.prefix, segment, this.options.installationId, stableId(segment.name)),
        file,
        signal
      );
    } catch (error) {
      this.fail(error);
      return false;
    } finally {
      await rm(file, { force: true });
    }
    this.succeed();
    await this.removeDelivered(segment.name);
    return true;
  }

  private async refreshStats(): Promise<void> {
    const stats = await this.options.spool.stats();
    this.spoolBytes = stats.bytes;
    this.oldestMtimeMs = stats.oldestMtimeMs;
  }

  /** Upload a tiny object with the saved settings: a connection test. */
  async test(): Promise<
    | { ok: true; identity: AwsIdentity | null }
    | { ok: false; code: ToolAuditDeliveryCode; detail: string }
  > {
    const target = this.options.target();
    const file = join(this.options.tmpDir, `connection-test-${randomUUID()}.gz`);
    try {
      // An S3-compatible store has no STS, so there the identity is best effort.
      const identity = await this.options.cli.identity(target).catch((error: unknown) => {
        if (target.endpointUrl) {
          return null;
        }
        throw error;
      });
      await mkdir(this.options.tmpDir, { recursive: true, mode: 0o700 });
      await writeFile(file, await gzipAsync('{"connectionTest":true}\n'), { mode: 0o600 });
      const head = target.prefix ? `${target.prefix.replace(/\/+$/, '')}/` : '';
      await this.options.cli.put(
        target,
        `${head}_connection-test/${this.options.installationId}-${randomUUID()}.ndjson.gz`,
        file
      );
      return { ok: true, identity };
    } catch (error) {
      const cli =
        error instanceof AwsCliError ? error : new AwsCliError('upload_failed', String(error));
      return { ok: false, code: cli.code, detail: cli.message };
    } finally {
      await rm(file, { force: true });
    }
  }

  status(counters: { queued: number; droppedTotal: number }): Omit<ToolAuditStatus, 'enabled'> {
    let code: ToolAuditDeliveryCode = 'ok';
    if (this.failure) {
      code = this.failure.code;
    } else if (this.storageError) {
      code = 'upload_failed';
    } else if (this.spoolFull) {
      code = 'spool_full';
    } else if (!this.checked) {
      code = 'starting';
    }
    const detail =
      this.failure?.detail ??
      (this.storageError
        ? 'records could not be written to the local spool; check disk space and permissions'
        : null);
    const { message, fixCommand } = deliveryMessage(code, this.options.target().profile, detail);
    return {
      code,
      message,
      fixCommand,
      identity: this.identity,
      queuedRecords: counters.queued,
      spooledBytes: this.spoolBytes,
      droppedRecords: counters.droppedTotal,
      lastSuccessAt:
        this.lastSuccessAt === null ? null : new Date(this.lastSuccessAt).toISOString(),
      lastError: detail ?? this.note,
      oldestUnsentAgeSec:
        this.oldestMtimeMs === null
          ? null
          : Math.max(0, Math.round((this.now() - this.oldestMtimeMs) / 1000)),
    };
  }
}
