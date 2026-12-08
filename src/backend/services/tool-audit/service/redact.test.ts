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

describe('redaction review cases', () => {
  it.each([
    [
      'aws secretsmanager delete-secret --secret-id prod/db',
      'aws secretsmanager delete-secret --secret-id prod/db',
    ],
    [
      'docker login --password-stdin registry.example.com',
      'docker login --password-stdin registry.example.com',
    ],
    ['git clone https://github.com/org/repo.git', 'git clone https://github.com/org/repo.git'],
  ])('keeps the target of %s', (command, expected) => {
    expect(redactText(command).text).toBe(expected);
  });

  it.each([
    'export ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123',
    'curl -H "x-key: sk-abcdefghijklmnopqrstuvwxyz0123456789"',
    'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk',
    'psql postgres://admin:hunter2secret@db.example.com/app',
    'password=hunter2secret ./run',
    'npm publish with npm_abcdefghijklmnopqrstuvwxyz0123456789',
  ])('removes the secret in %s', (text) => {
    const { text: out, count } = redactText(text);
    expect(count).toBeGreaterThan(0);
    expect(out).not.toMatch(/hunter2secret|abcdefghijklmnopqrstuvwxyz0123|eyJzdWIi/);
  });

  it('keeps the host of a URL with credentials', () => {
    expect(redactText('psql postgres://admin:hunter2secret@db.example.com/app').text).toBe(
      'psql postgres://admin:[REDACTED:url-credentials]@db.example.com/app'
    );
  });

  it('does not eat the text after a PEM header with no end', () => {
    const { text } = redactText('echo -----BEGIN PRIVATE KEY-----\nabcDEF123 && aws s3 ls');
    expect(text).toContain('aws s3 ls');
    expect(text).not.toContain('abcDEF123');
  });

  it('redacts secret values by key name in structured input', () => {
    const result = reduceInput('other', { password: 'x1', API_KEY: 'x2', command: 'deploy prod' });
    expect(result.input).toEqual({
      password: '[REDACTED:key]',
      API_KEY: '[REDACTED:key]',
      command: 'deploy prod',
    });
    expect(result.redactions).toBe(2);
  });

  it('keeps the target of a file tool whose path field is unknown, but not its content', () => {
    const result = reduceInput('edit', { target_file: '/repo/deploy.sh', content: 'secret body' });
    expect(result.files).toEqual([]);
    expect(result.input).toEqual({ target_file: '/repo/deploy.sh' });
  });

  it('bounds nested bulk and keeps the start of the input', () => {
    const edits = Array.from({ length: 5000 }, (_, i) => ({
      path: `/f${i}`,
      text: 'x'.repeat(100),
    }));
    const result = reduceInput('other', { command: 'apply-edits', edits });
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(result.input))).toBeLessThanOrEqual(MAX_INPUT_BYTES);
    expect(JSON.stringify(result.input)).toContain('apply-edits');
  });

  it('scans a bounded prefix of a huge string and marks it truncated', () => {
    const result = reduceInput('execute', {
      command: `aws s3 rm s3://prod ${'x'.repeat(5_000_000)}`,
    });
    expect(result.truncated).toBe(true);
    expect(String(result.input.command).startsWith('aws s3 rm s3://prod')).toBe(true);
  });
});

describe('second review cases', () => {
  it.each([
    ['--db-password hunter2secret', 'db-password'],
    ['--token-value=hunter2secret', 'token-value'],
    ['--client-secret "hunter2 secret value"', 'client-secret'],
    ["--api-key 'hunter2 secret value'", 'api-key'],
    ['DB_PASSWORD="hunter2 secret value" ./run', 'DB_PASSWORD'],
  ])('removes the whole value in %s', (text) => {
    const out = redactText(text).text;
    expect(out).not.toMatch(/hunter2|secret value/);
    expect(out).toContain('[REDACTED:');
  });

  it.each([
    'aws secretsmanager get-secret-value --secret-id prod/db',
    'tool --token-file /etc/token --password-file /etc/pw',
    'cmd --api-key-name main --secret-name x',
  ])('keeps the target flags in %s', (command) => {
    expect(redactText(command).text).toBe(command);
  });

  it('redacts a long unterminated private key completely', () => {
    const body = 'A'.repeat(9000);
    const out = redactText(`-----BEGIN PRIVATE KEY-----\n${body}\n && aws s3 ls`).text;
    expect(out).not.toContain('AAAA');
    expect(out).toContain('aws s3 ls');
  });

  it('removes source text from a file tool that has no known path field, at any depth', () => {
    const result = reduceInput('edit', {
      target: '/repo/a.ts',
      old_string: 'secret old',
      edits: [
        { path: '/repo/b.ts', old_string: 'secret old 2', new_string: 'secret new', text: 'x' },
      ],
    });
    expect(result.files).toEqual([]);
    expect(JSON.stringify(result.input)).not.toContain('secret');
    expect(JSON.stringify(result.input)).toContain('/repo/a.ts');
    expect(JSON.stringify(result.input)).toContain('/repo/b.ts');
  });

  it('bounds the files a file tool reports and marks the cut', () => {
    const changes = Object.fromEntries(
      Array.from({ length: 500 }, (_, i) => [`/${'p'.repeat(5000)}${i}`, { content: 'x' }])
    );
    const result = reduceInput('edit', { changes });
    expect(result.files).toHaveLength(200);
    expect(result.truncated).toBe(true);
    expect(result.files.every((file) => file.path.length <= 1024)).toBe(true);
  });

  it('keeps a character that ends exactly on the byte limit', () => {
    const edits = Array.from({ length: 5000 }, () => ({ text: 'é' }));
    const result = reduceInput('other', { command: `c ${'é'.repeat(40_000)}`, edits });
    expect(Buffer.byteLength(JSON.stringify(result.input))).toBeLessThanOrEqual(MAX_INPUT_BYTES);
    expect(JSON.stringify(result.input)).not.toContain('\uFFFD');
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

  it('reads Codex style changes keyed by path, with each file hashed, and a delete and a move', () => {
    const sha = (text: string) => createHash('sha256').update(text).digest('hex');
    const patch = reduceInput('edit', {
      changes: { '/a.ts': { content: 'one' }, '/b.ts': { diff: 'twoo' } },
    });
    expect(patch.files).toEqual([
      { path: '/a.ts', op: 'edit', sha256: sha('one'), bytes: 3 },
      { path: '/b.ts', op: 'edit', sha256: sha('twoo'), bytes: 4 },
    ]);
    expect(reduceInput('delete', { path: '/old.ts' }).files).toEqual([
      { path: '/old.ts', op: 'delete', sha256: null, bytes: null },
    ]);
    expect(reduceInput('move', { old_path: '/a', new_path: '/b' }).files).toEqual([
      { path: '/a', op: 'move', sha256: null, bytes: null },
      { path: '/b', op: 'move', sha256: null, bytes: null },
    ]);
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
