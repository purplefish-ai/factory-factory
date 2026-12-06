/**
 * Wire contracts of the tool-call audit log: the record written to the bucket,
 * the destination settings and the delivery status. One definition serves the
 * writer, the tests, the admin panel and the schema analysts read.
 */
import { z } from 'zod';

export const TOOL_AUDIT_SCHEMA_VERSION = 1;

/** S3 bucket naming rules: 3 to 63 lowercase letters, digits, dots and hyphens. */
export const bucketNameSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'Not a valid S3 bucket name')
  .refine(
    (name) =>
      !(
        name.includes('..') ||
        name.includes('.-') ||
        name.includes('-.') ||
        /^\d{1,3}(?:\.\d{1,3}){3}$/.test(name) ||
        /^(?:xn--|sthree-|amzn-s3-demo-)/.test(name) ||
        /(?:-s3alias|--ol-s3|\.mrap|--x-s3)$/.test(name)
      ),
    'Not a valid S3 bucket name'
  );
export const regionSchema = z
  .string()
  .regex(/^[a-z]{2,}(?:-[a-z0-9]+)+-\d{1,2}$/, 'Not an AWS region');
export const prefixSchema = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9!_.*'()=/-]*$/, "Use letters, digits and ! _ . * ' ( ) = / -")
  .refine((value) => !(value.startsWith('/') || value.includes('//') || value.includes('..')), {
    message: 'No leading slash, empty segment or ..',
  });
const profileSchema = z
  .string()
  .regex(/^[A-Za-z0-9_.@:][A-Za-z0-9_.@:-]{0,127}$/, 'Not a valid profile name');
const endpointSchema = z
  .string()
  .max(300)
  .refine((value) => /^https?:\/\/[^\s]+$/.test(value), 'Must be an http(s) URL');
const kmsKeySchema = z.string().regex(/^[A-Za-z0-9:/_-]{1,2048}$/, 'Not a valid KMS key');
const cliPathSchema = z
  .string()
  .max(500)
  .regex(/^(?:\/|[A-Za-z]:[\\/]|\\\\)[^\0\n]*$/, 'Use an absolute path');

/** Seconds between uploads. The admin form validates with the same rule. */
export const uploadIntervalSchema = z.number().int().min(10).max(300);

/** What the admin saves. Empty strings clear an optional field. */
export const toolAuditConfigInputSchema = z.object({
  enabled: z.boolean(),
  bucket: z.union([bucketNameSchema, z.literal('')]),
  region: z.union([regionSchema, z.literal('')]),
  prefix: prefixSchema,
  profile: z.union([profileSchema, z.literal('')]),
  endpointUrl: z.union([endpointSchema, z.literal('')]),
  kmsKeyId: z.union([kmsKeySchema, z.literal('')]),
  awsCliPath: z.union([cliPathSchema, z.literal('')]),
  uploadIntervalSec: uploadIntervalSchema,
});
export type ToolAuditConfigInput = z.infer<typeof toolAuditConfigInputSchema>;

export const toolAuditDeliveryCodeSchema = z.enum([
  'off',
  'starting',
  'ok',
  'credentials_stale',
  'credentials_missing',
  'access_denied',
  'bucket_invalid',
  'unreachable',
  'cli_missing',
  'upload_failed',
  'spool_full',
]);
export type ToolAuditDeliveryCode = z.infer<typeof toolAuditDeliveryCodeSchema>;

export const awsIdentitySchema = z.object({
  account: z.string(),
  arn: z.string(),
  userId: z.string(),
});
export type AwsIdentity = z.infer<typeof awsIdentitySchema>;

export const toolAuditStatusSchema = z.object({
  enabled: z.boolean(),
  code: toolAuditDeliveryCodeSchema,
  /** Present when delivery is unhealthy: what to do about it. */
  message: z.string().nullable(),
  /** A command to run, such as `aws sso login --profile x`, when one fixes it. */
  fixCommand: z.string().nullable(),
  identity: awsIdentitySchema.nullable(),
  queuedRecords: z.number().int(),
  spooledBytes: z.number().int(),
  droppedRecords: z.number().int(),
  lastSuccessAt: z.string().nullable(),
  lastError: z.string().nullable(),
  oldestUnsentAgeSec: z.number().int().nullable(),
});
export type ToolAuditStatus = z.infer<typeof toolAuditStatusSchema>;

const phaseSchema = z.enum([
  'intent',
  'completed',
  'orphaned',
  'permission',
  'config',
  'heartbeat',
  'gap',
]);

const failureCategorySchema = z.enum([
  'denied_by_user',
  'denied_by_policy',
  'cancelled',
  'nonzero_exit',
  'tool_error',
  'timeout',
  'no_terminal_status',
  'provider_error',
]);

export const toolAuditRecordSchema = z.object({
  schemaVersion: z.literal(TOOL_AUDIT_SCHEMA_VERSION),
  eventId: z.string(),
  phase: phaseSchema,
  occurredAt: z.string(),
  installationId: z.string(),
  bootId: z.string(),
  seq: z.number().int(),
  host: z.object({ hostname: z.string(), osUser: z.string(), ffVersion: z.string() }),
  awsIdentity: awsIdentitySchema.nullable(),
  actor: z
    .object({
      provider: z.enum(['CLAUDE', 'CODEX']).nullable(),
      model: z.string().nullable(),
      permissionPreset: z.string().nullable(),
      sessionId: z.string(),
      sessionOrigin: z.string().nullable(),
      subagentId: z.string().nullable(),
    })
    .optional(),
  scope: z
    .object({
      projectId: z.string().nullable(),
      workspaceId: z.string().nullable(),
      branch: z.string().nullable(),
      cwd: z.string().nullable(),
    })
    .optional(),
  tool: z
    .object({
      toolUseId: z.string(),
      name: z.string(),
      kind: z.string().nullable(),
      input: z.record(z.string(), z.unknown()),
      files: z.array(
        z.object({
          path: z.string(),
          op: z.enum(['edit', 'delete', 'move']),
          sha256: z.string().nullable(),
          bytes: z.number().int().nullable(),
        })
      ),
      inputTruncated: z.boolean(),
    })
    .optional(),
  permission: z
    .object({
      decision: z.enum(['allowed', 'denied', 'cancelled', 'none']),
      decidedBy: z.enum(['user', 'automatic']).nullable(),
    })
    .optional(),
  result: z
    .object({
      status: z.enum(['succeeded', 'failed', 'denied', 'cancelled', 'orphaned']),
      exitCode: z.number().int().nullable(),
      signal: z.string().nullable(),
      durationMs: z.number().int().nullable(),
      failure: z
        .object({ category: failureCategorySchema, reason: z.string().nullable() })
        .nullable(),
    })
    .optional(),
  config: z
    .object({
      action: z.enum(['enabled', 'disabled', 'changed']),
      bucket: z.string(),
      prefix: z.string(),
    })
    .optional(),
  gap: z
    .object({
      dropped: z.number().int(),
      reason: z.enum(['queue_full', 'spool_full', 'record_failed', 'write_failed']),
    })
    .optional(),
  redactions: z.number().int(),
});
export type ToolAuditRecord = z.infer<typeof toolAuditRecordSchema>;
