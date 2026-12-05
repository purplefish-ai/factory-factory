/**
 * Audits factory-factory the way npm users get it: installed with npm into a
 * fresh directory, resolving every transitive range against the registry, with
 * none of the checkout's lockfile, overrides or patches. The release workflow
 * runs it on the packed tarball before staging, and a weekly workflow runs it on
 * the published version. See docs/npm-package-security.md#published-dependency-graph.
 *
 * Usage:
 *   tsx scripts/consumer-audit.ts install --directory <new dir> (--tarball <file> | --package <spec>)
 *   tsx scripts/consumer-audit.ts audit --directory <dir> [--exceptions <file>]
 *       [--unused-exceptions fail|report] [--summary <file>] [--issue-body <file>] [--run-url <url>]
 *   tsx scripts/consumer-audit.ts drift --directory <dir> --lockfile <file> --lockfile-label <text>
 *       [--summary <file>]
 *
 * `audit` exits 1 on any advisory that no exception covers, and on any invalid,
 * expired or (unless `--unused-exceptions report`) unused exception. It writes
 * `--issue-body` only when it found such advisories. `drift` never fails on drift.
 */
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import {
  classifyDrift,
  currentPlatform,
  dependencyPath,
  type InstalledGraph,
  installedGraph,
  installedIds,
  installedVersionAt,
  lockedProductionGraph,
  parsePnpmLock,
  renderDrift,
} from './consumer-graph';

const PACKAGE = 'factory-factory';
const REGISTRY = 'https://registry.npmjs.org/';
export const EXCEPTIONS_FILE = 'scripts/consumer-audit-exceptions.json';
/** An exception lasts at most this long before it must be reviewed again. */
export const MAX_EXCEPTION_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

const severitySchema = z.enum(['info', 'low', 'moderate', 'high', 'critical']);
const advisorySchema = z.looseObject({
  source: z.number(),
  name: z.string().min(1),
  dependency: z.string().min(1),
  title: z.string(),
  url: z.string(),
  severity: severitySchema,
  range: z.string(),
});
// `npm audit --json` (report version 2). A string in `via` names the dependency
// a package is vulnerable through; an object is an advisory against the package.
const auditReportSchema = z.looseObject({
  auditReportVersion: z.literal(2),
  vulnerabilities: z.record(
    z.string(),
    z.looseObject({
      name: z.string().min(1),
      severity: severitySchema,
      via: z.array(z.union([z.string(), advisorySchema])),
      nodes: z.array(z.string()),
    })
  ),
  metadata: z.looseObject({
    vulnerabilities: z.looseObject({ total: z.number().int().nonnegative() }),
    dependencies: z.looseObject({ total: z.number().int().nonnegative() }),
  }),
});
const auditErrorSchema = z.looseObject({
  error: z.looseObject({ code: z.string().nullish(), summary: z.string().nullish() }),
});

export interface Advisory {
  /** The GHSA identifier, or `npm:<source>` for an advisory without one. */
  id: string;
  package: string;
  title: string;
  url: string;
  severity: z.infer<typeof severitySchema>;
  /** The vulnerable range the advisory declares. */
  range: string;
  /** Installed locations, relative to the consumer project. */
  nodes: string[];
}

export interface AuditReport {
  advisories: Advisory[];
  /** Packages npm audited. */
  dependencies: number;
}

