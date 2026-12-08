import type { ToolAuditDeliveryCode } from '@/shared/tool-audit';

/** What the person is told, and the command that fixes it, for each delivery code. */
export function deliveryMessage(
  code: ToolAuditDeliveryCode,
  profile: string | null,
  detail: string | null
): { message: string | null; fixCommand: string | null } {
  const login = `aws sso login${profile ? ` --profile ${profile}` : ''}`;
  switch (code) {
    case 'credentials_stale':
      return {
        message: `Your AWS login has expired, so audit records are not being delivered. Run \`${login}\` and delivery resumes.`,
        fixCommand: login,
      };
    case 'credentials_missing':
      return {
        message:
          'No AWS credentials were found, so audit records are not being delivered. Sign in with the AWS CLI (aws sso login, or aws configure), or check the profile name.',
        fixCommand: null,
      };
    case 'access_denied':
      return {
        message:
          'The bucket refused the upload. Check that this AWS identity may write (s3:PutObject) under the prefix.',
        fixCommand: null,
      };
    case 'bucket_invalid':
      return {
        message: 'The bucket was not found. Check the bucket name and region.',
        fixCommand: null,
      };
    case 'unreachable':
      return {
        message: 'AWS could not be reached. Check the network; records are being kept locally.',
        fixCommand: null,
      };
    case 'cli_missing':
      return {
        message:
          'The AWS CLI was not found. Install AWS CLI v2, or set its path in the audit log settings.',
        fixCommand: null,
      };
    case 'upload_failed':
      return {
        message: `Uploading audit records failed${detail ? `: ${detail}` : ''}.`,
        fixCommand: null,
      };
    case 'spool_full':
      return {
        message:
          'The local audit spool on disk is full and records are being lost. Restore delivery now.',
        fixCommand: null,
      };
    default:
      return { message: null, fixCommand: null };
  }
}
