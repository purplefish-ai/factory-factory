import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { boundReason, MAX_INPUT_BYTES, redactText, reduceInput, truncateChars } from './redact';

describe('redactText', () => {
  it.each([
    ['AKIAIOSFODNN7EXAMPLE', 'aws-access-key'],
    ['aws_secret_access_key=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'aws-secret'],
    ['curl -H "Authorization: Bearer abcdef1234567890"', 'authorization'],
    ['ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'github-token'],
    ['xoxb-1234567890-abcdefghij', 'slack-token'],
    ['-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----', 'pem'],
    ['mysql --password hunter2secret', 'flag-secret'],
    ['tool --api-key=abc123def456', 'flag-secret'],
    ['DB_PASSWORD=hunter2secret ./run', 'env-secret'],
  ])('removes the secret in %s', (text, kind) => {
    const { text: out, count } = redactText(text);
    expect(out).toContain(`[REDACTED:${kind}]`);
    expect(count).toBeGreaterThan(0);
    expect(out).not.toMatch(/hunter2secret|EXAMPLEKEY|abcdef1234567890|abc123def456|\babc\n/);
  });

  it.each([
    'aws s3 rm s3://prod-bucket/key --recursive',
    'aws s3 sync . s3://prod-bucket --profile prod-admin',
    'aws ec2 terminate-instances --instance-ids i-0123456789abcdef0',
    'git push origin main',
  ])('leaves the command alone: %s', (command) => {
    expect(redactText(command)).toEqual({ text: command, count: 0 });
  });

  it('keeps the command verb and target around a secret', () => {
    const { text } = redactText('aws s3 cp x s3://prod-bucket --token abcdefgh123456');
    expect(text).toBe('aws s3 cp x s3://prod-bucket --token [REDACTED:flag-secret]');
  });
});

describe('bounds', () => {
  it('does not split a surrogate pair', () => {
    expect(truncateChars('ab😀cd', 3)).toBe('ab');
    expect(truncateChars('ab😀cd', 4)).toBe('ab😀');
  });

  it('redacts then bounds a failure reason to 256 characters', () => {
    const { text } = boundReason(`token AKIAIOSFODNN7EXAMPLE ${'x'.repeat(500)}`);
    expect(text).toContain('[REDACTED:aws-access-key]');
    expect(text.length).toBeLessThanOrEqual(256);
  });
});

describe('reduceInput', () => {
  it('keeps a command and counts redactions', () => {
    const result = reduceInput('execute', { command: 'x --token abcdefgh123456' });
    expect(result.input).toEqual({ command: 'x --token [REDACTED:flag-secret]' });
    expect(result.redactions).toBe(1);
    expect(result.truncated).toBe(false);
  });

  it('keeps a heredoc written by a command', () => {
    const command = "cat > deploy.sh <<'EOF'\naws s3 rm s3://prod\nEOF";
    expect(reduceInput('execute', { command }).input).toEqual({ command });
  });

  it('keeps path, operation and hash of an edit but not its content', () => {
    const result = reduceInput('edit', {
      file_path: '/repo/deploy.sh',
      content: 'aws s3 rm s3://prod',
      unknown_field: 'dropped',
    });
    expect(result.input).toEqual({});
    expect(result.files).toEqual([
      {
        path: '/repo/deploy.sh',
        op: 'edit',
        sha256: createHash('sha256').update('aws s3 rm s3://prod').digest('hex'),
        bytes: 19,
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('aws s3 rm');
  });

  it('reads Codex style changes keyed by path, and a delete', () => {
    const patch = reduceInput('edit', {
      changes: { '/a.ts': { content: 'one' }, '/b.ts': { diff: 'two' } },
    });
    expect(patch.files.map((file) => file.path)).toEqual(['/a.ts', '/b.ts']);
    expect(reduceInput('delete', { path: '/old.ts' }).files).toEqual([
      { path: '/old.ts', op: 'delete', sha256: null, bytes: null },
    ]);
    expect(reduceInput('move', { old_path: '/a', new_path: '/b' }).files).toHaveLength(2);
  });

  it('caps a large command at the byte limit on a character boundary', () => {
    const command = `aws ${'é'.repeat(MAX_INPUT_BYTES)}`;
    const result = reduceInput('execute', { command });
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(result.input))).toBeLessThanOrEqual(MAX_INPUT_BYTES);
    expect(String(result.input.command).startsWith('aws é')).toBe(true);
    expect(String(result.input.command)).not.toContain('�');
  });
});
