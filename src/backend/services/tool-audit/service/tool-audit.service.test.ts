import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toolAuditObservers } from '@/backend/interceptors/tool-audit-observers';
import { JobRunner } from '@/backend/services/job-runner.service';
import { AwsCli, type Exec } from './aws-cli';
import { ToolAuditError, ToolAuditService } from './tool-audit.service';

vi.mock('@/backend/services/logger.service', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('@/backend/services/config.service', () => ({
  configService: {
    getBaseDir: () => '/unused',
    getAppVersion: () => '0.0.0-test',
    getToolAuditLock: () => ({ locked: false, settings: {} }),
  },
}));

type Row = {
  id: string;
  installationId: string;
  updatedAt: Date;
  enabled: boolean;
  bucket: string;
  region: string;
  prefix: string;
  profile: string | null;
  endpointUrl: string | null;
  kmsKeyId: string | null;
  awsCliPath: string | null;
  uploadIntervalSec: number;
};
const db = vi.hoisted(() => ({ row: null as unknown, gets: 0 }));
vi.mock('@/backend/services/tool-audit/resources/tool-audit-config.accessor', () => ({
  toolAuditConfigAccessor: {
    get: () => {
      db.gets += 1;
      return Promise.resolve(db.row);
    },
    save: (data: object) => {
      db.row = {
        id: 'singleton',
        installationId: 'inst-1',
        updatedAt: new Date(),
        ...(db.row as object),
        ...data,
      };
      return Promise.resolve(db.row);
    },
  },
}));

const valid = {
  enabled: true,
  bucket: 'audit-bucket',
  region: 'us-east-1',
  prefix: 'ff',
  profile: '',
  endpointUrl: '',
  kmsKeyId: '',
  awsCliPath: '',
  uploadIntervalSec: 30,
};

let root: string;
let puts: { key: string; body: string; bucket: string }[];
let putError: Error | null;
let runner: JobRunner;

const exec: Exec = async (_file, args) => {
  if (args[0] === 'sts') {
    return {
      stdout: JSON.stringify({ Account: '123456789012', Arn: 'arn:x', UserId: 'u' }),
      stderr: '',
    };
  }
  if (putError) {
    throw putError;
  }
  puts.push({
    bucket: args[args.indexOf('--bucket') + 1] ?? '',
    key: args[args.indexOf('--key') + 1]!,
    body: gunzipSync(await readFile(args[args.indexOf('--body') + 1]!)).toString('utf8'),
  });
  return { stdout: '{}', stderr: '' };
};

function make(
  lock?: ConstructorParameters<typeof ToolAuditService>[0] extends infer D
    ? D extends { lock?: infer L }
      ? L
      : never
    : never
) {
  return new ToolAuditService({ runner, cli: new AwsCli(exec), baseDir: () => root, lock });
}

function emitIntent(command = 'aws s3 rm s3://prod-bucket/key') {
  toolAuditObservers.emit({
    phase: 'intent',
    toolUseId: 't1',
    toolName: 'Bash',
    kind: 'execute',
    input: { command },
    context: { sessionId: 's1', timestamp: new Date() },
  });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tool-audit-'));
  db.row = null;
  db.gets = 0;
  puts = [];
  putError = null;
  runner = new JobRunner();
});

afterEach(async () => {
  toolAuditObservers.unregister('tool-audit');
  // Stop a running upload loop before dropping it, or its timer outlives the test.
  await runner.stopAll();
  runner.reset();
  await rm(root, { recursive: true, force: true });
});

describe('ToolAuditService when off', () => {
  it('registers nothing and creates nothing', async () => {
    const service = make();
    await service.start();
    expect(db.gets).toBe(1);
    expect(toolAuditObservers.has()).toBe(false);
    // Never registered: asking the runner about the job throws.
    expect(() => runner.isRunning('tool-audit-upload')).toThrow();
    expect(await readdir(root)).toEqual([]);
    expect(service.isActive()).toBe(false);
    expect(service.getStatus()).toMatchObject({ enabled: false, code: 'off', queuedRecords: 0 });
    await service.stopUploads();
    await service.shutdown();
    expect(await readdir(root)).toEqual([]);
  });

  it('does not start from a saved row that is disabled', async () => {
    db.row = {
      ...valid,
      enabled: false,
      id: 'singleton',
      installationId: 'i',
      profile: null,
      endpointUrl: null,
      kmsKeyId: null,
      awsCliPath: null,
      updatedAt: new Date(),
    } satisfies Row;
    const service = make();
    await service.start();
    expect(toolAuditObservers.has()).toBe(false);
  });
});