/** Validates `npm audit --json` output and lists each advisory once per package. */
export function parseAuditReport(json: unknown): AuditReport {
  const failure = auditErrorSchema.safeParse(json);
  if (failure.success) {
    const { code, summary } = failure.data.error;
    throw new Error(`npm audit failed: ${[code, summary].filter(Boolean).join(': ')}`);
  }
  const report = auditReportSchema.parse(json);
  const advisories = new Map<string, Advisory>();
  for (const vulnerability of Object.values(report.vulnerabilities)) {
    for (const via of vulnerability.via) {
      if (typeof via === 'string') {
        continue;
      }
      const id =
        /\/advisories\/(GHSA(?:-[0-9a-z]{4}){3})$/.exec(via.url)?.[1] ?? `npm:${via.source}`;
      const key = `${id} ${via.name}`;
      if (!advisories.has(key)) {
        advisories.set(key, {
          id,
          package: via.name,
          title: via.title,
          url: via.url,
          severity: via.severity,
          range: via.range,
          nodes: report.vulnerabilities[via.name]?.nodes ?? vulnerability.nodes,
        });
      }
    }
  }
  if (advisories.size === 0 && report.metadata.vulnerabilities.total > 0) {
    throw new Error(
      `npm audit counted ${report.metadata.vulnerabilities.total} vulnerabilities but listed no advisory`
    );
  }
  return {
    advisories: [...advisories.values()].toSorted((a, b) =>
      `${a.package} ${a.id}`.localeCompare(`${b.package} ${b.id}`)
    ),
    dependencies: report.metadata.dependencies.total,
  };
}

/** One advisory against one installed copy of a package. */
export interface Finding {
  advisory: Advisory;
  version: string;
  location: string;
  /** Shortest path from factory-factory, or null when the copy is not reachable from it. */
  path: string[] | null;
}

/**
 * Each installed copy an advisory affects. npm lists `nodes` per package, so
 * with several copies installed, only those in the advisory's range count. A
 * range this parser does not read, an unknown version, or a filter that would
 * leave nothing keeps every copy, so the audit fails closed.
 */
export function findingsFor(report: AuditReport, graph: InstalledGraph): Finding[] {
  return report.advisories.flatMap((advisory) => {
    // An advisory npm locates nowhere still fails, with an unknown version.
    const copies = (advisory.nodes.length > 0 ? advisory.nodes : ['(not reported)']).map(
      (location) => ({
        advisory,
        version: installedVersionAt(graph, location) ?? 'unknown',
        location,
        path: dependencyPath(graph, location),
      })
    );
    const range = parseRange(advisory.range);
    if (range === null) {
      return copies;
    }
    const affected = copies.filter(
      ({ version }) =>
        compareVersions(version, '0.0.0') === null ||
        satisfies(version, range, { includePrerelease: true })
    );
    return affected.length > 0 ? affected : copies;
  });
}

// Exception version ranges: comparators of exact versions, space-separated
// within a set and `||` between sets. Deliberately no `^`, `~` or `x` ranges.
const COMPARATOR = /^(<=|>=|<|>|=)?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
type Operator = '<' | '<=' | '>' | '>=' | '=';
interface Comparator {
  operator: Operator;
  version: string;
}

export function parseRange(range: string): Comparator[][] | null {
  const sets = range.split('||').map((set) => set.trim().split(/\s+/));
  const parsed: Comparator[][] = [];
  for (const set of sets) {
    const comparators: Comparator[] = [];
    for (const text of set) {
      const match = COMPARATOR.exec(text);
      if (!match) {
        return null;
      }
      const operator = z.enum(['<', '<=', '>', '>=', '=']).parse(match[1] ?? '=');
      comparators.push({ operator, version: text.slice(match[1]?.length ?? 0) });
    }
    parsed.push(comparators);
  }
  return parsed;
}

// SemVer: numeric identifiers sort numerically and before alphanumeric ones,
// which sort by ASCII.
function compareIdentifiers(x: string, y: string): number {
  const xNumeric = /^\d+$/.test(x);
  const yNumeric = /^\d+$/.test(y);
  if (xNumeric && yNumeric) {
    return Math.sign(Number(x) - Number(y));
  }
  if (xNumeric !== yNumeric) {
    return xNumeric ? -1 : 1;
  }
  if (x === y) {
    return 0;
  }
  return x < y ? -1 : 1;
}

