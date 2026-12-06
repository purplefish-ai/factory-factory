import { createHash } from 'node:crypto';

/** A record's tool input is kept in full up to this many bytes of JSON. */
export const MAX_INPUT_BYTES = 32 * 1024;
export const MAX_REASON_CHARS = 256;

const SECRET_PATTERNS: readonly { kind: string; pattern: RegExp }[] = [
  {
    kind: 'pem',
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  },
  { kind: 'aws-access-key', pattern: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[0-9A-Z]{16}\b/g },
  {
    kind: 'aws-secret',
    pattern: /(\baws_?secret_?access_?key["']?\s*[=:]\s*["']?)[A-Za-z0-9/+=]{30,}/gi,
  },
  {
    kind: 'github-token',
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
  },
  { kind: 'slack-token', pattern: /\bxox[abeprs]-[A-Za-z0-9-]{10,}/g },
  {
    kind: 'authorization',
    pattern:
      /(\bauthorization["']?\s*[:=]\s*["']?(?:bearer|basic|token)?\s*)[A-Za-z0-9._~+/=-]{8,}/gi,
  },
  { kind: 'bearer', pattern: /(\bbearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi },
  {
    kind: 'flag-secret',
    pattern:
      /(--(?:[a-z-]*(?:password|passwd|token|secret|api-key|apikey|access-key)[a-z-]*)(?:=|\s+)["']?)[^\s"']+/gi,
  },
  {
    kind: 'env-secret',
    pattern:
      /(\b[A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_KEY|ACCESS_KEY|PRIVATE_KEY)[A-Z0-9_]*=["']?)[^\s"']+/g,
  },
];

/**
 * Best-effort redaction of credentials in free text. It replaces the secret
 * and keeps the surrounding command, so `aws s3 rm s3://prod-bucket` survives.
 * A safety net, not a guarantee.
 */
export function redactText(text: string): { text: string; count: number } {
  let count = 0;
  let out = text;
  for (const { kind, pattern } of SECRET_PATTERNS) {
    out = out.replace(pattern, (_match: string, prefix?: unknown) => {
      count += 1;
      return typeof prefix === 'string' ? `${prefix}[REDACTED:${kind}]` : `[REDACTED:${kind}]`;
    });
  }
  return { text: out, count };
}

/** Cut to at most `max` characters without splitting a surrogate pair. */
export function truncateChars(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  const cut = text.charCodeAt(max - 1);
  const end = cut >= 0xd8_00 && cut <= 0xdb_ff ? max - 1 : max;
  return text.slice(0, end);
}

/** A failure's reason: redacted, then bounded. */
export function boundReason(text: string): { text: string; count: number } {
  const redacted = redactText(text);
  return { text: truncateChars(redacted.text, MAX_REASON_CHARS), count: redacted.count };
}

function truncateBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text) <= maxBytes) {
    return text;
  }
  const slice = Buffer.from(text).subarray(0, Math.max(0, maxBytes));
  // Drop a trailing partial multi-byte sequence.
  let end = slice.length;
  while (end > 0 && ((slice[end - 1] ?? 0) & 0xc0) === 0x80) {
    end -= 1;
  }
  if (end > 0 && ((slice[end - 1] ?? 0) & 0xc0) === 0xc0) {
    end -= 1;
  }
  return slice.subarray(0, end).toString('utf8');
}

const FILE_KINDS = new Set(['edit', 'delete', 'move']);
const PATH_FIELDS = [
  'file_path',
  'filePath',
  'path',
  'notebook_path',
  'old_path',
  'new_path',
  'oldPath',
  'newPath',
  'destination',
  'source',
];
const CONTENT_FIELDS = [
  'content',
  'new_string',
  'newString',
  'new_source',
  'diff',
  'patch',
  'new_content',
  'newContent',
];

export interface FileChange {
  path: string;
  op: 'edit' | 'delete' | 'move';
  sha256: string | null;
  bytes: number | null;
}

function contentOf(source: unknown): string | undefined {
  if (typeof source !== 'object' || source === null) {
    return undefined;
  }
  const fields = source as Record<string, unknown>;
  return CONTENT_FIELDS.map((field) => fields[field]).find(
    (value): value is string => typeof value === 'string'
  );
}

function change(path: string, op: FileChange['op'], content: string | undefined): FileChange {
  return {
    path,
    op,
    sha256: content === undefined ? null : createHash('sha256').update(content).digest('hex'),
    bytes: content === undefined ? null : Buffer.byteLength(content),
  };
}

function fileOps(kind: FileChange['op'], input: Record<string, unknown>): FileChange[] {
  // Codex apply_patch style: a map keyed by path, each with its own content.
  const changes = input.changes;
  if (typeof changes === 'object' && changes !== null && !Array.isArray(changes)) {
    const perPath = Object.entries(changes).map(([path, body]) =>
      change(path, kind, contentOf(body))
    );
    if (perPath.length > 0) {
      return perPath;
    }
  }
  const content = contentOf(input);
  const paths = PATH_FIELDS.map((field) => input[field]).filter(
    (value): value is string => typeof value === 'string' && value.length > 0
  );
  return [...new Set(paths)].map((path) => change(path, kind, content));
}

function redactDeep(value: unknown, counter: { count: number }): unknown {
  if (typeof value === 'string') {
    const redacted = redactText(value);
    counter.count += redacted.count;
    return redacted.text;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactDeep(item, counter));
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactDeep(item, counter)])
    );
  }
  return value;
}

export interface ReducedInput {
  input: Record<string, unknown>;
  files: FileChange[];
  truncated: boolean;
  redactions: number;
}

/**
 * What a record keeps of a tool's input. File changes keep path, operation and
 * a hash of the content, never the content: only the allow-listed path fields
 * remain. Anything else is redacted and capped at 32 KB of JSON.
 */
export function reduceInput(
  kind: string | undefined,
  input: Record<string, unknown>
): ReducedInput {
  if (kind && FILE_KINDS.has(kind)) {
    const files = fileOps(kind as 'edit' | 'delete' | 'move', input);
    return { input: {}, files, truncated: false, redactions: 0 };
  }
  const counter = { count: 0 };
  let reduced = redactDeep(input, counter) as Record<string, unknown>;
  let truncated = false;
  const size = () => Buffer.byteLength(JSON.stringify(reduced));
  if (size() > MAX_INPUT_BYTES) {
    truncated = true;
    // Shrink the largest string value until the whole input fits.
    for (let guard = 0; guard < 64 && size() > MAX_INPUT_BYTES; guard += 1) {
      const entries = Object.entries(reduced);
      const largest = entries
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
        .sort((a, b) => Buffer.byteLength(b[1]) - Buffer.byteLength(a[1]))[0];
      if (!largest) {
        reduced = { truncated: true };
        break;
      }
      const excess = size() - MAX_INPUT_BYTES;
      const target = Math.max(0, Buffer.byteLength(largest[1]) - excess - 16);
      reduced = { ...reduced, [largest[0]]: truncateBytes(largest[1], target) };
    }
  }
  return { input: reduced, files: [], truncated, redactions: counter.count };
}