describe('ToolAuditService when on', () => {
  it('enables live, registers the observer and the upload job, and delivers records', async () => {
    const service = make();
    await service.updateSettings(valid);
    expect(toolAuditObservers.has()).toBe(true);
    expect(runner.isRunning('tool-audit-upload')).toBe(true);
    emitIntent();
    await service.shutdown();
    expect(toolAuditObservers.has()).toBe(false);
    expect(puts.length).toBeGreaterThan(0);
    const lines = puts.flatMap((put) =>
      put.body
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    );
    expect(lines.map((line) => line.phase)).toEqual(expect.arrayContaining(['config', 'intent']));
    const intent = lines.find((line) => line.phase === 'intent');
    expect(intent.tool.input).toEqual({ command: 'aws s3 rm s3://prod-bucket/key' });
    expect(intent.installationId).toBe('inst-1');
    expect(puts[0]!.key).toMatch(/^ff\/v1\/account=(?:unknown|123456789012)\/dt=/);
  });

  it('starts from a saved enabled row at boot', async () => {
    db.row = {
      ...valid,
      id: 'singleton',
      installationId: 'i',
      profile: null,
      endpointUrl: null,
      kmsKeyId: null,
      awsCliPath: null,
      updatedAt: new Date(),
    } satisfies Row;
    const service = make();
    await service.start();
    expect(toolAuditObservers.has()).toBe(true);
    await service.shutdown();
  });

  it('refuses to enable without a bucket and region, and rejects bad input', async () => {
    const service = make();
    await expect(service.updateSettings({ ...valid, bucket: '' })).rejects.toMatchObject({
      code: 'INCOMPLETE',
    });
    await expect(service.updateSettings({ ...valid, region: '' })).rejects.toMatchObject({
      code: 'INCOMPLETE',
    });
    await expect(service.updateSettings({ ...valid, bucket: 'Not_Valid' })).rejects.toBeInstanceOf(
      ToolAuditError
    );
    await expect(service.updateSettings({ ...valid, prefix: '../x' })).rejects.toMatchObject({
      code: 'INVALID',
    });
    await expect(service.updateSettings({ ...valid, uploadIntervalSec: 5 })).rejects.toMatchObject({
      code: 'INVALID',
    });
    expect(toolAuditObservers.has()).toBe(false);
  });

  it('enabling twice is harmless', async () => {
    const service = make();
    await service.updateSettings(valid);
    await service.updateSettings(valid);
    expect(toolAuditObservers.has()).toBe(true);
    await service.shutdown();
  });

  it('disabling purges: only the disabled record is uploaded, and nothing stays on disk', async () => {
    const service = make();
    await service.updateSettings(valid);
    emitIntent('aws s3 rm s3://prod-bucket/secret-command');
    puts.length = 0;
    await service.updateSettings({ ...valid, enabled: false });
    expect(toolAuditObservers.has()).toBe(false);
    expect(runner.isRunning('tool-audit-upload')).toBe(false);
    expect(service.isActive()).toBe(false);
    const uploaded = puts.map((put) => put.body).join('');
    expect(uploaded).toContain('"action":"disabled"');
    expect(uploaded).not.toContain('secret-command');
    expect(existsSync(join(root, 'tool-audit', 'spool'))).toBe(false);
    expect(existsSync(join(root, 'tool-audit', 'spool.key'))).toBe(false);
    expect(service.getStatus().code).toBe('off');
  });

  it('purges even when the disabled record cannot be delivered', async () => {
    const service = make();
    await service.updateSettings(valid);
    emitIntent();
    putError = Object.assign(new Error('x'), { stderr: 'Could not connect to the endpoint URL' });
    await service.updateSettings({ ...valid, enabled: false });
    expect(existsSync(join(root, 'tool-audit', 'spool'))).toBe(false);
    expect(existsSync(join(root, 'tool-audit', 'spool.key'))).toBe(false);
    expect(toolAuditObservers.has()).toBe(false);
  });

  it('disabling twice is harmless', async () => {
    const service = make();
    await service.updateSettings(valid);
    await service.updateSettings({ ...valid, enabled: false });
    await service.updateSettings({ ...valid, enabled: false });
    expect(toolAuditObservers.has()).toBe(false);
  });

  it('writes a change to the old destination before it takes effect, and keeps what was queued', async () => {
    const service = make();
    await service.updateSettings(valid);
    emitIntent('aws s3 ls');
    await service.updateSettings({ ...valid, bucket: 'other-bucket' });
    const changed = puts
      .flatMap((put) =>
        put.body
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
      )
      .find((line) => line.phase === 'config' && line.config.action === 'changed');
    expect(changed.config.bucket).toBe('audit-bucket');
    expect(toolAuditObservers.has()).toBe(true);
    await service.shutdown();
  });

  it('keeps recording through a change, while its delivery to the old destination is in flight', async () => {
    let gateOn = false;
    let putStarted = false;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const gated: Exec = async (file, args, timeout, abort) => {
      if (gateOn && args[0] === 's3api') {
        putStarted = true;
        await gate;
      }
      return exec(file, args, timeout, abort);
    };
    const service = new ToolAuditService({ runner, cli: new AwsCli(gated), baseDir: () => root });
    await service.updateSettings(valid);
    gateOn = true;
    const change = service.updateSettings({ ...valid, bucket: 'other-bucket' });
    // The announcement is now being delivered, and the change has not taken effect.
    await vi.waitFor(() => expect(putStarted).toBe(true));
    expect(toolAuditObservers.has()).toBe(true);
    emitIntent('aws s3 ls during-change');
    expect(toolAuditObservers.has()).toBe(true);
    release();
    await change;
    expect(toolAuditObservers.has()).toBe(true);
    await service.shutdown();
    const commands = puts.flatMap((put) =>
      put.body
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line).tool?.input?.command)
    );
    expect(commands).toContain('aws s3 ls during-change');
  });

  it('uploads to the new destination after a change', async () => {
    const service = make();
    await service.updateSettings(valid);
    await service.updateSettings({ ...valid, bucket: 'other-bucket' });
    puts.length = 0;
    emitIntent('aws s3 ls after-change');
    await service.shutdown();
    const after = puts.filter((put) => put.body.includes('after-change'));
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((put) => put.bucket === 'other-bucket')).toBe(true);
  });

  it('refuses every change on a managed install', async () => {
    const service = make(() => ({
      locked: true,
      settings: { bucket: '', region: '', prefix: '', profile: '', endpointUrl: '', kmsKeyId: '' },
    }));
    expect(service.isLocked()).toBe(true);
    await expect(service.updateSettings(valid)).rejects.toMatchObject({ code: 'LOCKED' });
    await expect(service.updateSettings({ ...valid, enabled: false })).rejects.toMatchObject({
      code: 'LOCKED',
    });
    expect(toolAuditObservers.has()).toBe(false);
  });

  it('configures itself from the environment on a managed install', async () => {
    const lock = () => ({
      locked: true,
      settings: {
        bucket: 'managed-bucket',
        region: 'eu-west-1',
        prefix: 'sec',
        profile: 'audit',
        endpointUrl: '',
        kmsKeyId: '',
      },
    });
    const service = make(lock);
    await service.start();
    expect(toolAuditObservers.has()).toBe(true);
    expect(await service.getSettings()).toMatchObject({
      enabled: true,
      bucket: 'managed-bucket',
      region: 'eu-west-1',
      prefix: 'sec',
      profile: 'audit',
    });
    await service.shutdown();
  });

  const managedLock =
    (settings: Partial<Record<string, string>> = {}) =>
    () => ({
      locked: true,
      settings: {
        bucket: 'managed-bucket',
        region: 'eu-west-1',
        prefix: '',
        profile: '',
        endpointUrl: '',
        kmsKeyId: '',
        ...settings,
      },
    });

  it('fails visibly, not open, when a managed install names no usable destination', async () => {
    const service = make(managedLock({ bucket: 'Not_Valid' }));
    await service.start();
    expect(toolAuditObservers.has()).toBe(false);
    expect(service.getStatus()).toMatchObject({ enabled: true, code: 'upload_failed' });
    expect(service.getStatus().message).toContain('manages the audit log');
  });

  it('does not keep recording to a destination a user saved before the install was managed', async () => {
    db.row = {
      ...valid,
      id: 'singleton',
      installationId: 'i',
      profile: null,
      endpointUrl: null,
      kmsKeyId: null,
      awsCliPath: null,
      updatedAt: new Date(),
    } satisfies Row;
    const service = make(managedLock({ region: '' }));
    await service.start();
    expect(toolAuditObservers.has()).toBe(false);
    expect(service.getStatus().enabled).toBe(true);
    expect(service.getStatus().code).toBe('upload_failed');
  });

  it('tells the old destination when a managed install moves the log', async () => {
    db.row = {
      ...valid,
      id: 'singleton',
      installationId: 'i',
      profile: null,
      endpointUrl: null,
      kmsKeyId: null,
      awsCliPath: null,
      updatedAt: new Date(),
    } satisfies Row;
    const service = make(managedLock({ bucket: 'new-managed-bucket' }));
    await service.start();
    await service.shutdown();
    const entries = puts.flatMap((put) =>
      put.body
        .trim()
        .split('\n')
        .map((line) => ({ bucket: put.bucket, line: JSON.parse(line) }))
    );
    const changed = entries.filter(
      (entry) => entry.line.phase === 'config' && entry.line.config.action === 'changed'
    );
    expect(changed.map((entry) => entry.bucket)).toEqual(
      expect.arrayContaining(['audit-bucket', 'new-managed-bucket'])
    );
  });

  it('overwrites a saved CLI path and interval with the managed defaults on every start', async () => {
    db.row = {
      ...valid,
      id: 'singleton',
      installationId: 'i',
      profile: null,
      endpointUrl: null,
      kmsKeyId: null,
      awsCliPath: '/opt/aws',
      uploadIntervalSec: 120,
      updatedAt: new Date(),
    } satisfies Row;
    const service = make(managedLock());
    await service.start();
    expect(await service.getSettings()).toMatchObject({ awsCliPath: '', uploadIntervalSec: 30 });
    await service.shutdown();
  });

  it('removes what an interrupted disable left behind when started saved as off', async () => {
    const leftover = join(root, 'tool-audit', 'spool');
    await mkdir(leftover, { recursive: true });
    await writeFile(join(leftover, 'x.seg'), 'plaintext?');
    await writeFile(join(root, 'tool-audit', 'spool.key'), Buffer.alloc(32));
    db.row = {
      ...valid,
      enabled: false,
      id: 'singleton',
      installationId: 'i',
      profile: null,
      endpointUrl: null,
      kmsKeyId: null,
      awsCliPath: null,
      updatedAt: new Date(),
    } satisfies Row;
    await make().start();
    expect(existsSync(join(root, 'tool-audit'))).toBe(false);
  });

  it('touches nothing at start when the log was never saved', async () => {
    const stray = join(root, 'tool-audit', 'note');
    await mkdir(join(root, 'tool-audit'), { recursive: true });
    await writeFile(stray, 'not ours to delete');
    await make().start();
    expect(existsSync(stray)).toBe(true);
  });

  it('does not stop the server from starting when activation fails', async () => {
    db.row = {
      ...valid,
      id: 'singleton',
      installationId: 'i',
      profile: null,
      endpointUrl: null,
      kmsKeyId: null,
      awsCliPath: null,
      updatedAt: new Date(),
    } satisfies Row;
    await writeFile(join(root, 'tool-audit'), 'a file where the directory should be');
    const service = make();
    await expect(service.start()).resolves.toBeUndefined();
    expect(toolAuditObservers.has()).toBe(false);
    expect(service.isActive()).toBe(false);
  });

  it('removes a stale compressed copy when enabled', async () => {
    const upload = join(root, 'tool-audit', 'upload');
    await mkdir(upload, { recursive: true });
    await writeFile(join(upload, 'old.gz'), 'x');
    const service = make();
    await service.updateSettings(valid);
    expect(existsSync(join(upload, 'old.gz'))).toBe(false);
    await service.shutdown();
  });

  it('returns from a final attempt within its budget when the bucket never answers', async () => {
    // Only the timer the budget uses; the drain needs the real setImmediate.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const hang = new ToolAuditService({
        runner,
        // Never answers, but ends when told to, as the real CLI does.
        cli: new AwsCli(
          (_file, _args, _timeout, abort) =>
            new Promise((_resolve, reject) => {
              abort?.addEventListener('abort', () =>
                reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
              );
            })
        ),
        baseDir: () => root,
      });
      const started = hang.updateSettings(valid);
      await vi.advanceTimersByTimeAsync(0);
      emitIntent();
      let settled = false;
      const stopped = hang.shutdown().then(() => {
        settled = true;
      });
      // The budget's timer is created once the queue has been written to disk, so
      // keep moving the clock until the shutdown returns.
      await vi.waitFor(
        async () => {
          await vi.advanceTimersByTimeAsync(1000);
          expect(settled).toBe(true);
        },
        { timeout: 4000, interval: 10 }
      );
      await stopped;
      await started.catch(() => undefined);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a log that could not start as on and unhealthy, never as off', async () => {
    db.row = {
      ...valid,
      id: 'singleton',
      installationId: 'i',
      profile: null,
      endpointUrl: null,
      kmsKeyId: null,
      awsCliPath: null,
      updatedAt: new Date(),
    } satisfies Row;
    await writeFile(join(root, 'tool-audit'), 'a file where the directory should be');
    const service = make();
    await service.start();
    expect(service.getStatus()).toMatchObject({ enabled: true, code: 'upload_failed' });
    expect(service.getStatus().message).toContain('could not start');
  });

  it('shows an enable that failed to start as on and unhealthy, not off', async () => {
    await writeFile(join(root, 'tool-audit'), 'a file where the directory should be');
    const service = make();
    await expect(service.updateSettings(valid)).rejects.toBeDefined();
    expect(service.getStatus()).toMatchObject({ enabled: true, code: 'upload_failed' });
    expect(toolAuditObservers.has()).toBe(false);
  });

  it('writes a change to the new destination too', async () => {
    const service = make();
    await service.updateSettings(valid);
    await service.updateSettings({ ...valid, bucket: 'other-bucket' });
    await service.shutdown();
    const changed = puts
      .flatMap((put) =>
        put.body
          .trim()
          .split('\n')
          .map((line) => ({ bucket: put.bucket, line: JSON.parse(line) }))
      )
      .filter((entry) => entry.line.phase === 'config' && entry.line.config.action === 'changed');
    expect(changed.map((entry) => [entry.bucket, entry.line.config.bucket])).toEqual(
      expect.arrayContaining([
        ['audit-bucket', 'audit-bucket'],
        ['other-bucket', 'other-bucket'],
      ])
    );
  });

  it('keeps recording when delivery fails, and says why', async () => {
    putError = Object.assign(new Error('x'), { stderr: 'An error occurred (ExpiredToken)' });
    const service = make();
    await service.updateSettings(valid);
    emitIntent();
    await service.shutdown();
    expect(puts).toEqual([]);
    expect(existsSync(join(root, 'tool-audit', 'spool'))).toBe(true);
  });

  it('tests a saved destination', async () => {
    const service = make();
    expect(await service.testConnection()).toMatchObject({ ok: false, code: 'INCOMPLETE' });
    await service.updateSettings({ ...valid, enabled: false });
    expect(await service.testConnection()).toMatchObject({
      ok: true,
      identity: { account: '123456789012' },
    });
    putError = Object.assign(new Error('x'), { stderr: 'AccessDenied' });
    expect(await service.testConnection()).toMatchObject({ ok: false, code: 'access_denied' });
    expect(toolAuditObservers.has()).toBe(false);
  });
});