function comparePrerelease(left: string | undefined, right: string | undefined): number {
  if (left === right) {
    return 0;
  }
  // A release sorts after its prereleases.
  if (left === undefined) {
    return 1;
  }
  if (right === undefined) {
    return -1;
  }
  const a = left.split('.');
  const b = right.split('.');
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const x = a[index];
    const y = b[index];
    if (x === undefined || y === undefined) {
      return x === undefined ? -1 : 1;
    }
    const order = compareIdentifiers(x, y);
    if (order !== 0) {
      return order;
    }
  }
  return 0;
}

/** Orders two `major.minor.patch[-prerelease]` versions; null when either is not one. */
export function compareVersions(left: string, right: string): number | null {
  const a = COMPARATOR.exec(left);
  const b = COMPARATOR.exec(right);
  if (!(a && b) || a[1] || b[1]) {
    return null;
  }
  for (const index of [2, 3, 4]) {
    const order = Number(a[index]) - Number(b[index]);
    if (order !== 0) {
      return Math.sign(order);
    }
  }
  return comparePrerelease(a[5], b[5]);
}

const release = (version: string) => version.split('-')[0];

/**
 * Whether a version is in a range. As in npm's semver, a prerelease matches
 * only a set that names a prerelease of the same release, unless
 * `includePrerelease` is set (used to keep copies an advisory may affect).
 */
