import { describe, expect, it } from 'vitest';
import { bucketNameSchema, regionSchema, toolAuditConfigInputSchema } from './tool-audit';

describe('regionSchema', () => {
  it.each([
    'us-east-1',
    'eu-west-3',
    'ap-southeast-2',
    'us-gov-west-1',
    'eusc-de-east-1',
    'us-iso-east-1',
  ])('accepts %s', (region) => expect(regionSchema.safeParse(region).success).toBe(true));
  it.each(['', 'us east 1', 'US-EAST-1', 'useast1', 'us-east-'])('rejects %j', (region) =>
    expect(regionSchema.safeParse(region).success).toBe(false)
  );
});

describe('bucketNameSchema', () => {
  it.each(['my-audit-bucket', 'a.b.c', 'logs-2026', 'abc'])('accepts %s', (name) =>
    expect(bucketNameSchema.safeParse(name).success).toBe(true)
  );
  it.each([
    'ab',
    'Upper',
    'a..b',
    'a.-b',
    'a-.b',
    '192.168.0.1',
    'xn--bucket',
    'sthree-bucket',
    'amzn-s3-demo-x',
    'bucket-s3alias',
    'bucket--ol-s3',
    'bucket.mrap',
    'bucket--x-s3',
    '-start',
    'end-',
  ])('rejects %s', (name) => expect(bucketNameSchema.safeParse(name).success).toBe(false));
});

describe('awsCliPath', () => {
  const base = {
    enabled: false,
    bucket: '',
    region: '',
    prefix: '',
    profile: '',
    endpointUrl: '',
    kmsKeyId: '',
    uploadIntervalSec: 30,
  };
  it.each([
    '/usr/local/bin/aws',
    'C:\\Program Files\\Amazon\\AWSCLIV2\\aws.exe',
    'C:/aws/aws.exe',
    '\\\\server\\share\\aws.exe',
    '',
  ])('accepts %j', (awsCliPath) =>
    expect(toolAuditConfigInputSchema.safeParse({ ...base, awsCliPath }).success).toBe(true)
  );
  it.each(['aws', './aws', '../aws', 'aws.exe'])('rejects the relative path %j', (awsCliPath) =>
    expect(toolAuditConfigInputSchema.safeParse({ ...base, awsCliPath }).success).toBe(false)
  );
});
