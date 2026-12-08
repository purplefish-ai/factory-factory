import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AwsCli, type Exec } from './aws-cli';
import { Spool } from './spool';
import { CREDENTIAL_CHECK_MS, HEARTBEAT_MS, objectKey, stableId, Uploader } from './uploader';

const partition = { account: '123456789012', dt: '2026-12-06', hr: '09' };
const identityJson = JSON.stringify({ Account: '123456789012', Arn: 'arn:x', UserId: 'AROA:jane' });
const noQueue = { queued: 0, droppedTotal: 0 };

let root: string;
let spool: Spool;
let now: number;
let puts: { key: string; body: string; args: readonly string[] }[];
let putError: Error | null;
let identityError: Error | null;

const awsError = (stderr: string) => Object.assign(new Error('failed'), { stderr });

const exec: Exec = async (_file, args) => {
  if (args[0] === 'sts') {
    if (identityError) {
      throw identityError;
    }
    return { stdout: identityJson, stderr: '' };
  }
  if (putError) {
    throw putError;
  }
  const key = args[args.indexOf('--key') + 1]!;
  const body = gunzipSync(await readFile(args[args.indexOf('--body') + 1]!)).toString('utf8');
  puts.push({ key, body, args });
  return { stdout: '{}', stderr: '' };
};

function make(overrides: Partial<ConstructorParameters<typeof Uploader>[0]> = {}) {
  return new Uploader({
    spool,
    cli: new AwsCli(exec),
    target: () => ({
      bucket: 'audit',
      region: 'us-east-1',
      profile: 'prod',
      endpointUrl: null,
      kmsKeyId: null,
      awsCliPath: null,
      prefix: 'ff',
    }),
    installationId: 'inst-1',
    tmpDir: join(root, 'tmp'),
    intervalMs: () => 30_000,
    drainRecorder: async () => undefined,
    heartbeat: () => undefined,
    maxSpoolBytes: 1_000_000,
    now: () => now,
    random: () => 0,
    ...overrides,
  });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'uploader-'));
  now = 1_000_000;
  puts = [];
  putError = null;
  identityError = null;
  spool = new Spool({
    dir: join(root, 's'),
    keyPath: join(root, 'k'),
    maxBytes: 1_000_000,
    segmentBytes: 5_000_000,
    now: () => now,
  });
});
afterEach(() => rm(root, { recursive: true, force: true }));

const signal = () => new AbortController().signal;

