import { createHash } from 'node:crypto';

/** A record's tool input is kept in full up to this many bytes of JSON. */
export const MAX_INPUT_BYTES = 32 * 1024;
export const MAX_REASON_CHARS = 256;
/** A file tool's record keeps this many paths, each at most this long. */
const MAX_FILES = 200;
const MAX_PATH_CHARS = 1024;

const SECRET_PATTERNS: readonly { kind: string; pattern: RegExp }[] = [
  {
    kind: 'pem',
    pattern:
      /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|[A-Za-z0-9+/=\s]*)/g,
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
    // Flags that carry a secret value, with any prefix or suffix (`--db-password`,
    // `--token-value`). Flags that name a target or a mode (`--secret-id`,
    // `--password-stdin`) are excluded and must survive. A quoted value is taken whole.
    kind: 'flag-secret',
    pattern:
      /(--(?![a-z0-9-]*-(?:id|ids|name|arn|stdin|file|path|version|type|prompt)(?:=|\s))[a-z0-9-]*(?:password|passwd|token|secret|api-?key|access-?key)[a-z0-9-]*(?:=|\s+))(?!-|\[REDACTED)(?:"[^"]*"|'[^']*'|[^\s"']+)/gi,
  },
  {
    kind: 'env-secret',
    pattern:
      /(\b[A-Za-z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_KEY|APIKEY|ACCESS_KEY|PRIVATE_KEY)[A-Za-z0-9_]*=)(?!\[REDACTED)(?:"[^"]*"|'[^']*'|[^\s"']+)/gi,
  },
  {
    kind: 'api-key',
    pattern: /\b(?:sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,}|npm_[A-Za-z0-9]{30,})/g,
  },
  {
    kind: 'jwt',
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g,
  },
  {
    // Credentials in a URL: keep the scheme and host, drop the password.
    kind: 'url-credentials',
    pattern: /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+(?=@)/gi,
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
  const bytes = Buffer.from(text);
  if (bytes.length <= maxBytes) {
    return text;
  }
  // Cut at a character boundary: back up while the byte at the cut is a continuation.
  let end = Math.max(0, maxBytes);
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) {
    end -= 1;
  }
  return bytes.subarray(0, end).toString('utf8');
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
  'unified_diff',
  'patch',
  'new_content',
  'newContent',
];

/** Everything that can carry file content, hashed or not: dropped from a file tool's input. */
const STRIPPED_FIELDS = new Set([
  ...CONTENT_FIELDS,
  'old_string',
  'oldString',
  'old_source',
  'old_content',
  'oldContent',
  'text',
]);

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

/** Keys whose value is a secret whatever it looks like. */
const SECRET_KEYS =
  /^(?:password|passwd|pass|secret|token|api[-_]?key|access[-_]?key|secret[-_]?access[-_]?key|private[-_]?key|client[-_]?secret|authorization|auth[-_]?token|access[-_]?token)$/i;
/** A string is cut to this before the patterns run, so a huge value costs a bounded scan. */
const MAX_SCAN_CHARS = 64 * 1024;
const MAX_DEPTH = 8;

interface Walk {
  count: number;
  truncated: boolean;
}

function redactDeep(value: unknown, walk: Walk, depth = 0): unknown {
  if (typeof value === 'string') {
    let text = value;
    if (text.length > MAX_SCAN_CHARS) {
      text = truncateChars(text, MAX_SCAN_CHARS);
      walk.truncated = true;
    }
    const redacted = redactText(text);
    walk.count += redacted.count;
    return redacted.text;
  }
  if (depth >= MAX_DEPTH) {
    walk.truncated = true;
    return '[nested]';
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactDeep(item, walk, depth + 1));
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => {
        if (typeof item === 'string' && SECRET_KEYS.test(key)) {
          walk.count += 1;
          return [key, '[REDACTED:key]'];
        }
        return [key, redactDeep(item, walk, depth + 1)];
      })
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

/** Drop every content field at any depth, so no source text reaches a record. */
function withoutContent(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(withoutContent);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !STRIPPED_FIELDS.has(key))
        .map(([key, item]) => [key, withoutContent(item)])
    );
  }
  return value;
}

/** Shrink the largest string until the JSON fits, then fall back to a cut of the JSON itself. */
function fitInput(reduced: Record<string, unknown>): Record<string, unknown> {
  let current = reduced;
  const size = () => Buffer.byteLength(JSON.stringify(current));
  const strings = Object.values(current)
    .filter((value): value is string => typeof value === 'string')
    .reduce((total, value) => total + Buffer.byteLength(value), 0);
  // When the bulk is not in top-level strings, shrinking them would only destroy the command.
  const shrinkable = size() - strings <= MAX_INPUT_BYTES / 2;
  for (let guard = 0; shrinkable && guard < 16 && size() > MAX_INPUT_BYTES; guard += 1) {
    const largest = Object.entries(current)
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
      .sort((a, b) => Buffer.byteLength(b[1]) - Buffer.byteLength(a[1]))[0];
    if (!largest) {
      break;
    }
    const target = Math.max(0, Buffer.byteLength(largest[1]) - (size() - MAX_INPUT_BYTES) - 16);
    current = { ...current, [largest[0]]: truncateBytes(largest[1], target) };
  }
  if (size() > MAX_INPUT_BYTES) {
    // Nested or non-string bulk: keep the start of the input, where the verb and target are.
    // Escaping can grow the cut, so shrink it until the wrapper fits.
    let cut = truncateBytes(JSON.stringify(current), MAX_INPUT_BYTES - 64);
    while (Buffer.byteLength(JSON.stringify({ truncatedInput: cut })) > MAX_INPUT_BYTES) {
      cut = truncateBytes(cut, Math.floor(Buffer.byteLength(cut) * 0.8));
    }
    return { truncatedInput: cut };
  }
  return current;
}

/**
 * What a record keeps of a tool's input. File changes keep path, operation and
 * a hash of the content, never the content. If a file tool's input has no path
 * field this code knows, the rest of it is kept without any content field, so
 * the target is not lost. Anything else is redacted and capped at 32 KB of JSON.
 */
export function reduceInput(
  kind: string | undefined,
  input: Record<string, unknown>
): ReducedInput {
  let source = input;
  if (kind && FILE_KINDS.has(kind)) {
    const files = fileOps(kind as FileChange['op'], input);
    if (files.length > 0) {
      const kept = files.slice(0, MAX_FILES).map((file) => ({
        ...file,
        path: truncateChars(file.path, MAX_PATH_CHARS),
      }));
      return { input: {}, files: kept, truncated: files.length > MAX_FILES, redactions: 0 };
    }
    source = withoutContent(input) as Record<string, unknown>;
  }
  const walk: Walk = { count: 0, truncated: false };
  const redacted = redactDeep(source, walk) as Record<string, unknown>;
  const oversized = Buffer.byteLength(JSON.stringify(redacted)) > MAX_INPUT_BYTES;
  return {
    input: oversized ? fitInput(redacted) : redacted,
    files: [],
    truncated: walk.truncated || oversized,
    redactions: walk.count,
  };
}
