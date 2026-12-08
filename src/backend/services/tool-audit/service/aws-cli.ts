/**
 * Delivery through the AWS CLI.
 *
 * The audit uses the person's own AWS CLI login (the default credential chain,
 * SSO included), so no SDK is bundled for every user and no keys are stored.
 * Each call is an asynchronous `execFile`: the event loop is never blocked, and
 * nothing runs unless the feature is on.
 */
import { execFile } from 'node:child_process';
import { z } from 'zod';
import type { AwsIdentity, ToolAuditDeliveryCode } from '@/shared/tool-audit';

export interface AwsCliTarget {
  bucket: string;
  region: string;
  profile: string | null;
  endpointUrl: string | null;
  kmsKeyId: string | null;
  awsCliPath: string | null;
}

const callerIdentitySchema = z.object({ Account: z.string(), Arn: z.string(), UserId: z.string() });

export type ExecResult = { stdout: string; stderr: string };
/** `signal` ends the child process when a caller's time budget runs out. */
export type Exec = (
  file: string,
  args: readonly string[],
  timeoutMs: number,
  signal?: AbortSignal
) => Promise<ExecResult>;

export const defaultExec: Exec = (file, args, timeoutMs, signal) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { timeout: timeoutMs, maxBuffer: 1024 * 1024, signal },
      (error, stdout, stderr) => {
        if (error) {
          reject(Object.assign(error, { stdout, stderr }));
          return;
        }
        resolve({ stdout, stderr });
      }
    );
  });

export class AwsCliError extends Error {
  constructor(
    readonly code: Exclude<ToolAuditDeliveryCode, 'off' | 'starting' | 'ok' | 'spool_full'>,
    message: string
  ) {
    super(message);
    this.name = 'AwsCliError';
  }
}

const CHECKS: readonly [RegExp, AwsCliError['code']][] = [
  [
    /ExpiredToken|Token has expired|SSO session[^\n]*(?:expired|invalid)|sso login|Error loading SSO Token|refresh failed|Unable to refresh|token is expired/i,
    'credentials_stale',
  ],
  [
    /Unable to locate credentials|NoCredentialProviders|profile[^\n]*could not be found|Partial credentials|InvalidClientTokenId|SignatureDoesNotMatch|security token included in the request is invalid/i,
    'credentials_missing',
  ],
  [/AccessDenied|not authorized to perform|Forbidden|\(403\)/i, 'access_denied'],
  [
    /NoSuchBucket|PermanentRedirect|AuthorizationHeaderMalformed|IllegalLocationConstraint|InvalidBucketName|\(301\)|\(404\)/i,
    'bucket_invalid',
  ],
  [
    /Could not connect|timed out|Connect timeout|Read timeout|nodename nor servname|Name or service not known|Temporary failure in name resolution|EndpointConnectionError|Connection (?:reset|refused|was closed)|SSL validation failed/i,
    'unreachable',
  ],
];

/** Turn a failed `aws` call into a delivery status code. */
export function classifyAwsFailure(error: unknown): AwsCliError {
  const text = errorText(error);
  if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
    return new AwsCliError('cli_missing', 'The AWS CLI was not found');
  }
  if ((error as { killed?: boolean })?.killed || (error as Error)?.name === 'AbortError') {
    return new AwsCliError('unreachable', 'The AWS CLI did not answer in time');
  }
  for (const [pattern, code] of CHECKS) {
    if (pattern.test(text)) {
      return new AwsCliError(code, firstLine(text));
    }
  }
  return new AwsCliError('upload_failed', firstLine(text));
}

function errorText(error: unknown): string {
  const stderr = (error as { stderr?: unknown })?.stderr;
  if (typeof stderr === 'string' && stderr.trim().length > 0) {
    return stderr;
  }
  return error instanceof Error ? error.message : String(error);
}

function firstLine(text: string): string {
  const line = text.split('\n').find((candidate) => candidate.trim().length > 0) ?? text;
  return line.trim().slice(0, 300);
}

function base(target: AwsCliTarget, { s3 }: { s3: boolean }): string[] {
  return [
    '--no-cli-pager',
    '--cli-connect-timeout',
    '10',
    '--cli-read-timeout',
    '20',
    ...(target.profile ? ['--profile', target.profile] : []),
    ...(target.region ? ['--region', target.region] : []),
    // The endpoint override is for the S3-compatible store; STS has its own.
    ...(s3 && target.endpointUrl ? ['--endpoint-url', target.endpointUrl] : []),
  ];
}

export class AwsCli {
  constructor(
    private readonly exec: Exec = defaultExec,
    private readonly timeoutMs = 30_000
  ) {}

  private async run(
    target: AwsCliTarget,
    args: readonly string[],
    s3: boolean,
    signal?: AbortSignal
  ): Promise<ExecResult> {
    try {
      return await this.exec(
        target.awsCliPath ?? 'aws',
        [...args, ...base(target, { s3 })],
        this.timeoutMs,
        signal
      );
    } catch (error) {
      throw classifyAwsFailure(error);
    }
  }

  /** `sts:GetCallerIdentity`: who the login is, and proof that it works. */
  async identity(target: AwsCliTarget, signal?: AbortSignal): Promise<AwsIdentity> {
    const { stdout } = await this.run(
      target,
      ['sts', 'get-caller-identity', '--output', 'json'],
      false,
      signal
    );
    try {
      const raw = callerIdentitySchema.parse(JSON.parse(stdout));
      return { account: raw.Account, arn: raw.Arn, userId: raw.UserId };
    } catch {
      throw new AwsCliError('upload_failed', 'The AWS CLI returned an unreadable identity');
    }
  }

  /** `s3api put-object` from a file, with server-side encryption always requested. */
  async put(
    target: AwsCliTarget,
    key: string,
    filePath: string,
    signal?: AbortSignal
  ): Promise<void> {
    await this.run(
      target,
      [
        's3api',
        'put-object',
        '--bucket',
        target.bucket,
        '--key',
        key,
        '--body',
        filePath,
        '--content-type',
        'application/x-ndjson',
        '--content-encoding',
        'gzip',
        ...(target.kmsKeyId
          ? ['--server-side-encryption', 'aws:kms', '--ssekms-key-id', target.kmsKeyId]
          : ['--server-side-encryption', 'AES256']),
        '--output',
        'json',
      ],
      true,
      signal
    );
  }
}
