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
import { Recorder } from './recorder';
import { Spool } from './spool';
import { Uploader, type UploadTarget } from './uploader';

const logger = createLogger('tool-audit');

const JOB_NAME = 'tool-audit-upload';
const SPOOL_MAX_BYTES = 256 * 1024 * 1024;
const SEGMENT_BYTES = 5 * 1024 * 1024;
/** How long a config change or a final upload may wait for the bucket. */
const FINAL_ATTEMPT_MS = 5000;

export type ToolAuditSettings = ToolAuditConfigInput & { installationId: string | null };

export class ToolAuditError extends Error {
  constructor(
    readonly code: 'INVALID' | 'INCOMPLETE',
    message: string
  ) {
    super(message);
    this.name = 'ToolAuditError';
  }
}

export type ToolAuditDeps = {
  runner?: JobRunner;
  cli?: AwsCli;
  baseDir?: () => string;
  now?: () => number;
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

export class ToolAuditService {
  private readonly runner: JobRunner;
  private readonly cli: AwsCli;
  private readonly baseDir: () => string;
  private active: Active | null = null;
  private resolveSession: ((sessionId: string) => SessionFacts | undefined) | undefined;
  /** Serialises enable, disable and change so they never interleave. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(deps: ToolAuditDeps = {}) {
    this.runner = deps.runner ?? jobRunner;
    this.cli = deps.cli ?? new AwsCli();
    this.baseDir = deps.baseDir ?? (() => configService.getBaseDir());
  }

  /** Orchestration supplies how a session's model, preset and origin are looked up. */
  setSessionResolver(resolve: (sessionId: string) => SessionFacts | undefined): void {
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
      const settings = toSettings(await toolAuditConfigAccessor.get());
      if (settings.enabled && settings.installationId && this.isComplete(settings)) {
        await this.activate({ ...settings, installationId: settings.installationId });
      }
    });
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
    return this.serial(async () => {
      const parsed = toolAuditConfigInputSchema.safeParse(raw);
      if (!parsed.success) {
        throw new ToolAuditError('INVALID', parsed.error.issues[0]?.message ?? 'Invalid settings');
      }
      const input = parsed.data;
      if (input.enabled && !(input.bucket && input.region)) {
        throw new ToolAuditError(
          'INCOMPLETE',
          'Save a bucket and region before turning the log on'
        );
      }
      const before = this.active;
      // Turning it off announces itself in `deactivate`, which discards what is
      // queued; a change keeps the queue, so it announces here.
      if (before && input.enabled) {
        await this.announce(before, 'changed', before.settings);
      }
      const row = await toolAuditConfigAccessor.save(toData(input));
      const settings = toSettings(row);
      const installationId = row.installationId;
      if (!input.enabled) {
        await this.deactivate();
      } else if (before) {
        await this.deactivate({ keepSpool: true });
        await this.activate({ ...settings, installationId }, 'changed');
      } else {
        await this.activate({ ...settings, installationId }, 'enabled');
      }
      return settings;
    });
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

  /** Drain the recorder and make one bounded upload attempt. Never throws. */
  private async attempt(active: Active, budgetMs: number): Promise<void> {
    try {
      await active.recorder.drain();
      await active.uploader.run(AbortSignal.timeout(budgetMs), true);
    } catch (error) {
      logger.warn('Bounded audit upload failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async activate(
    settings: ToolAuditSettings & { installationId: string },
    announce?: 'enabled' | 'changed'
  ): Promise<void> {
    if (this.active) {
      return;
    }
    const root = join(this.baseDir(), 'tool-audit');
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
        host: {
          hostname: hostname(),
          osUser: userInfo().username,
          ffVersion: configService.getAppVersion(),
        },
        resolveSession: (sessionId) => this.resolveSession?.(sessionId),
      },
      spool,
      getIdentity: () => uploader?.getIdentity() ?? null,
      onLoss: (reason) => {
        if (reason === 'spool_full') {
          uploader?.noteSpoolFull();
        }
      },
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
   * Turn the log off in the process. Disabling for good purges: the records still
   * unsent are discarded, one `config: disabled` record gets a bounded attempt, and
   * the spool and its key are deleted. `keepSpool` is for a destination change,
   * where what is queued still goes out.
   */
  private async deactivate(options: { keepSpool?: boolean } = {}): Promise<void> {
    const active = this.active;
    if (!active) {
      return;
    }
    toolAuditObservers.unregister(active.recorder.name);
    await this.runner.stop(JOB_NAME);
    if (options.keepSpool) {
      await active.recorder.close();
      await active.spool.seal();
      this.active = null;
      return;
    }
    const seq = await active.recorder.abandon();
    await active.spool.purge();
    const last = new Recorder({
      env: {
        installationId: active.settings.installationId,
        bootId: randomUUID(),
        host: {
          hostname: hostname(),
          osUser: userInfo().username,
          ffVersion: configService.getAppVersion(),
        },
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
    await active.uploader
      .run(AbortSignal.timeout(FINAL_ATTEMPT_MS), true)
      .catch((error: unknown) => {
        logger.warn('Disabled record was not delivered', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    await active.spool.purge();
    this.active = null;
    logger.info('Tool audit log disabled and purged');
  }

  /** Try the saved destination: an identity check and one small object. */
  async testConnection(): Promise<
    | { ok: true; identity: { account: string; arn: string; userId: string } }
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
        enabled: false,
        code: 'off',
        message: null,
        fixCommand: null,
        identity: null,
        queuedRecords: 0,
        spooledBytes: 0,
        droppedRecords: 0,
        lastSuccessAt: null,
        lastError: null,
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