describe('Uploader', () => {
  it('uploads a sealed segment under a partitioned key and deletes it', async () => {
    await spool.append(partition, 7, 'boot', ['{"a":1}', '{"b":2}']);
    const uploader = make();
    now += 31_000;
    await uploader.run(signal());
    expect(puts).toHaveLength(1);
    expect(puts[0]!.key).toMatch(
      /^ff\/v1\/account=123456789012\/dt=2026-12-06\/hr=09\/installation=inst-1\/7-boot-[0-9a-f]{16}\.ndjson\.gz$/
    );
    expect(puts[0]!.body).toBe('{"a":1}\n{"b":2}\n');
    expect(puts[0]!.args).toEqual(expect.arrayContaining(['--server-side-encryption', 'AES256']));
    expect(await spool.listSealed()).toEqual([]);
    expect(uploader.status(noQueue)).toMatchObject({
      code: 'ok',
      identity: { account: '123456789012' },
      spooledBytes: 0,
    });
    expect(uploader.status(noQueue).lastSuccessAt).not.toBeNull();
  });

  it('leaves a young open segment for later', async () => {
    await spool.append(partition, 1, 'b', ['x']);
    await make().run(signal());
    expect(puts).toHaveLength(0);
  });

  it('keeps a segment when the upload fails, backs off, and retries after the circuit', async () => {
    await spool.append(partition, 1, 'b', ['x']);
    putError = awsError('Could not connect to the endpoint URL');
    const uploader = make();
    now += 31_000;
    await uploader.run(signal());
    expect(uploader.status(noQueue)).toMatchObject({
      code: 'unreachable',
      message: expect.stringContaining('records are being kept'),
    });
    expect(await spool.listSealed()).toHaveLength(1);
    putError = null;
    await uploader.run(signal());
    expect(puts).toHaveLength(0);
    now += 60_000;
    await uploader.run(signal());
    expect(puts).toHaveLength(1);
    expect(uploader.status(noQueue).code).toBe('ok');
  });

  it('shows a stale login with its fix before any record is waiting, and clears it after login', async () => {
    identityError = awsError('Error loading SSO Token: Token for prod has expired');
    const uploader = make();
    await uploader.run(signal());
    const stale = uploader.status(noQueue);
    expect(stale).toMatchObject({
      code: 'credentials_stale',
      fixCommand: 'aws sso login --profile prod',
      identity: null,
    });
    expect(stale.message).toContain('aws sso login --profile prod');
    identityError = null;
    now += CREDENTIAL_CHECK_MS + 1;
    await uploader.run(signal());
    expect(uploader.status(noQueue)).toMatchObject({
      code: 'ok',
      identity: { account: '123456789012' },
    });
  });

  it('still uploads when only the identity check fails', async () => {
    await spool.append(partition, 1, 'b', ['x']);
    identityError = awsError('Could not connect to the endpoint URL');
    const uploader = make();
    now += 31_000;
    await uploader.run(signal());
    expect(puts).toHaveLength(1);
    expect(uploader.status(noQueue).code).toBe('ok');
  });

  it('reports starting before the first check', () => {
    expect(make().status(noQueue).code).toBe('starting');
  });

  it('emits a heartbeat when due, not on every tick', async () => {
    const heartbeat = vi.fn();
    const uploader = make({ heartbeat });
    await uploader.run(signal());
    await uploader.run(signal());
    expect(heartbeat).toHaveBeenCalledTimes(1);
    now += HEARTBEAT_MS + 1;
    await uploader.run(signal());
    expect(heartbeat).toHaveBeenCalledTimes(2);
  });

  it('discards a segment it cannot decrypt, and carries on', async () => {
    await spool.append(partition, 1, 'b', ['x']);
    await spool.seal();
    await writeFile(join(root, 'k'), Buffer.alloc(32, 9));
    const fresh = new Spool({
      dir: join(root, 's'),
      keyPath: join(root, 'k'),
      maxBytes: 1_000_000,
      segmentBytes: 5_000_000,
    });
    const uploader = make({ spool: fresh });
    await uploader.run(signal());
    expect(await fresh.listSealed()).toEqual([]);
    expect(puts).toHaveLength(0);
    expect(uploader.status(noQueue).lastError).toContain('cannot be decrypted');
  });

  it('reports a full spool until it drains', async () => {
    const uploader = make();
    uploader.noteSpoolFull();
    expect(uploader.status(noQueue).code).toBe('spool_full');
    await uploader.run(signal());
    expect(uploader.status(noQueue).code).toBe('ok');
  });

  it('makes a final attempt immediately when forced', async () => {
    await spool.append(partition, 1, 'b', ['x']);
    putError = awsError('Could not connect');
    const uploader = make();
    now += 31_000;
    await uploader.run(signal());
    expect(puts).toHaveLength(0);
    expect(uploader.status(noQueue).code).toBe('unreachable');
    putError = null;
    // The circuit is open, so a normal tick waits; a forced one goes now.
    await uploader.run(signal());
    expect(puts).toHaveLength(0);
    await uploader.run(signal(), true);
    expect(puts).toHaveLength(1);
  });

  it('writes the same key when it retries a segment, so an accepted-but-unconfirmed upload is not duplicated', async () => {
    await spool.append(partition, 1, 'b', ['x']);
    putError = awsError('Read timeout on endpoint URL');
    const uploader = make();
    now += 31_000;
    await uploader.run(signal());
    // The first attempt reached S3 but its answer was lost; record the key it used.
    const keys: string[] = [];
    const capture = new AwsCli((file, args, timeout, abort) => {
      if (args[0] === 's3api') {
        keys.push(args[args.indexOf('--key') + 1] ?? '');
      }
      return exec(file, args, timeout, abort);
    });
    putError = null;
    const again = make({ cli: capture });
    await again.run(signal(), true);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/\/1-b-[0-9a-f]{16}\.ndjson\.gz$/);
    expect(keys[0]).toBe(
      objectKey(
        'ff',
        { partition, firstSeq: 1, bootId: 'b' },
        'inst-1',
        stableId('123456789012~2026-12-06~09~1-b.seg')
      )
    );
  });

  it('shows a storage error as unhealthy until a write succeeds', () => {
    const uploader = make();
    uploader.noteStorageError();
    expect(uploader.status(noQueue).code).toBe('upload_failed');
    expect(uploader.status(noQueue).lastError).toContain('local spool');
    uploader.clearStorageError();
    expect(uploader.status(noQueue).code).not.toBe('upload_failed');
  });

  it('tests a connection to an S3-compatible store that has no STS, without an identity', async () => {
    identityError = awsError('Could not connect to the endpoint URL: sts');
    const uploader = make({
      target: () => ({
        bucket: 'audit',
        region: 'us-east-1',
        profile: null,
        endpointUrl: 'http://localhost:9000',
        kmsKeyId: null,
        awsCliPath: null,
        prefix: '',
      }),
    });
    expect(await uploader.test()).toEqual({ ok: true, identity: null });
    expect(await make().test()).toMatchObject({ ok: false, code: 'unreachable' });
  });

  it('does not send a delivered segment again when its local copy cannot be removed', async () => {
    await spool.append(partition, 1, 'b', ['x']);
    const failing = vi.spyOn(spool, 'remove').mockRejectedValueOnce(new Error('EPERM'));
    const uploader = make();
    now += 31_000;
    await uploader.run(signal());
    expect(puts).toHaveLength(1);
    failing.mockRestore();
    await uploader.run(signal());
    expect(puts).toHaveLength(1);
    expect(await spool.listSealed()).toEqual([]);
  });

  it('keeps a discarded segment on the status after later uploads succeed', async () => {
    await spool.append(partition, 1, 'b', ['x']);
    await spool.seal();
    await writeFile(join(root, 'k'), Buffer.alloc(32, 9));
    const bad = new Spool({
      dir: join(root, 's'),
      keyPath: join(root, 'k'),
      maxBytes: 1_000_000,
      segmentBytes: 5_000_000,
    });
    const uploader = make({ spool: bad });
    await uploader.run(signal());
    await bad.append(partition, 5, 'b', ['y']);
    await bad.seal();
    await uploader.run(signal());
    expect(puts).toHaveLength(1);
    expect(uploader.status(noQueue)).toMatchObject({ code: 'ok' });
    expect(uploader.status(noQueue).lastError).toContain('could not be decrypted');
  });

  it('passes its abort signal to the AWS CLI so a budget can end the process', async () => {
    await spool.append(partition, 1, 'b', ['x']);
    const seen: (AbortSignal | undefined)[] = [];
    const watching = new Uploader({
      spool,
      cli: new AwsCli((_file, args, _timeout, abort) => {
        seen.push(abort);
        return exec(_file, args, _timeout, abort);
      }),
      target: () => ({
        bucket: 'audit',
        region: 'us-east-1',
        profile: null,
        endpointUrl: null,
        kmsKeyId: null,
        awsCliPath: null,
        prefix: '',
      }),
      installationId: 'i',
      tmpDir: join(root, 'tmp'),
      intervalMs: () => 30_000,
      drainRecorder: async () => undefined,
      heartbeat: () => undefined,
      maxSpoolBytes: 1_000_000,
      now: () => now,
    });
    const controller = new AbortController();
    now += 31_000;
    await watching.run(controller.signal);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((abort) => abort === controller.signal)).toBe(true);
  });

  it('keeps one destination for a whole tick even if the settings change during it', async () => {
    await spool.append(partition, 1, 'b', ['x']);
    let bucket = 'old-bucket';
    const buckets: string[] = [];
    const uploader = make({
      target: () => ({
        bucket,
        region: 'us-east-1',
        profile: null,
        endpointUrl: null,
        kmsKeyId: null,
        awsCliPath: null,
        prefix: '',
      }),
      cli: new AwsCli(async (file, args, timeout, abort) => {
        if (args[0] === 's3api') {
          buckets.push(args[args.indexOf('--bucket') + 1] ?? '');
        }
        const result = await exec(file, args, timeout, abort);
        bucket = 'new-bucket';
        return result;
      }),
    });
    now += 31_000;
    await uploader.run(signal());
    expect(buckets).toEqual(['old-bucket']);
  });

  it('does nothing once aborted', async () => {
    await spool.append(partition, 1, 'b', ['x']);
    const controller = new AbortController();
    controller.abort();
    await make().run(controller.signal, true);
    expect(puts).toHaveLength(0);
  });

  it('tests the connection by writing a small object', async () => {
    const result = await make().test();
    expect(result).toMatchObject({ ok: true, identity: { account: '123456789012' } });
    expect(puts[0]!.key).toMatch(/^ff\/_connection-test\//);
    putError = awsError('An error occurred (AccessDenied)');
    expect(await make().test()).toMatchObject({ ok: false, code: 'access_denied' });
  });
});

describe('objectKey', () => {
  it('omits an empty prefix and trims a trailing slash', () => {
    const segment = { partition, firstSeq: 1, bootId: 'b' };
    expect(objectKey('', segment, 'i', 'u')).toBe(
      'v1/account=123456789012/dt=2026-12-06/hr=09/installation=i/1-b-u.ndjson.gz'
    );
    expect(objectKey('a/b/', segment, 'i', 'u').startsWith('a/b/v1/')).toBe(true);
  });
});