export function satisfies(
  version: string,
  range: Comparator[][],
  { includePrerelease = false } = {}
): boolean {
  const prerelease = version.includes('-');
  return range.some(
    (set) =>
      (includePrerelease ||
        !prerelease ||
        set.some(
          ({ version: bound }) => bound.includes('-') && release(bound) === release(version)
        )) &&
      set.every(({ operator, version: bound }) => {
        const order = compareVersions(version, bound);
        if (order === null) {
          return false;
        }
        return {
          '<': order < 0,
          '<=': order <= 0,
          '>': order > 0,
          '>=': order >= 0,
          '=': order === 0,
        }[operator];
      })
  );
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
function isCalendarDate(date: string): boolean {
  const time = Date.parse(`${date}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(date);
}

const exceptionSchema = z.strictObject({
  advisory: z.string().regex(/^GHSA(?:-[0-9a-z]{4}){3}$/, 'must be a GHSA identifier'),
  package: z.string().min(1),
  versions: z.string().refine((range) => parseRange(range) !== null, {
    message: 'must be exact versions joined by <, <=, >, >=, spaces or ||',
  }),
  reason: z.string().min(21, 'must explain the decision in more than 20 characters'),
  expires: z
    .string()
    .regex(DATE, 'must be a YYYY-MM-DD date')
    .refine((date) => !DATE.test(date) || isCalendarDate(date), {
      message: 'must be a real date',
    }),
});
export type AuditException = z.infer<typeof exceptionSchema>;

export interface ExceptionValidation {
  exceptions: AuditException[];
  problems: string[];
}

const label = (exception: AuditException) => `${exception.advisory} for ${exception.package}`;

/**
 * Validates the reviewed exceptions file. Each entry names one advisory, one
 * package, the installed versions it covers, why, and a UTC expiry date at
 * most MAX_EXCEPTION_DAYS after `today`. An entry is in force through its
 * expiry date.
 */
export function validateExceptions(json: unknown, today: string): ExceptionValidation {
  const parsed = z.array(z.unknown()).safeParse(json);
  if (!parsed.success) {
    return { exceptions: [], problems: [`${EXCEPTIONS_FILE} must be a JSON array`] };
  }
  const exceptions: AuditException[] = [];
  const problems: string[] = [];
  const latest = new Date(Date.parse(`${today}T00:00:00Z`) + MAX_EXCEPTION_DAYS * DAY_MS)
    .toISOString()
    .slice(0, 10);
  const seen = new Set<string>();
  parsed.data.forEach((entry, index) => {
    const result = exceptionSchema.safeParse(entry);
    if (!result.success) {
      problems.push(
        ...result.error.issues.map(
          (issue) => `Exception ${index + 1}: ${issue.path.join('.') || 'entry'} ${issue.message}`
        )
      );
      return;
    }
    const exception = result.data;
    const key = `${exception.advisory} ${exception.package}`;
    if (seen.has(key)) {
      problems.push(`Exception ${index + 1}: ${label(exception)} is listed twice`);
      return;
    }
    seen.add(key);
    if (exception.expires < today) {
      problems.push(`Exception ${index + 1}: ${label(exception)} expired on ${exception.expires}`);
      return;
    }
    if (exception.expires > latest) {
      problems.push(
        `Exception ${index + 1}: ${label(exception)} expires on ${exception.expires}, more than ${MAX_EXCEPTION_DAYS} days away (latest ${latest})`
      );
      return;
    }
    exceptions.push(exception);
  });
  return { exceptions, problems };
}

export interface ExceptionResult {
  failing: Finding[];
  excepted: Array<{ finding: Finding; exception: AuditException }>;
  unused: AuditException[];
}

export function applyExceptions(
  findings: Finding[],
  exceptions: AuditException[]
): ExceptionResult {
  const used = new Set<AuditException>();
  const result: ExceptionResult = { failing: [], excepted: [], unused: [] };
  for (const finding of findings) {
    const exception = exceptions.find(
      (candidate) =>
        candidate.advisory === finding.advisory.id &&
        candidate.package === finding.advisory.package &&
        satisfies(finding.version, parseRange(candidate.versions) ?? [])
    );
    if (exception) {
      used.add(exception);
      result.excepted.push({ finding, exception });
    } else {
      result.failing.push(finding);
    }
  }
  result.unused = exceptions.filter((exception) => !used.has(exception));
  return result;
}

function describeFinding(finding: Finding): string[] {
  const { advisory } = finding;
  return [
    `- **${advisory.id}** (${advisory.severity}) in \`${advisory.package}@${finding.version}\`: ${advisory.title}. Vulnerable: \`${advisory.range}\`. ${advisory.url}`,
    `  - Path: ${finding.path ? finding.path.map((id) => `\`${id}\``).join(' → ') : `not reachable from ${PACKAGE} (\`${finding.location}\`)`}`,
  ];
}

export interface AuditOutcome {
  subject: string;
  npmVersion: string;
  report: AuditReport;
  result: ExceptionResult;
  exceptionProblems: string[];
  unusedFails: boolean;
}

export function auditPasses(outcome: AuditOutcome): boolean {
  return (
    outcome.result.failing.length === 0 &&
    outcome.exceptionProblems.length === 0 &&
    !(outcome.unusedFails && outcome.result.unused.length > 0)
  );
}

export function renderAudit(outcome: AuditOutcome): string {
  const { result } = outcome;
  const lines = [
    '## npm consumer advisory audit',
    '',
    `\`npm audit --omit=dev\` (npm ${outcome.npmVersion}) over ${outcome.subject} installed by npm in a fresh directory: ${outcome.report.dependencies} packages.`,
    '',
    auditPasses(outcome)
      ? '**Passed.**'
      : `**Failed:** ${result.failing.length} advisory finding(s) without an exception${outcome.exceptionProblems.length > 0 ? ', exception file problems' : ''}${outcome.unusedFails && result.unused.length > 0 ? ', unused exceptions' : ''}.`,
  ];
  if (result.failing.length > 0) {
    lines.push('', '### Advisories', '', ...result.failing.flatMap(describeFinding));
  }
  if (result.excepted.length > 0) {
    lines.push(
      '',
      `### Covered by ${EXCEPTIONS_FILE}`,
      '',
      ...result.excepted.flatMap(({ finding, exception }) => [
        ...describeFinding(finding),
        `  - Exception until ${exception.expires}: ${exception.reason}`,
      ])
    );
  }
  if (outcome.exceptionProblems.length > 0) {
    lines.push(
      '',
      '### Exception file problems',
      '',
      ...outcome.exceptionProblems.map((p) => `- ${p}`)
    );
  }
  if (result.unused.length > 0) {
    lines.push(
      '',
      outcome.unusedFails ? '### Unused exceptions' : '### Unused exceptions (reported only)',
      '',
      ...result.unused.map(
        (exception) => `- ${label(exception)} \`${exception.versions}\` matched nothing; remove it.`
      )
    );
  }
  return `${lines.join('\n')}\n`;
}

