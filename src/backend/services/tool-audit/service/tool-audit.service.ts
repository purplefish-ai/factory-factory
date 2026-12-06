import { randomUUID } from 'node:crypto';
/**
 * The tool-call audit log: owns whether it is on, and everything that exists
 * only while it is.
 *
 * Off is the absence of all of it. Nothing here is constructed, registered or
 * written until `activate`: no observer, recorder, timer, job, directory, key
 * or process. Enabling registers the observer and the upload job; disabling
 * removes both and purges the spool and its key.
 */
import { rm } from 'node:fs/promises';
import { hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { toolAuditObservers } from '@/backend/interceptors/tool-audit-observers';
import { configService } from '@/backend/services/config.service';
import { SERVICE_INTERVAL_MS } from '@/backend/services/constants';
import { type JobRunner, jobRunner } from '@/backend/services/job-runner.service';
import { createLogger } from '@/backend/services/logger.service';
import {
  type ToolAuditConfigData,
  toolAuditConfigAccessor,
} from '@/backend/services/tool-audit/resources/tool-audit-config.accessor';
import {
  type ToolAuditConfigInput,
  toolAuditConfigInputSchema,
  type ToolAuditStatus,
} from '@/shared/tool-audit';
import { AwsCli } from './aws-cli';
import type { SessionFacts } from './record-builder';
import { OBSERVER_NAME, Recorder } from './recorder';
import { Spool } from './spool';
import { Uploader, type UploadTarget } from './uploader';

const logger = createLogger('tool-audit');

const JOB_NAME = 'tool-audit-upload';
const SPOOL_MAX_BYTES = 256 * 1024 * 1024;
const SEGMENT_BYTES = 5 * 1024 * 1024;
/** How long a config change or a final upload may wait for the bucket. */
const FINAL_ATTEMPT_MS = 5000;

export type ToolAuditSettings = ToolAuditConfigInput & { installationId: string | null };

function parseSettings(raw: unknown): ToolAuditConfigInput {
  const parsed = toolAuditConfigInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ToolAuditError('INVALID', parsed.error.issues[0]?.message ?? 'Invalid settings');
  }
  const input = parsed.data;
  if (input.enabled && !(input.bucket && input.region)) {
    throw new ToolAuditError('INCOMPLETE', 'Save a bucket and region before turning the log on');
  }
  return input;
}

export class ToolAuditError extends Error {
  constructor(
    readonly code: 'INVALID' | 'INCOMPLETE' | 'LOCKED',
    message: string
  ) {
    super(message);
    this.name = 'ToolAuditError';
  }
}

export type ToolAuditLock = {
  locked: boolean;
  settings: Record<'bucket' | 'region' | 'prefix' | 'profile' | 'endpointUrl' | 'kmsKeyId', string>;
};

export type ToolAuditDeps = {
  /** Managed install: settings come from the environment and cannot be changed in the app. */
  lock?: () => ToolAuditLock;
  runner?: JobRunner;
  cli?: AwsCli;
  baseDir?: () => string;
};

interface Active {
  recorder: Recorder;
  uploader: Uploader;
  spool: Spool;
  settings: ToolAuditSettings & { installationId: string };
}

const DEFAULTS: ToolAuditConfigInput = {
  enabled: false,
  bucket: '',
  region: '',
  prefix: '',
  profile: '',
  endpointUrl: '',
  kmsKeyId: '',
  awsCliPath: '',
  uploadIntervalSec: 30,
};

function toSettings(
  row: Awaited<ReturnType<typeof toolAuditConfigAccessor.get>>
): ToolAuditSettings {
  if (!row) {
    return { ...DEFAULTS, installationId: null };
  }
  return {
    enabled: row.enabled,
    bucket: row.bucket,
    region: row.region,
    prefix: row.prefix,
    profile: row.profile ?? '',
    endpointUrl: row.endpointUrl ?? '',
    kmsKeyId: row.kmsKeyId ?? '',
    awsCliPath: row.awsCliPath ?? '',
    uploadIntervalSec: row.uploadIntervalSec,
    installationId: row.installationId,
  };
}

