/**
 * Normalizes shell commands to signatures such as `gh pr view` or `pnpm vitest run`.
 * Arguments, paths, numbers, quoted strings and heredoc bodies are never kept.
 */

interface Word {
  text: string;
  /** Contained quotes, `$` expansions or backticks, so its value is not a stable name. */
  dynamic: boolean;
}

const SEPARATORS = new Set(['|', '||', '&&', ';', '&', '\n', '(', ')', '{', '}']);
const IGNORED_COMMANDS = new Set([
  'cd',
  'echo',
  'printf',
  'export',
  'set',
  'unset',
  'sleep',
  'true',
  'false',
  'exit',
  'source',
  'wait',
  ':',
]);
const WRAPPER_COMMANDS = new Set(['sudo', 'time', 'env', 'command', 'nohup', 'exec', 'builtin']);
const MAX_SIGNATURE_TOKENS = 3;
const ASSIGNMENT_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*=/u;
const NAME_TOKEN_PATTERN = /^[A-Za-z][A-Za-z0-9._:@-]*$/u;

/** Tokenizes a shell command into words and separator strings (`null`-free, heredoc bodies dropped). */
export function tokenizeShell(input: string): (Word | string)[] {
  const tokens: (Word | string)[] = [];
  const pendingHeredocs: { delimiter: string; stripTabs: boolean }[] = [];
  let index = 0;
  let current: Word | null = null;

  const flush = () => {
    if (current) {
      const word: Word = current;
      tokens.push(!word.dynamic && (word.text === '{' || word.text === '}') ? word.text : word);
      current = null;
    }
  };
  const push = (text: string, dynamic = false) => {
    current ??= { text: '', dynamic: false };
    current.text += text;
    current.dynamic ||= dynamic;
  };

  const skipHeredocBodies = () => {
    // Called just after a newline: consume lines until each delimiter.
    for (const { delimiter, stripTabs } of pendingHeredocs.splice(0)) {
      for (;;) {
        if (index >= input.length) {
          return;
        }
        const end = input.indexOf('\n', index);
        const line = input.slice(index, end < 0 ? input.length : end);
        index = end < 0 ? input.length : end + 1;
        if ((stripTabs ? line.replace(/^\t+/u, '') : line) === delimiter) {
          break;
        }
      }
    }
  };

  const readQuoted = (quote: string) => {
    index += 1;
    let value = '';
    while (index < input.length && input[index] !== quote) {
      if (quote === '"' && input[index] === '\\') {
        index += 1;
      }
      value += input[index] ?? '';
      index += 1;
    }
    index += 1;
    return value;
  };

  const readSubstitution = () => {
    // `$(...)`: keep the whole thing inside one dynamic word, tracking nesting and quotes.
    let depth = 0;
    let quote = '';
    while (index < input.length) {
      const char = input[index] ?? '';
      index += 1;
      if (char === '\\' && quote !== "'") {
        index += 1;
      } else if (quote) {
        if (char === quote) {
          quote = '';
        }
      } else if (char === "'" || char === '"') {
        quote = char;
      } else if (char === '(') {
        depth += 1;
      } else if (char === ')') {
        depth -= 1;
        if (depth === 0) {
          return;
        }
      }
    }
  };

  while (index < input.length) {
    const char = input[index] ?? '';
    if (char === '\\') {
      if (input[index + 1] === '\n') {
        index += 2;
      } else {
        push(input[index + 1] ?? '');
        index += 2;
      }
    } else if (char === "'" || char === '"') {
      const value = readQuoted(char);
      push(value, true);
    } else if (char === '`') {
      const end = input.indexOf('`', index + 1);
      index = end < 0 ? input.length : end + 1;
      push('', true);
    } else if (char === '$' && input[index + 1] === '(') {
      index += 1;
      readSubstitution();
      push('', true);
    } else if (char === '$') {
      index += 1;
      push('$', true);
    } else if (char === '#' && !current) {
      const end = input.indexOf('\n', index);
      index = end < 0 ? input.length : end;
    } else if (char === ' ' || char === '\t') {
      flush();
      index += 1;
    } else if (char === '\n') {
      flush();
      tokens.push('\n');
      index += 1;
      skipHeredocBodies();
    } else if (char === '<' && input[index + 1] === '<' && input[index + 2] !== '<') {
      flush();
      index += 2;
      const stripTabs = input[index] === '-';
      if (stripTabs) {
        index += 1;
      }
      while (input[index] === ' ' || input[index] === '\t') {
        index += 1;
      }
      let delimiter = '';
      while (index < input.length && !/[\s;&|()<>]/u.test(input[index] ?? '')) {
        const next = input[index] ?? '';
        if (next === "'" || next === '"') {
          delimiter += readQuoted(next);
        } else {
          delimiter += next;
          index += 1;
        }
      }
      pendingHeredocs.push({ delimiter, stripTabs });
    } else if (char === '|' || char === '&' || char === ';') {
      flush();
      const pair = input.slice(index, index + 2);
      if (pair === '||' || pair === '&&') {
        tokens.push(pair);
        index += 2;
      } else if (char === '&' && (input[index + 1] === '>' || tokens.at(-1) === '>')) {
        push('&');
        index += 1;
      } else {
        tokens.push(char);
        index += 1;
      }
    } else if (char === '(' || char === ')') {
      flush();
      tokens.push(char);
      index += 1;
    } else if (char === '>' || char === '<') {
      // Redirections: drop an fd prefix (`2>`), the operator and its target.
      const word = current as Word | null;
      if (word && /^\d+$/u.test(word.text) && !word.dynamic) {
        current = null;
      }
      flush();
      index += 1;
      if (input[index] === '>' || input[index] === '&') {
        index += 1;
      }
      while (input[index] === ' ' || input[index] === '\t') {
        index += 1;
      }
      while (index < input.length && !/[\s;&|()]/u.test(input[index] ?? '')) {
        const next = input[index] ?? '';
        if (next === '"' || next === "'") {
          readQuoted(next);
        } else {
          index += 1;
        }
      }
    } else {
      push(char);
      index += 1;
    }
  }
  flush();
  return tokens;
}

