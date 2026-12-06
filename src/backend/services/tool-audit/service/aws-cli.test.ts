import { describe, expect, it, vi } from 'vitest';
import { AwsCli, type AwsCliTarget, classifyAwsFailure, type Exec } from './aws-cli';

const target: AwsCliTarget = {
  bucket: 'audit-bucket',
  region: 'us-east-1',
  profile: 'prod-audit',
  endpointUrl: null,
  kmsKeyId: null,
  awsCliPath: null,
};

const failure = (stderr: string, extra: object = {}) =>
  Object.assign(new Error('failed'), { stderr, ...extra });

describe('classifyAwsFailure', () => {
  it.each([
    ['An error occurred (ExpiredToken) when calling the PutObject operation', 'credentials_stale'],
    ['Error loading SSO Token: Token for prod has expired', 'credentials_stale'],
    [
      'The SSO session associated with this profile has expired or is otherwise invalid',
      'credentials_stale',
    ],
    [
      'Unable to locate credentials. You can configure credentials by running "aws configure".',
      'credentials_missing',
    ],
    ['The config profile (prod) could not be found', 'credentials_missing'],
    [
      'An error occurred (AccessDenied) when calling the PutObject operation: Access Denied',
      'access_denied',
    ],
    ['An error occurred (NoSuchBucket) when calling the PutObject operation', 'bucket_invalid'],
    [
      'An error occurred (PermanentRedirect) when calling the PutObject operation',
      'bucket_invalid',
    ],
    ['Could not connect to the endpoint URL: "https://s3.us-east-1.amazonaws.com/"', 'unreachable'],
    ['Read timeout on endpoint URL', 'unreachable'],
    ['something unexpected', 'upload_failed'],
  ])('maps %s to %s', (stderr, code) => {
    expect(classifyAwsFailure(failure(stderr)).code).toBe(code);
  });

  it('maps a missing binary and a timeout', () => {
    expect(classifyAwsFailure(Object.assign(new Error('x'), { code: 'ENOENT' })).code).toBe(
      'cli_missing'
    );
    expect(classifyAwsFailure(failure('', { killed: true })).code).toBe('unreachable');
  });
});

describe('AwsCli', () => {
  it('reads the caller identity', async () => {
    const exec = vi.fn<Exec>().mockResolvedValue({
      stdout: JSON.stringify({
        Account: '123456789012',
        Arn: 'arn:aws:sts::123456789012:assumed-role/R/jane@example.com',
        UserId: 'AROA:jane@example.com',
      }),
      stderr: '',
    });
    const identity = await new AwsCli(exec).identity(target);
    expect(identity).toEqual({
      account: '123456789012',
      arn: 'arn:aws:sts::123456789012:assumed-role/R/jane@example.com',
      userId: 'AROA:jane@example.com',
    });
    const [file, args] = exec.mock.calls[0]!;
    expect(file).toBe('aws');
    expect(args).toEqual(
      expect.arrayContaining([
        'sts',
        'get-caller-identity',
        '--profile',
        'prod-audit',
        '--region',
        'us-east-1',
      ])
    );
  });

  it('does not send the S3 endpoint override to STS', async () => {
    const exec = vi.fn<Exec>().mockResolvedValue({
      stdout: JSON.stringify({ Account: '1', Arn: 'a', UserId: 'u' }),
      stderr: '',
    });
    await new AwsCli(exec).identity({ ...target, endpointUrl: 'http://localhost:9000' });
    expect(exec.mock.calls[0]![1]).not.toContain('--endpoint-url');
  });

  it('puts an object with server-side encryption, SSE-KMS when a key is set', async () => {
    const exec = vi.fn<Exec>().mockResolvedValue({ stdout: '{}', stderr: '' });
    const cli = new AwsCli(exec);
    const abort = new AbortController();
    await cli.put(target, 'p/v1/x.ndjson.gz', '/tmp/x.gz', abort.signal);
    expect(exec.mock.calls[0]![3]).toBe(abort.signal);
    expect(exec.mock.calls[0]![1]).toEqual(
      expect.arrayContaining([
        '--content-type',
        'application/x-ndjson',
        '--content-encoding',
        'gzip',
      ])
    );
    expect(exec.mock.calls[0]![1]).toEqual(
      expect.arrayContaining([
        '--bucket',
        'audit-bucket',
        '--key',
        'p/v1/x.ndjson.gz',
        '--body',
        '/tmp/x.gz',
        '--server-side-encryption',
        'AES256',
      ])
    );
    await cli.put(
      {
        ...target,
        kmsKeyId: 'alias/audit',
        endpointUrl: 'http://localhost:9000',
        awsCliPath: '/opt/aws',
      },
      'k',
      '/tmp/x.gz'
    );
    const [file, args] = exec.mock.calls[1]!;
    expect(file).toBe('/opt/aws');
    expect(args).toEqual(
      expect.arrayContaining([
        'aws:kms',
        '--ssekms-key-id',
        'alias/audit',
        '--endpoint-url',
        'http://localhost:9000',
      ])
    );
  });

  it('passes the caller a classified error', async () => {
    const exec = vi.fn<Exec>().mockRejectedValue(failure('ExpiredToken'));
    await expect(new AwsCli(exec).put(target, 'k', '/f')).rejects.toMatchObject({
      code: 'credentials_stale',
    });
  });

  it('rejects an unreadable identity', async () => {
    const exec = vi.fn<Exec>().mockResolvedValue({ stdout: 'not json', stderr: '' });
    await expect(new AwsCli(exec).identity(target)).rejects.toMatchObject({
      code: 'upload_failed',
    });
  });
});