/** The body of the one open issue the weekly check keeps for advisories in a published version. */
export function renderIssueBody(outcome: AuditOutcome, runUrl: string | undefined): string {
  return [
    `The weekly check installed ${outcome.subject} with npm in a fresh directory, as a user would, and \`npm audit --omit=dev\` reported advisories that no exception in \`${EXCEPTIONS_FILE}\` covers.`,
    '',
    ...(runUrl ? [`Run: ${runUrl}`, ''] : []),
    '### Advisories',
    '',
    ...outcome.result.failing.flatMap(describeFinding),
    '',
    '### What to do',
    '',
    "npm users resolve every transitive range at install time, so the checkout's pnpm lockfile, overrides and patches do not reach them. If a fixed release satisfies the ranges the published package declares, fresh installs already get it and the next run passes; run the workflow again to confirm. Otherwise, cut a patch release:",
    '',
    '1. Change the direct dependency that brings the package in (the second entry of each path) to a release whose own ranges exclude the vulnerable version, or replace or remove it. An override in `pnpm-workspace.yaml` alone fixes only the checkout.',
    '2. Bump the version, merge, and run the Publish to npm workflow. Its consumer audit gate installs the packed tarball the same way and must pass before the package is staged.',
    `3. If no fix exists and the advisory does not affect Factory Factory, add a reviewed, expiring entry to \`${EXCEPTIONS_FILE}\` instead (see docs/dependency-security.md#consumer-audit-exceptions).`,
    '',
    'This issue is updated in place by later runs; close it once a run passes.',
    '',
  ].join('\n');
}

function npmEnvironment(): NodeJS.ProcessEnv {
  // Configuration inherited from a pnpm or npm parent process is not what a user has.
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^npm_config_/i.test(key))
  );
}

function npmArgs(directory: string): string[] {
  return [
    '--cache',
    join(directory, '.npm-cache'),
    '--userconfig',
    join(directory, '.npmrc-user'),
    '--registry',
    REGISTRY,
  ];
}