function splitCommands(tokens: (Word | string)[]): Word[][] {
  const commands: Word[][] = [];
  let current: Word[] = [];
  for (const token of tokens) {
    if (typeof token === 'string') {
      if (SEPARATORS.has(token)) {
        if (current.length > 0) {
          commands.push(current);
        }
        current = [];
      }
    } else {
      current.push(token);
    }
  }
  if (current.length > 0) {
    commands.push(current);
  }
  return commands;
}

const LEADING_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!']);
const DROPPED_KEYWORDS = new Set(['fi', 'done', 'esac', 'for', 'case', 'select', 'function', 'in']);
const WRAPPER_OPTIONS_WITH_VALUE = new Set([
  '-u',
  '-g',
  '-h',
  '-p',
  '-C',
  '-D',
  '-R',
  '-T',
  '-U',
  '-S',
]);

function signatureOf(words: Word[]): string | null {
  let rest = words;
  for (;;) {
    const first = rest[0];
    if (!first) {
      break;
    }
    if (ASSIGNMENT_PATTERN.test(first.text) || LEADING_KEYWORDS.has(first.text)) {
      rest = rest.slice(1);
    } else if (WRAPPER_COMMANDS.has(first.text)) {
      rest = rest.slice(1);
      while (rest[0]?.text.startsWith('-')) {
        const option = rest[0].text;
        rest = rest.slice(WRAPPER_OPTIONS_WITH_VALUE.has(option) ? 2 : 1);
      }
    } else {
      break;
    }
  }
  if (rest[0] && DROPPED_KEYWORDS.has(rest[0].text)) {
    return null;
  }
  const [head, ...args] = rest;
  if (!head || head.dynamic) {
    return null;
  }
  // A path-like command (`./scripts/x.sh`, `/usr/bin/git`) is named by its file.
  const name = head.text.includes('/') ? (head.text.split('/').pop() ?? '') : head.text;
  if (!name || IGNORED_COMMANDS.has(name) || !/^[A-Za-z0-9._-]+$/u.test(name)) {
    return null;
  }
  const parts = [name];
  for (const arg of args) {
    if (parts.length >= MAX_SIGNATURE_TOKENS) {
      break;
    }
    if (arg.text.startsWith('-')) {
      continue;
    }
    if (arg.dynamic || !NAME_TOKEN_PATTERN.test(arg.text)) {
      break;
    }
    parts.push(arg.text);
  }
  return parts.join(' ');
}

/** Ordered signatures for every simple command in a shell input. */
export function commandSignatures(command: string): string[] {
  return splitCommands(tokenizeShell(command)).flatMap((words) => {
    const signature = signatureOf(words);
    return signature ? [signature] : [];
  });
}
