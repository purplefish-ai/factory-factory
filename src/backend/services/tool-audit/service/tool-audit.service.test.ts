import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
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
  configService: { getBaseDir: () => '/unused', getAppVersion: () => '0.0.0-test' },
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
let puts: { key: string; body: string }[];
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
    key: args[args.indexOf('--key') + 1]!,
    body: gunzipSync(await readFile(args[args.indexOf('--body') + 1]!)).toString('utf8'),
  });
  return { stdout: '{}', stderr: '' };
};

function make() {
  return new ToolAuditService({ runner, cli: new AwsCli(exec), baseDir: () => root });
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

  it('keeps recording when delivery fails, and says why', async () => {
    putError = Object.assign(new Error('x'), { stderr: 'An error occurred (ExpiredToken)' });
    const service = make();
    await service.updateSettings(valid);
    emitIntent();
    await service.shutdown().catch(() => undefined);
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