function npm(directory: string, args: string[]) {
  return spawnSync('npm', [...args, ...npmArgs(directory)], {
    cwd: directory,
    env: npmEnvironment(),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

function npmVersion(directory: string): string {
  return npm(directory, ['--version']).stdout.trim();
}

function install(directory: string, spec: string): void {
  if (existsSync(directory) && readdirSync(directory).length > 0) {
    throw new Error(`${directory} must be a new, empty directory`);
  }
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, 'package.json'),
    `${JSON.stringify({ name: 'factory-factory-consumer-audit', version: '0.0.0', private: true }, null, 2)}\n`
  );
  // An empty user configuration: a developer's ~/.npmrc does not change resolution.
  writeFileSync(join(directory, '.npmrc-user'), '');
  console.log(`node ${process.version}, npm ${npmVersion(directory)}`);
  // Install scripts change nothing npm resolves, and skipping them runs no
  // freshly resolved dependency code on the runner.
  const result = npm(directory, ['install', '--ignore-scripts', '--no-audit', '--no-fund', spec]);
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  if (result.status !== 0) {
    throw new Error(`npm install ${spec} failed with status ${result.status}`);
  }
  const graph = installedGraph(directory, PACKAGE);
  console.log(
    `Installed ${PACKAGE}@${graph.nodes.get(graph.rootDirectory)?.version} with ${graph.nodes.size - 1} reachable packages`
  );
}

function subjectOf(graph: InstalledGraph): string {
  return `\`${PACKAGE}@${graph.nodes.get(graph.rootDirectory)?.version}\``;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function audit(options: {
  directory: string;
  exceptionsFile: string;
  unusedFails: boolean;
  summary: string | undefined;
  issueBody: string | undefined;
  runUrl: string | undefined;
}): boolean {
  const graph = installedGraph(options.directory, PACKAGE);
  const result = npm(options.directory, ['audit', '--omit=dev', '--json']);
  let json: unknown;
  try {
    json = JSON.parse(result.stdout);
  } catch {
    throw new Error(
      `npm audit exited with status ${result.status} without a JSON report:\n${result.stderr}`
    );
  }
  const report = parseAuditReport(json);
  const validation = validateExceptions(
    JSON.parse(readFileSync(options.exceptionsFile, 'utf8')),
    today()
  );
  const outcome: AuditOutcome = {
    subject: subjectOf(graph),
    npmVersion: npmVersion(options.directory),
    report,
    result: applyExceptions(findingsFor(report, graph), validation.exceptions),
    exceptionProblems: validation.problems,
    unusedFails: options.unusedFails,
  };
  const markdown = renderAudit(outcome);
  process.stdout.write(markdown);
  if (options.summary) {
    appendFileSync(options.summary, `${markdown}\n`);
  }
  if (options.issueBody && outcome.result.failing.length > 0) {
    writeFileSync(options.issueBody, renderIssueBody(outcome, options.runUrl));
  }
  return auditPasses(outcome);
}

function drift(options: {
  directory: string;
  lockfile: string;
  lockfileLabel: string;
  summary: string | undefined;
}): void {
  const platform = currentPlatform();
  const graph = installedGraph(options.directory, PACKAGE);
  const locked = lockedProductionGraph(
    parsePnpmLock(readFileSync(options.lockfile, 'utf8')),
    platform
  );
  const markdown = renderDrift(classifyDrift(installedIds(graph), locked), {
    subject: subjectOf(graph),
    lockfile: options.lockfileLabel,
    platform,
    missing: graph.missing,
  });
  process.stdout.write(markdown);
  if (options.summary) {
    appendFileSync(options.summary, `${markdown}\n`);
  }
}

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    options: {
      directory: { type: 'string' },
      tarball: { type: 'string' },
      package: { type: 'string' },
      exceptions: { type: 'string', default: EXCEPTIONS_FILE },
      'unused-exceptions': { type: 'string', default: 'fail' },
      summary: { type: 'string' },
      'issue-body': { type: 'string' },
      'run-url': { type: 'string' },
      lockfile: { type: 'string' },
      'lockfile-label': { type: 'string' },
    },
    strict: true,
  });
  if (!values.directory) {
    throw new Error('--directory is required');
  }
  const directory = resolve(values.directory);
  if (command === 'install') {
    if (Boolean(values.tarball) === Boolean(values.package)) {
      throw new Error('install takes exactly one of --tarball and --package');
    }
    install(directory, values.tarball ? resolve(values.tarball) : (values.package ?? ''));
    return 0;
  }
  if (command === 'audit') {
    const unused = z.enum(['fail', 'report']).parse(values['unused-exceptions']);
    const passed = audit({
      directory,
      exceptionsFile: resolve(values.exceptions),
      unusedFails: unused === 'fail',
      summary: values.summary,
      issueBody: values['issue-body'],
      runUrl: values['run-url'],
    });
    return passed ? 0 : 1;
  }
  if (command === 'drift') {
    if (!(values.lockfile && values['lockfile-label'])) {
      throw new Error('drift needs --lockfile and --lockfile-label');
    }
    drift({
      directory,
      lockfile: resolve(values.lockfile),
      lockfileLabel: values['lockfile-label'],
      summary: values.summary,
    });
    return 0;
  }
  throw new Error(`Unknown command ${command ?? '(none)'}; expected install, audit or drift`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  }
}
