import { z } from 'zod';
import { parseGitHubPRLink } from '@/shared/github-pr-preview';
import type { GithubRepo } from '@/shared/github-url';
import type { ToolEvent } from './types';

const githubPrUrl = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/;
const shellWord = /(?:\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|[^\s;&|<>()'"`\\])+/y;
const shellOperator = /(?:<<<|<<-|<<|>&|&&|\|\||[;&|()<>])/y;
const outputSchema = z.object({ aggregatedOutput: z.string() });

function literalWord(raw: string): string {
  return raw.replace(
    /'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\([\s\S])/g,
    (_, single: string | undefined, double: string | undefined, escaped: string) =>
      single ?? double?.replace(/\\(["\\$`\n])/g, '$1') ?? (escaped === '\n' ? '' : escaped)
  );
}

function isRestCreate(args: string[]): boolean {
  let method: string | undefined;
  let postData = false;
  let endpoint: string | undefined;
  const tokens = args.values();
  for (const arg of tokens) {
    if (arg === '-X' || arg === '--method') {
      method = tokens.next().value;
    } else if (arg.startsWith('--method=')) {
      method = arg.slice(9);
    } else if (arg.startsWith('-X')) {
      method = arg.slice(2);
    } else if (['-F', '-f', '--raw-field', '--field', '--input'].includes(arg)) {
      postData = true;
      tokens.next();
    } else if (['-H', '--header', '-q', '--jq', '--hostname', '-t', '--template'].includes(arg)) {
      tokens.next();
    } else if (!arg.startsWith('-')) {
      endpoint ??= arg;
    }
  }
  return isPullsCollection(endpoint) && usesPost(method, postData);
}

function usesPost(method: string | undefined, postData: boolean): boolean {
  return method === undefined ? postData : method.toUpperCase() === 'POST';
}

function isPullsCollection(endpoint: string | undefined): boolean {
  return /^\/?repos\/[\w.{}-]+\/[\w.{}-]+\/pulls$/.test(endpoint ?? '');
}

type CreateOperation =
  | { kind: 'cli' | 'rest' }
  | { kind: 'captured_cli'; repo: string | undefined };

function repositorySelector(target: string | null | undefined) {
  const match = /^(github\.com\/)?([\da-z][\da-z-]*)\/([\w.-]+)$/i.exec(target ?? '');
  const owner = match?.[2];
  const repo = match?.[3];
  if (!owner || !repo || repo === '.' || repo === '..') {
    return null;
  }
  return { owner, repo, githubHost: !!match?.[1] };
}

function splitGhGlobalRepository(args: string[]) {
  const [option, value] = args;
  const separate = option === '--repo' || option === '-R';
  const inline = option?.match(/^--repo=(.*)$|^-R(?:=(.*)|(.+))$/);
  if (!(separate || inline)) {
    return { command: args, selector: undefined };
  }
  const selector = recoveryLiteral(separate ? value : (inline?.[1] ?? inline?.[2] ?? inline?.[3]));
  return selector && repositorySelector(selector)
    ? { command: args.slice(separate ? 2 : 1), selector }
    : null;
}

/** Move the literal global selector into the options parsed for PR creation. */
function prCreateOptions(args: string[]) {
  const global = splitGhGlobalRepository(args);
  if (!global) {
    return null;
  }
  const [subject, action, ...options] = global.command;
  if (subject !== 'pr' || action !== 'create') {
    return null;
  }
  return global.selector ? [...options, '--repo', global.selector] : options;
}

function createsInCommand(words: string[], depth: number): CreateOperation[] {
  const args = [...words];
  while (/^[A-Za-z_]\w*=/.test(args[0] ?? '')) {
    args.shift();
  }
  const executable = args.shift()?.split('/').pop();
  if (
    depth === 0 &&
    /^(?:ba|z|da)?sh$/.test(executable ?? '') &&
    /^-[a-z]*c$/.test(args[0] ?? '')
  ) {
    return createOperations(args[1] ?? '', depth + 1);
  }
  if (executable !== 'gh') {
    return [];
  }
  if (prCreateOptions(args)) {
    return [{ kind: 'cli' }];
  }
  return args[0] === 'api' && isRestCreate(args.slice(1)) ? [{ kind: 'rest' }] : [];
}

// Read literal shell command positions. Quoted arguments, comments and heredoc
// bodies can all contain transcripts of other commands and must stay opaque.
function createOperations(command: string, depth = 0): CreateOperation[] {
  const commands = readCommandWords(command);
  const operations = commands.flatMap((words) => createsInCommand(words, depth));
  if (operations.length > 0) {
    return operations;
  }
  const capture = echoedCreateAssignment(command);
  return capture ? [{ kind: 'captured_cli', repo: capture.repo }] : [];
}

function skipHeredocs(script: string, start: number, delimiters: string[]): number {
  let cursor = start;
  for (const delimiter of delimiters.splice(0)) {
    while (cursor < script.length) {
      const newline = script.indexOf('\n', cursor);
      const end = newline < 0 ? script.length : newline;
      const line = script.slice(cursor, end);
      cursor = end + 1;
      if (line.replace(/^\t+/, '') === delimiter) {
        break;
      }
    }
  }
  return cursor;
}

function nextToken(script: string, cursor: number): string | undefined {
  // Comments and whitespace are recognized only at token boundaries.
  const trivia = /\\\n|#[^\n]*|[^\S\n]+/y;
  for (const pattern of [trivia, shellOperator, shellWord]) {
    pattern.lastIndex = cursor;
    const token = pattern.exec(script)?.[0];
    if (token) {
      return token;
    }
  }
  return undefined;
}

function isShellTrivia(token: string): boolean {
  return token === '\\\n' || /^(?:#|\s)/.test(token);
}

function isCommandBoundary(token: string, words: string[]): boolean {
  // A subshell starts in command position. An array assignment's parenthesis
  // follows a word and leaves its elements in argument position.
  return (token === '(' && words.length === 0) || [';', '&&', '||', '|', '&', ')'].includes(token);
}

function readCommandWords(script: string): string[][] {
  const commands: string[][] = [];
  const delimiters: string[] = [];
  let words: string[] = [];
  let expectingDelimiter = false;
  for (let cursor = 0; cursor < script.length;) {
    if (script[cursor] === '\n') {
      commands.push(words);
      words = [];
      cursor = skipHeredocs(script, cursor + 1, delimiters);
      continue;
    }
    const token = nextToken(script, cursor);
    if (!token) {
      return [];
    }
    cursor += token.length;
    if (isShellTrivia(token)) {
      continue;
    }
    if (expectingDelimiter) {
      delimiters.push(literalWord(token));
      expectingDelimiter = false;
    } else if (token === '<<' || token === '<<-') {
      expectingDelimiter = true;
    } else if (isCommandBoundary(token, words)) {
      commands.push(words);
      words = [];
    } else {
      words.push(literalWord(token));
    }
  }
  commands.push(words);
  return commands;
}

export function shellCreatedPrUrls(event: ToolEvent): string[] {
  if ('server' in event.input || 'tool' in event.input) {
    return [];
  }
  const candidates = [event.input.command, event.input.cmd, event.toolName];
  if (event.toolName === 'commandExecution' || event.input.type === 'commandExecution') {
    candidates.push(event.input.title);
  }
  const operations = candidates
    .filter((command): command is string => typeof command === 'string' && command.includes('gh'))
    .map((command) => createOperations(command))
    .find((creates) => creates.length > 0);
  if (!operations) {
    return [];
  }
  const raw = event.input.rawOutput;
  const nested = outputSchema.safeParse(raw);
  const outputs = [
    event.output?.content,
    event.input.aggregatedOutput,
    nested.data?.aggregatedOutput,
    raw,
  ];
  for (const output of outputs) {
    if (typeof output !== 'string') {
      continue;
    }
    const urls = urlsFromOutput(
      output,
      operations.some(({ kind }) => kind === 'rest')
    );
    if (urls.length) {
      const captured = operations.find((operation) => operation.kind === 'captured_cli');
      if (captured?.kind === 'captured_cli') {
        const firstLine = output.split('\n', 1)[0]?.trim();
        return urls.length === 1 &&
          firstLine !== undefined &&
          firstLine === urls[0] &&
          (!captured.repo ||
            parseGitHubPRLink(firstLine)?.repo.toLowerCase() === captured.repo.toLowerCase())
          ? urls
          : [];
      }
      return urls.length <= operations.length ? urls : [];
    }
  }
  return [];
}

/** An optional literal cd, then one create in a substitution whose value is echoed first. */
function echoedCreateAssignment(command: string) {
  const script = command.trimStart();
  const prefix = /^(?:cd[ \t]+([^&\n]+?)[ \t]+&&[ \t]+)?([A-Za-z_]\w*)=\$\(/.exec(script);
  const directory = prefix?.[1];
  const variable = prefix?.[2];
  if (!(prefix && variable) || (directory && !recoveryDirectory(directory))) {
    return null;
  }
  const bodyStart = prefix[0].length;
  for (let cursor = bodyStart; cursor < script.length;) {
    const token = nextToken(script, cursor);
    if (!token || token === '(') {
      return null;
    }
    if (token === ')') {
      const echo =
        /^[ \t]*(?:;|&&)[ \t]*echo[ \t]+(\$[A-Za-z_]\w*|"\$[A-Za-z_]\w*")[ \t]*(?=[;\n]|&&|$)/.exec(
          script.slice(cursor + 1)
        );
      if (!(echo && (echo[1] === `$${variable}` || echo[1] === `"$${variable}"`))) {
        return null;
      }
      const creation = capturedCreateArguments(script.slice(bodyStart, cursor));
      return creation
        ? { ...creation, remaining: script.slice(cursor + 1 + echo[0].length) }
        : null;
    }
    cursor += token.length;
  }
  return null;
}

function capturedCreateArguments(command: string) {
  const [body, ...other] = recoveryCommands(command) ?? [];
  if (!body || other.length > 0) {
    return null;
  }
  const [gh, ...commandArgs] = stripRecoveryOutput(body, 1);
  const args = gh === 'gh' ? prCreateOptions(commandArgs) : null;
  const flags = args && recoveryCreateFlags(args);
  if (!(args && flags)) {
    return null;
  }
  const target = flags.get('--repo');
  const identity = repositorySelector(target);
  return target === undefined || identity
    ? {
        args: args.map(literalWord),
        repo: identity ? `${identity.owner}/${identity.repo}` : undefined,
      }
    : null;
}

const restOutputSchema = z.object({
  html_url: z.string().regex(githubPrUrl),
  number: z.number().int().positive(),
});
function urlsFromOutput(output: string, rest: boolean): string[] {
  if (rest && output.trimStart().startsWith('{')) {
    try {
      const result = restOutputSchema.safeParse(JSON.parse(output));
      if (result.success && result.data.html_url.endsWith(`/${result.data.number}`)) {
        return [result.data.html_url];
      }
    } catch {
      // Shell output may include logs before the URL.
    }
  }
  return [
    ...new Set(
      output
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => githubPrUrl.test(line))
    ),
  ];
}

export interface ShellPRCreateIntent {
  headBranch: string;
  baseBranch: string;
  repo: GithubRepo | null;
  directory: string | null;
  editedBodyFile: string | null;
}

const recoveryToken =
  /(?:\\\n|[ \t]+|2>&1(?=$|[ \t\n;|])|>\/dev\/null(?=$|[ \t\n;|])|&&|\|\||[;\n|])/y;
const literalRef = /^[\w.-]+(?:\/[\w.-]+)*$/;
const recoveryFlags = new Map([
  ['-H', '--head'],
  ['-B', '--base'],
  ['-R', '--repo'],
  ['-t', '--title'],
  ['-b', '--body'],
  ['-F', '--body-file'],
  ['-d', '--draft'],
]);

function recoveryCommands(script: string): string[][] | null {
  let current: string[] = [];
  const commands = [current];
  for (let cursor = 0; cursor < script.length;) {
    recoveryToken.lastIndex = cursor;
    shellWord.lastIndex = cursor;
    const token = recoveryToken.exec(script)?.[0] ?? shellWord.exec(script)?.[0];
    if (!token) {
      return null;
    }
    cursor += token.length;
    if (token === ';' || token === '\n') {
      if (current.length > 0) {
        current = [];
        commands.push(current);
      } else if (token === ';') {
        return null;
      }
    } else if (!/^(?:[ \t]+|\\\n)$/.test(token)) {
      current.push(token);
    }
  }
  return commands.filter((command) => command.length > 0);
}

function recoveryLiteral(raw: string | undefined): string | null {
  if (raw === undefined) {
    return null;
  }
  if (/^'[^']*'$|^"[^"$`\\]*"$|^[\w./~,+:-]+$/.test(raw)) {
    return literalWord(raw);
  }
  return null;
}

function recoveryDirectory(raw: string | undefined): string | null {
  const value = recoveryLiteral(raw);
  if (!(value && (value.startsWith('/') || raw?.startsWith('~/')))) {
    return null;
  }
  if (
    Array.from(value).some((character) => character.charCodeAt(0) < 32) ||
    value.split('/').some((segment) => segment === '.' || segment === '..')
  ) {
    return null;
  }
  return value;
}

function stripRecoveryOutput(words: string[], maxTail: number): string[] {
  const tail = words.at(-1);
  if (
    (tail === '-1' || (maxTail === 2 && tail === '-2')) &&
    words.at(-2) === 'tail' &&
    words.at(-3) === '|' &&
    words.at(-4) === '2>&1'
  ) {
    return words.slice(0, -4);
  }
  if (words.at(-2) === '>/dev/null' && words.at(-1) === '2>&1') {
    return words.slice(0, -2);
  }
  return words;
}

function isRecoveryDisplay(command: string[]): boolean {
  if (command.length === 2 && command[0] === 'cd') {
    return recoveryDirectory(command[1]) !== null;
  }
  const [gh, pr, view, selector, json, fields, jq, filter, ...extra] = stripRecoveryOutput(
    command,
    1
  );
  const ref = recoveryLiteral(selector);
  return (
    gh === 'gh' &&
    pr === 'pr' &&
    view === 'view' &&
    ref !== null &&
    !ref.startsWith('-') &&
    literalRef.test(ref) &&
    json === '--json' &&
    /^[\w]+(?:,[\w]+)*$/.test(recoveryLiteral(fields) ?? '') &&
    jq === '--jq' &&
    recoveryLiteral(filter) !== null &&
    extra.length === 0
  );
}

const recoveryCreateFlagNames = new Set(recoveryFlags.values());

function readRecoveryFlag(word: string, nextWord: string | undefined) {
  const equals = word.startsWith('--') ? word.indexOf('=') : -1;
  const key = equals === -1 ? word : word.slice(0, equals);
  const flag = recoveryFlags.get(key) ?? key;
  if (!recoveryCreateFlagNames.has(flag)) {
    return null;
  }
  if (flag === '--draft') {
    return equals === -1 ? { flag, value: '', consumed: 1 } : null;
  }
  const raw = equals === -1 ? nextWord : word.slice(equals + 1);
  const value = recoveryLiteral(raw);
  if (value === null || raw?.startsWith('-')) {
    return null;
  }
  return { flag, value, consumed: equals === -1 ? 2 : 1 };
}

function recoveryCreateFlags(words: string[]): Map<string, string> | null {
  const flags = new Map<string, string>();
  for (let index = 0; index < words.length;) {
    const item = readRecoveryFlag(words[index] ?? '', words[index + 1]);
    if (!item || flags.has(item.flag)) {
      return null;
    }
    flags.set(item.flag, item.value);
    index += item.consumed;
  }
  return flags;
}

function recoveryBodyEdit(words: string[]): string | null {
  const [sed, inplace, extension, expression, rawPath, and] = words;
  const file = recoveryLiteral(rawPath);
  return sed === 'sed' &&
    inplace === '-i' &&
    extension === "''" &&
    /^'s\/[^/\n]+\/[^/\n]*\/'$/.test(expression ?? '') &&
    file &&
    /^\.tmp\/[\w-][\w.-]*\.md$/.test(file) &&
    and === '&&'
    ? file
    : null;
}

function recoveryPrefix(words: string[]) {
  if (words[0] !== 'cd' || words[2] !== '&&') {
    return { words, directory: null, editedBodyFile: null };
  }
  const directory = recoveryDirectory(words[1]);
  if (!directory) {
    return null;
  }
  const rest = words.slice(3);
  if (rest[0] !== 'sed') {
    return { words: rest, directory, editedBodyFile: null };
  }
  const editedBodyFile = recoveryBodyEdit(rest);
  return editedBodyFile ? { words: rest.slice(6), directory, editedBodyFile } : null;
}

function isRecoveryRef(ref: string | undefined): ref is string {
  return ref !== undefined && !ref.startsWith('-') && literalRef.test(ref);
}

/** Read a narrow command shape for a GitHub lookup without executing the shell text. */
export function shellPRCreateIntent(
  event: ToolEvent,
  { allowImplicitRepository = false }: { allowImplicitRepository?: boolean } = {}
): ShellPRCreateIntent | null {
  if (event.toolName !== 'Bash' || typeof event.input.command !== 'string') {
    return null;
  }
  const [first, ...suffix] = recoveryCommands(event.input.command) ?? [];
  if (!(first && suffix.every(isRecoveryDisplay))) {
    return null;
  }
  const prefix = recoveryPrefix(first);
  return prefix ? recoveryCreate(prefix, allowImplicitRepository && suffix.length === 0) : null;
}

function recoveryCreate(
  { words, directory, editedBodyFile }: NonNullable<ReturnType<typeof recoveryPrefix>>,
  allowImplicitRepository: boolean
): ShellPRCreateIntent | null {
  const [gh, ...commandArgs] = stripRecoveryOutput(words, 2);
  const args = gh === 'gh' ? prCreateOptions(commandArgs) : null;
  if (!args) {
    return null;
  }
  const flags = recoveryCreateFlags(args);
  const headBranch = flags?.get('--head');
  const baseBranch = flags?.get('--base');
  if (!(isRecoveryRef(headBranch) && isRecoveryRef(baseBranch))) {
    return null;
  }
  const target = flags?.get('--repo');
  const explicit = repositorySelector(target);
  const repo = explicit?.githubHost ? { owner: explicit.owner, repo: explicit.repo } : null;
  if ((target !== undefined && !repo) || !(directory || repo || allowImplicitRepository)) {
    return null;
  }
  if (editedBodyFile && editedBodyFile !== flags?.get('--body-file')) {
    return null;
  }
  return { headBranch, baseBranch, repo, directory, editedBodyFile };
}

const exactHeadViewOutput = z.object({
  number: z.number().int().positive(),
  url: z.string().regex(githubPrUrl),
});

export const SHELL_PR_CORROBORATION_WINDOW_MS = 30_000;

export function shellPRCreateReportedFailure(content: string): boolean {
  return /graphql:|createPullRequest|^\s*(?:gh|error):/im.test(content);
}

/** The CLI watch notice can mask a URL, but an explicit failure cannot prove creation. */
export function canCorroborateShellPRCreate(
  output: ToolEvent['output'],
  startedAt: Date,
  completedAt: Date
): boolean {
  const elapsed = completedAt.getTime() - startedAt.getTime();
  return (
    output !== undefined &&
    !output.isError &&
    elapsed >= 0 &&
    elapsed <= SHELL_PR_CORROBORATION_WINDOW_MS &&
    /\bgh event listen --help\b/.test(output.content) &&
    !shellPRCreateReportedFailure(output.content)
  );
}

/** Corroborate a preceding create attempt with a single literal head query. */
export function shellExactHeadPRView(event: ToolEvent) {
  const { command } = event.input;
  const { output } = event;
  if (event.toolName !== 'Bash' || typeof command !== 'string' || !output || output.isError) {
    return null;
  }
  const match = /^gh pr view ([\w./-]+) --json number,url,isDraft,state$/.exec(command.trim());
  const headBranch = match?.[1];
  if (!isRecoveryRef(headBranch) || /^\d+$/.test(headBranch)) {
    return null;
  }
  try {
    // Some gh extensions print a notice before the actual single-line JSON result.
    const parsed = exactHeadViewOutput.safeParse(
      JSON.parse(output.content.trimEnd().split('\n').at(-1) ?? '')
    );
    if (parsed.success && parsed.data.url.endsWith(`/${parsed.data.number}`)) {
      return { headBranch, url: parsed.data.url };
    }
  } catch {
    return null;
  }
  return null;
}

const creationValueFlags = new Set([
  '--assignee',
  '-a',
  '--base',
  '-B',
  '--body',
  '-b',
  '--body-file',
  '-F',
  '--head',
  '-H',
  '--label',
  '-l',
  '--milestone',
  '-m',
  '--project',
  '-p',
  '--repo',
  '-R',
  '--reviewer',
  '-r',
  '--template',
  '-T',
  '--title',
  '-t',
]);
const creationSwitches = new Set([
  '--draft',
  '-d',
  '--fill',
  '-f',
  '--fill-first',
  '--fill-verbose',
  '--no-maintainer-edit',
]);

function creationCoordinates(args: string[]) {
  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index];
    if (word === '2' && args[index + 1] === '>&' && args[index + 2] === '1') {
      index += 2;
      continue;
    }
    if (!word || creationSwitches.has(word)) {
      continue;
    }
    const equals = word.startsWith('--') ? word.indexOf('=') : -1;
    const flag = equals === -1 ? word : word.slice(0, equals);
    if (!creationValueFlags.has(flag)) {
      return null;
    }
    const value = equals === -1 ? args[++index] : word.slice(equals + 1);
    if (!value) {
      return null;
    }
    const key = recoveryFlags.get(flag) ?? flag;
    if (key === '--repo' && values.has(key)) {
      return null;
    }
    values.set(key, value);
  }
  const baseBranch = values.get('--base');
  const headBranch = values.get('--head');
  const target = values.get('--repo');
  const identity = repositorySelector(target);
  if (
    (baseBranch && !isRecoveryRef(baseBranch)) ||
    (headBranch && !isRecoveryRef(headBranch)) ||
    (target !== undefined && !identity)
  ) {
    return null;
  }
  return {
    repo: identity ? `${identity.owner}/${identity.repo}` : undefined,
    headBranch,
    baseBranch,
  };
}

function onlyDisplaysCreatedFiles([
  pr,
  view,
  selector,
  json,
  fields,
  jq,
  filter,
  ...rest
]: string[]) {
  return (
    pr === 'pr' &&
    view === 'view' &&
    /^\$[A-Za-z_]\w*$/.test(selector ?? '') &&
    json === '--json' &&
    fields === 'files,headRefOid' &&
    jq === '--jq' &&
    filter === '{head: .headRefOid[0:10], files: [.files[].path]}' &&
    rest.length === 0
  );
}

function hasUnrelatedPROutput(segment: string[], captured: boolean) {
  if (segment.some((word) => githubPrUrl.test(word))) {
    return true;
  }
  const executable = segment.findIndex((word) => word === 'gh' || word.endsWith('/gh'));
  if (executable < 0) {
    return false;
  }
  const args = segment.slice(executable + 1);
  const [subject, action] = args;
  return !(
    captured &&
    subject === 'pr' &&
    (action === 'close' || action === 'update-branch' || onlyDisplaysCreatedFiles(args))
  );
}

/** Coordinates for one historical creation command with attributable paired output. */
export function shellPRCreationCoordinates(event: ToolEvent) {
  const { command } = event.input;
  if (event.toolName !== 'Bash' || typeof command !== 'string') {
    return null;
  }
  const capture = echoedCreateAssignment(command);
  if (capture) {
    const remaining = readCommandWords(capture.remaining);
    return remaining.length > 0 && !remaining.some((segment) => hasUnrelatedPROutput(segment, true))
      ? creationCoordinates(capture.args)
      : null;
  }
  const words = readCommandWords(command);
  const creates = words.filter((segment) => createsInCommand(segment, 1).length > 0);
  const [create] = creates;
  if (creates.length !== 1 || !create) {
    return null;
  }
  if (words.some((segment) => segment !== create && hasUnrelatedPROutput(segment, false))) {
    return null;
  }
  const executable = create.findIndex((word) => word === 'gh' || word.endsWith('/gh'));
  if (create.slice(0, executable).some((word) => /^GH_(?:HOST|REPO|CONFIG_DIR)=/.test(word))) {
    return null;
  }
  const commandArgs = create.slice(executable + 1);
  const args = prCreateOptions(commandArgs);
  if (args) {
    return creationCoordinates(args);
  }
  if (commandArgs[0] === 'api' && isRestCreate(commandArgs.slice(1))) {
    const endpoint = create.find((word) => /^\/?repos\/[\w.-]+\/[\w.-]+\/pulls$/.test(word));
    const repo = endpoint?.replace(/^\/?repos\//, '').replace(/\/pulls$/, '');
    return repo ? { repo, baseBranch: undefined, headBranch: undefined } : null;
  }
  return null;
}
