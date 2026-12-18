/**
 * Normalizes shell input into command signatures: the tool and its first one to three
 * non-flag words. Heredoc bodies, paths, numbers, quoted strings and `VAR=value` prefixes
 * are dropped; arguments and output are never kept.
 */

const SHELL_KEYWORDS = new Set([
  'for',
  'do',
  'done',
  'then',
  'fi',
  'if',
  'elif',
  'else',
  'while',
  'until',
  'case',
  'esac',
  'in',
  'select',
  'function',
  '{',
  '}',
  '!',
  'time',
  'exec',
  'sudo',
  'command',
  'builtin',
]);
const MAX_SIGNATURE_WORDS = 3;
export const MAX_SIGNATURES_PER_TURN = 200;

const HEREDOC_START = /<<-?\s*(?:'([^']+)'|"([^"]+)"|\\?([A-Za-z_][\w-]*))/g;

/** Removes heredoc bodies (including ones inside `$(...)`) but keeps the commands around them. */
export function stripHeredocs(input: string): string {
  const lines = input.split('\n');
  const out: string[] = [];
  let pending: string[] = [];
  for (const line of lines) {
    if (pending.length > 0) {
      const delimiter = pending[0];
      // The terminator may be followed by `)` or `"` when the heredoc sits inside `$(...)`.
      if (line.trim() === delimiter || line.trimStart().startsWith(`${delimiter})`)) {
        pending.shift();
        const rest = line.trimStart().slice(delimiter?.length ?? 0);
        if (rest.trim()) {
          out.push(rest);
        }
      }
      continue;
    }
    out.push(line);
    for (const match of line.matchAll(HEREDOC_START)) {
      const delimiter = match[1] ?? match[2] ?? match[3];
      if (delimiter) {
        pending.push(delimiter);
      }
    }
  }
  pending = [];
  return out.join('\n');
}

/**
 * Drops quoted text but keeps command substitutions, which still run commands:
 * `echo "$(git status)"` yields both `echo` and `git status`.
 */
function stripQuoted(input: string): string {
  let out = '';
  let quote: '"' | "'" | null = null;
  let depth = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i] ?? '';
    const next = input[i + 1];
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
        out += ' ';
      }
      continue;
    }
    if (ch === '\\' && quote !== null && depth === 0) {
      i++;
      continue;
    }
    if (ch === '$' && next === '(') {
      depth++;
      out += '\n';
      i++;
      continue;
    }
    if (depth > 0) {
      if (ch === ')') {
        depth--;
        out += '\n';
      } else if (ch === '(') {
        depth++;
        out += ch;
      } else if (ch === "'" && quote !== null && quote === '"') {
        // A quote inside a substitution inside double quotes opens its own string.
        out += ch;
      } else {
        out += ch;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
        out += ' ';
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ' ';
      continue;
    }
    out += ch === '`' ? '\n' : ch;
  }
  return out.replace(/[()]/g, ' ');
}

function isSignatureWord(word: string): boolean {
  if (!word || word.startsWith('-')) {
    return false;
  }
  if (/[/\\~.]/.test(word) && !/^[a-z][\w.-]*$/i.test(word)) {
    return false;
  }
  if (/^\d+$/.test(word) || word.includes('=') || word.includes('$')) {
    return false;
  }
  return word.length <= 24 && /^[A-Za-z][\w:-]*$/.test(word);
}

function signatureOfSegment(segment: string): string | null {
  const words = segment
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .filter((word) => !/^\d*[<>]/.test(word) && !/^[A-Za-z_]\w*=/.test(word));
  if (['for', 'case', 'select'].includes(words[0] ?? '')) {
    // Loop heads and case heads bind a variable; they run nothing.
    return null;
  }
  while (words.length > 0 && SHELL_KEYWORDS.has(words[0] ?? '')) {
    words.shift();
  }
  const tool = words.shift();
  if (!(tool && /^[A-Za-z][\w.+-]*$/.test(tool)) || SHELL_KEYWORDS.has(tool)) {
    return null;
  }
  const rest: string[] = [];
  for (const word of words) {
    if (rest.length >= MAX_SIGNATURE_WORDS - 1) {
      break;
    }
    if (!isSignatureWord(word)) {
      // The first flag, path or number ends the subcommand chain; a flag's value is an argument.
      break;
    }
    rest.push(word);
  }
  return [tool, ...rest].join(' ');
}

/** Ordered signatures, one per simple command, capped. */
export function commandSignatures(input: string): string[] {
  const cleaned = stripQuoted(stripHeredocs(input));
  const signatures: string[] = [];
  for (const segment of cleaned.split(/\|\||&&|[|;&\n]/)) {
    const signature = signatureOfSegment(segment);
    if (signature) {
      signatures.push(signature);
    }
    if (signatures.length >= MAX_SIGNATURES_PER_TURN) {
      break;
    }
  }
  return signatures;
}