function toData(input: ToolAuditConfigInput): ToolAuditConfigData {
  return {
    enabled: input.enabled,
    bucket: input.bucket,
    region: input.region,
    prefix: input.prefix,
    profile: input.profile || null,
    endpointUrl: input.endpointUrl || null,
    kmsKeyId: input.kmsKeyId || null,
    awsCliPath: input.awsCliPath || null,
    uploadIntervalSec: input.uploadIntervalSec,
  };
}

function targetOf(settings: ToolAuditSettings): UploadTarget {
  return {
    bucket: settings.bucket,
    region: settings.region,
    profile: settings.profile || null,
    endpointUrl: settings.endpointUrl || null,
    kmsKeyId: settings.kmsKeyId || null,
    awsCliPath: settings.awsCliPath || null,
    prefix: settings.prefix,
  };
}

function destinationChanged(a: ToolAuditSettings, b: ToolAuditConfigInput): boolean {
  return (
    a.bucket !== b.bucket ||
    a.region !== b.region ||
    a.prefix !== b.prefix ||
    a.profile !== b.profile ||
    a.endpointUrl !== b.endpointUrl ||
    a.kmsKeyId !== b.kmsKeyId
  );
}

export class ToolAuditService {
  private readonly runner: JobRunner;
  private readonly cli: AwsCli;
  private readonly baseDir: () => string;
  private readonly lock: () => ToolAuditLock;
  private active: Active | null = null;
  /** Why an enabled or managed log is not running, shown as an unhealthy status. */
  private configError: string | null = null;
  private resolveSession: ((sessionId: string) => Promise<SessionFacts | undefined>) | undefined;
  /** Serialises enable, disable and change so they never interleave. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(deps: ToolAuditDeps = {}) {
    this.runner = deps.runner ?? jobRunner;
    this.cli = deps.cli ?? new AwsCli();
    this.baseDir = deps.baseDir ?? (() => configService.getBaseDir());
    this.lock = deps.lock ?? (() => configService.getToolAuditLock());
  }

  /** Orchestration supplies how a session's model, preset and origin are looked up. */
  setSessionResolver(resolve: (sessionId: string) => Promise<SessionFacts | undefined>): void {
    this.resolveSession = resolve;
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const next = this.chain.then(task, task);
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** Read the saved settings once at boot. Off, this is the only cost. */
  start(): Promise<void> {
    return this.serial(async () => {
      let wasEnabled = false;
      try {
        if (this.isLocked()) {
          wasEnabled = true;
          await this.startManaged();
          return;
        }
        const row = await toolAuditConfigAccessor.get();
        const settings = toSettings(row);
        wasEnabled = settings.enabled;
        if (settings.enabled && settings.installationId && this.isComplete(settings)) {
          await this.activate({ ...settings, installationId: settings.installationId });
        } else if (row) {
          // Saved as off: anything an interrupted disable left behind goes now. With no
          // saved row (a user who never used the log) nothing is touched.
          await this.removeLeftovers();
        }
      } catch (error) {
        // A broken audit must not stop the server from starting, and must not look like
        // an audit that is simply off.
        const reason = error instanceof Error ? error.message : String(error);
        logger.error('Tool audit log did not start', { error: reason });
        if (wasEnabled) {
          this.configError = `The audit log could not start: ${reason}`;
        }
        await this.teardown();
      }
    });
  }

  /** The settings a managed install sets, when it sets a usable destination. */
  private managedSettings(): ToolAuditConfigInput | null {
    const { locked, settings } = this.lock();
    if (!(locked && settings.bucket && settings.region)) {
      return null;
    }
    const parsed = toolAuditConfigInputSchema.safeParse({
      ...DEFAULTS,
      ...settings,
      enabled: true,
    });
    if (!parsed.success) {
      logger.warn('Managed tool audit settings are invalid', {
        problem: parsed.error.issues[0]?.message,
        field: parsed.error.issues[0]?.path.join('.'),
      });
    }
    return parsed.success ? parsed.data : null;
  }

  isLocked(): boolean {
    return this.lock().locked;
  }

  /**
   * A managed install is configured by its environment on every start. An environment
   * that names no usable destination is a visible failure, not an audit that is off, and
   * it overrides anything saved earlier: nothing is recorded to a destination the
   * installation did not choose.
   */
  private async startManaged(): Promise<void> {
    const managed = this.managedSettings();
    if (!managed) {
      this.configError =
        'This installation manages the audit log, but its TOOL_AUDIT_* settings are missing or invalid, so nothing is being recorded.';
      logger.error('Managed tool audit settings are unusable');
      return;
    }
    const row = await toolAuditConfigAccessor.get();
    const previous = toSettings(row);
    if (
      row &&
      previous.enabled &&
      this.isComplete(previous) &&
      destinationChanged(previous, managed)
    ) {
      // Start on the old destination so it hears that the log moved, then move in place.
      await this.activate({ ...previous, installationId: row.installationId });
      await this.apply(managed);
      return;
    }
    const saved = await toolAuditConfigAccessor.save(toData(managed));
    await this.activate({ ...toSettings(saved), installationId: saved.installationId });
  }

  private root(): string {
    return join(this.baseDir(), 'tool-audit');
  }

  /** The spool, its key and the upload staging directory. */
  private async removeLeftovers(): Promise<void> {
    await rm(this.root(), { recursive: true, force: true });
  }

  async getSettings(): Promise<ToolAuditSettings> {
    return toSettings(await toolAuditConfigAccessor.get());
  }

  private isComplete(settings: ToolAuditSettings): boolean {
    return settings.bucket !== '' && settings.region !== '';
  }

  /**
   * Save settings and apply them live. A change to a running log is written as a
   * `config` record to the old destination, with a bounded attempt to deliver it,
   * before the change takes effect.
   */
  updateSettings(raw: unknown): Promise<ToolAuditSettings> {
    return this.serial(() => {
      if (this.isLocked()) {
        throw new ToolAuditError(
          'LOCKED',
          'The audit log is managed by this installation and cannot be changed here'
        );
      }
      return this.apply(parseSettings(raw));
    });
  }

  private async apply(input: ToolAuditConfigInput): Promise<ToolAuditSettings> {
    this.configError = null;
    const before = this.active;
    if (before && input.enabled) {
      // A change keeps the queue and keeps recording throughout: announce it to the
      // old destination, then swap the settings in place.
      await this.announce(before, 'changed', before.settings);
      const row = await toolAuditConfigAccessor.save(toData(input));
      before.settings = { ...toSettings(row), installationId: row.installationId };
      // The new destination's stream shows when logging moved there.
      before.recorder.system('config', {
        config: { action: 'changed', bucket: input.bucket, prefix: input.prefix },
      });
      return toSettings(row);
    }
    const row = await toolAuditConfigAccessor.save(toData(input));
    const settings = toSettings(row);
    if (input.enabled) {
      try {
        await this.activate({ ...settings, installationId: row.installationId }, 'enabled');
      } catch (error) {
        await this.teardown();
        // Enabled in the saved setting but not running: shown as unhealthy, never as off.
        this.configError = `The audit log could not start: ${error instanceof Error ? error.message : String(error)}`;
        throw error;
      }
    } else if (before) {
      // Disabling announces itself in `deactivate`, which discards what is queued.
      await this.deactivate();
    } else {
      await this.removeLeftovers();
    }
    return settings;
  }

  /** Write a `config` record to the current destination and try to deliver it. */
  private async announce(
    active: Active,
    action: 'enabled' | 'disabled' | 'changed',
    settings: ToolAuditSettings
  ): Promise<void> {
    active.recorder.system('config', {
      config: { action, bucket: settings.bucket, prefix: settings.prefix },
    });
    await this.attempt(active, FINAL_ATTEMPT_MS);
  }

  /**
   * Drain the recorder and make one upload attempt, and return within `budgetMs`
   * whatever the bucket does. Never throws. An attempt still running when the time
   * is up is aborted at its next step and finishes in the background.
   */
  private async attempt(active: Active, budgetMs: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const work = (async () => {
      await active.recorder.drain();
      await active.uploader.run(AbortSignal.timeout(budgetMs), true);
    })().catch((error: unknown) => {
      logger.warn('Bounded audit upload failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    const expired = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, budgetMs);
    });
    try {
      await Promise.race([work, expired]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async activate(
    settings: ToolAuditSettings & { installationId: string },
    announce?: 'enabled'
  ): Promise<void> {
    if (this.active) {
      return;
    }
    const root = this.root();
    // A crash can leave a compressed copy behind; it is plaintext, so it never stays.
    await rm(join(root, 'upload'), { recursive: true, force: true });
    const spool = new Spool({
      dir: join(root, 'spool'),
      keyPath: join(root, 'spool.key'),
      maxBytes: SPOOL_MAX_BYTES,
      segmentBytes: SEGMENT_BYTES,
    });
    await spool.recover();
    let uploader: Uploader | null = null;
    const recorder: Recorder = new Recorder({
      env: {
        installationId: settings.installationId,
        bootId: randomUUID(),
        host: this.host(),
      },
      resolveSession: (sessionId) => this.resolveSession?.(sessionId) ?? Promise.resolve(undefined),
      spool,
      getIdentity: () => uploader?.getIdentity() ?? null,
      onLoss: (reason) => {
        if (reason === 'spool_full') {
          uploader?.noteSpoolFull();
        } else if (reason === 'write_failed') {
          uploader?.noteStorageError();
        }
      },
      onStored: () => uploader?.clearStorageError(),
    });
    uploader = new Uploader({
      spool,
      cli: this.cli,
      target: () => targetOf(this.active?.settings ?? settings),
      installationId: settings.installationId,
      tmpDir: join(root, 'upload'),
      intervalMs: () => (this.active?.settings ?? settings).uploadIntervalSec * 1000,
      drainRecorder: () => recorder.drain(),
      heartbeat: () => recorder.system('heartbeat'),
      maxSpoolBytes: SPOOL_MAX_BYTES,
    });
    this.active = { recorder, uploader, spool, settings };
    if (announce) {
      recorder.system('config', {
        config: { action: announce, bucket: settings.bucket, prefix: settings.prefix },
      });
    }
    const upload = uploader;
    this.runner.register({
      name: JOB_NAME,
      intervalMs: SERVICE_INTERVAL_MS.toolAuditUpload,
      computeDelay: () => (this.active?.settings ?? settings).uploadIntervalSec * 1000,
      runImmediately: true,
      run: (signal) => upload.run(signal),
    });
    toolAuditObservers.register(recorder);
    this.runner.start(JOB_NAME);
    logger.info('Tool audit log enabled', { bucket: settings.bucket });
  }

  /**
   * Turn the log off for good: purge. The records still unsent are discarded, one
   * `config: disabled` record gets a bounded attempt, and the spool, its key and the
   * staging directory are deleted. It always leaves the service off, even if a step
   * fails; whatever is left is removed at the next start, because the saved setting
   * is off.
   */
  private async deactivate(): Promise<void> {
    const active = this.active;
    if (!active) {
      return;
    }
    toolAuditObservers.unregister(active.recorder.name);
    try {
      await this.runner.stop(JOB_NAME);
      const seq = await active.recorder.abandon();
      await active.spool.purge();
      const last = new Recorder({
        env: {
          installationId: active.settings.installationId,
          bootId: randomUUID(),
          host: this.host(),
        },
        spool: active.spool,
        getIdentity: () => active.uploader.getIdentity(),
        startSeq: seq,
      });
      last.system('config', {
        config: {
          action: 'disabled',
          bucket: active.settings.bucket,
          prefix: active.settings.prefix,
        },
      });
      await last.close();
      await this.attempt({ ...active, recorder: last }, FINAL_ATTEMPT_MS);
    } catch (error) {
      logger.warn('Disabling the audit log hit an error; leftovers are removed anyway', {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.active = null;
      await this.removeLeftovers().catch((error: unknown) => {
        logger.warn('Could not remove audit leftovers; the next start retries', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
    logger.info('Tool audit log disabled and purged');
  }

  /** Put the process back in the off state after a failed start or enable. */
  private async teardown(): Promise<void> {
    const active = this.active;
    this.active = null;
    toolAuditObservers.unregister(OBSERVER_NAME);
    if (active) {
      active.recorder.abandon().catch(() => undefined);
    }
    await this.runner.stop(JOB_NAME).catch(() => undefined);
  }

  private host() {
    return {
      hostname: hostname(),
      osUser: userInfo().username,
      ffVersion: configService.getAppVersion(),
    };
  }

  /** Try the saved destination: an identity check and one small object. */
  async testConnection(): Promise<
    | { ok: true; identity: { account: string; arn: string; userId: string } | null }
    | { ok: false; code: string; message: string }
  > {
    const settings = await this.getSettings();
    if (!(settings.installationId && this.isComplete(settings))) {
      return { ok: false, code: 'INCOMPLETE', message: 'Save a bucket and region first' };
    }
    const spool = new Spool({
      dir: join(this.baseDir(), 'tool-audit', 'spool'),
      keyPath: join(this.baseDir(), 'tool-audit', 'spool.key'),
      maxBytes: 0,
      segmentBytes: 0,
    });
    const uploader = new Uploader({
      spool,
      cli: this.cli,
      target: () => targetOf(settings),
      installationId: settings.installationId,
      tmpDir: join(this.baseDir(), 'tool-audit', 'upload'),
      intervalMs: () => 0,
      drainRecorder: async () => undefined,
      heartbeat: () => undefined,
      maxSpoolBytes: 0,
    });
    const result = await uploader.test();
    return result.ok ? result : { ok: false, code: result.code, message: result.detail };
  }

  /** Delivery status. Off, this answers without touching anything. */
  getStatus(): ToolAuditStatus {
    const active = this.active;
    if (!active) {
      return {
        // A log that should be running but is not is on and unhealthy, never "off".
        enabled: this.configError !== null,
        code: this.configError === null ? 'off' : 'upload_failed',
        message: this.configError,
        fixCommand: null,
        identity: null,
        queuedRecords: 0,
        spooledBytes: 0,
        droppedRecords: 0,
        lastSuccessAt: null,
        lastError: this.configError,
        oldestUnsentAgeSec: null,
      };
    }
    return { enabled: true, ...active.uploader.status(active.recorder.counters()) };
  }

  /** Stop the upload loop. The recorder keeps writing the spool until `shutdown`. */
  stopUploads(): Promise<void> {
    return this.active ? this.runner.stop(JOB_NAME) : Promise.resolve();
  }

  /** Flush the queue to the spool and make one bounded final upload. Anything left stays for the next start. */
  async shutdown(): Promise<void> {
    await this.serial(async () => {
      const active = this.active;
      if (!active) {
        return;
      }
      toolAuditObservers.unregister(active.recorder.name);
      await active.recorder.close();
      await this.attempt(active, FINAL_ATTEMPT_MS);
      await active.spool.seal();
      this.active = null;
    });
  }

  isActive(): boolean {
    return this.active !== null;
  }
}

/** The observer list and the upload job are process-wide, so a process has one service. */
export function createToolAuditService(deps: ToolAuditDeps = {}): ToolAuditService {
  return new ToolAuditService(deps);
}
