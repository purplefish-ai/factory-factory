import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type AuditOutcome,
  applyExceptions,
  auditPasses,
  compareVersions,
  EXCEPTIONS_FILE,
  type Finding,
  findingsFor,
  parseAuditReport,
  parseRange,
  renderAudit,
  renderIssueBody,
  satisfies,
  validateExceptions,
} from './consumer-audit';
import { installedGraph } from './consumer-graph';

const temporaryDirectories: string[] = [];
afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function temporaryDirectory(prefix: string) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

// `npm audit --omit=dev --json` from a fresh npm install of factory-factory@0.5.16,
// trimmed to the advisory and two of the packages it propagates through.
const EFFECT_ADVISORY = {
  source: 1_248_071,
  name: 'effect',
  dependency: 'effect',
  title: 'Effect: ReDoS in Schema.TemplateLiteral compiled regex',
  url: 'https://github.com/advisories/GHSA-7589-6fvf-x4pw',
  severity: 'high',
  cwe: ['CWE-1333'],
  cvss: { score: 0, vectorString: null },
  range: '<=3.22.0',
};
const AUDIT_0_5_16 = {
  auditReportVersion: 2,
  vulnerabilities: {
    '@prisma/config': {
      name: '@prisma/config',
      severity: 'high',
      isDirect: false,
      via: ['effect'],
      effects: ['prisma'],
      range: '>=6.13.0-dev.1',
      nodes: ['node_modules/@prisma/config'],
      fixAvailable: { name: 'factory-factory', version: '0.3.1', isSemVerMajor: true },
    },
    effect: {
      name: 'effect',
      severity: 'high',
      isDirect: false,
      via: [EFFECT_ADVISORY],
      effects: ['@prisma/config'],
      range: '<=3.22.0',
      nodes: ['node_modules/effect'],
      fixAvailable: { name: 'factory-factory', version: '0.3.1', isSemVerMajor: true },
    },
    'factory-factory': {
      name: 'factory-factory',
      severity: 'high',
      isDirect: true,
      via: ['prisma'],
      effects: [],
      range: '>=0.3.2',
      nodes: ['node_modules/factory-factory'],
      fixAvailable: false,
    },
  },
  metadata: {
    vulnerabilities: { info: 0, low: 0, moderate: 0, high: 3, critical: 0, total: 3 },
    dependencies: { prod: 288, dev: 0, optional: 42, peer: 48, peerOptional: 0, total: 357 },
  },
};
const CLEAN_AUDIT = {
  auditReportVersion: 2,
  vulnerabilities: {},
  metadata: {
    vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 },
    dependencies: { prod: 197, dev: 0, optional: 30, peer: 10, peerOptional: 0, total: 236 },
  },
};

/** The 0.5.16 layout: factory-factory → prisma → @prisma/config → effect. */
function consumer() {
  const root = temporaryDirectory('ff-consumer-audit-');
  const write = (path: string, manifest: Record<string, unknown>) => {
    mkdirSync(join(root, path), { recursive: true });
    writeFileSync(join(root, path, 'package.json'), JSON.stringify(manifest));
  };
  write('', { name: 'consumer', version: '0.0.0', dependencies: { 'factory-factory': '*' } });
  write('node_modules/factory-factory', {
    name: 'factory-factory',
    version: '0.5.16',
    dependencies: { prisma: '7.10.1' },
  });
  write('node_modules/prisma', {
    name: 'prisma',
    version: '7.10.1',
    dependencies: { '@prisma/config': '7.10.1' },
  });
  write('node_modules/@prisma/config', {
    name: '@prisma/config',
    version: '7.10.1',
    dependencies: { effect: '3.20.0' },
  });
  write('node_modules/effect', { name: 'effect', version: '3.20.0' });
  return root;
}

function daysFrom(date: string, days: number) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

const TODAY = '2026-12-05';
const EXCEPTION = {
  advisory: 'GHSA-7589-6fvf-x4pw',
  package: 'effect',
  versions: '>=3.20.0 <3.22.1',
  reason: 'Only the Prisma CLI reaches Effect, and it never compiles untrusted schemas.',
  expires: '2027-01-05',
};

describe('npm audit report', () => {
  it('lists each advisory once, against the package it names', () => {
    expect(parseAuditReport(AUDIT_0_5_16)).toEqual({
      advisories: [
        {
          id: 'GHSA-7589-6fvf-x4pw',
          package: 'effect',
          title: 'Effect: ReDoS in Schema.TemplateLiteral compiled regex',
          url: 'https://github.com/advisories/GHSA-7589-6fvf-x4pw',
          severity: 'high',
          range: '<=3.22.0',
          nodes: ['node_modules/effect'],
        },
      ],
      dependencies: 357,
    });
    expect(parseAuditReport(CLEAN_AUDIT)).toEqual({ advisories: [], dependencies: 236 });
  });

  it('falls back to the npm source id for an advisory without a GHSA identifier', () => {
    const report = structuredClone(AUDIT_0_5_16);
    report.vulnerabilities.effect.via = [
      { ...EFFECT_ADVISORY, url: 'https://npmjs.com/advisories/1' },
    ];
    expect(parseAuditReport(report).advisories[0]?.id).toBe('npm:1248071');
  });

  it('fails on npm errors and on output it does not recognise rather than passing', () => {
    expect(() =>
      parseAuditReport({ error: { code: 'ENOLOCK', summary: 'This command requires a lockfile' } })
    ).toThrow('npm audit failed: ENOLOCK: This command requires a lockfile');
    expect(() => parseAuditReport({ ...AUDIT_0_5_16, auditReportVersion: 1 })).toThrow();
    expect(() => parseAuditReport({ auditReportVersion: 2, vulnerabilities: {} })).toThrow();
    const unlisted = {
      ...CLEAN_AUDIT,
      metadata: { ...CLEAN_AUDIT.metadata, vulnerabilities: { total: 2 } },
    };
    expect(() => parseAuditReport(unlisted)).toThrow(
      'npm audit counted 2 vulnerabilities but listed no advisory'
    );
  });

  it('finds the installed version and the shortest path from factory-factory', () => {
    const findings = findingsFor(
      parseAuditReport(AUDIT_0_5_16),
      installedGraph(consumer(), 'factory-factory')
    );
    expect(findings.map(({ version, location, path }) => ({ version, location, path }))).toEqual([
      {
        version: '3.20.0',
        location: 'node_modules/effect',
        path: ['factory-factory@0.5.16', 'prisma@7.10.1', '@prisma/config@7.10.1', 'effect@3.20.0'],
      },
    ]);
  });
});

it('keeps an advisory npm reports at no location as a finding with an unknown version', () => {
  const report = structuredClone(AUDIT_0_5_16);
  report.vulnerabilities.effect.nodes = [];
  const findings = findingsFor(
    parseAuditReport(report),
    installedGraph(consumer(), 'factory-factory')
  );
  expect(findings.map(({ version, path }) => ({ version, path }))).toEqual([
    { version: 'unknown', path: null },
  ]);
  expect(applyExceptions(findings, [EXCEPTION]).failing).toHaveLength(1);
});

it('applies an advisory only to the installed copies in its range', () => {
  const project = consumer();
  mkdirSync(join(project, 'node_modules/prisma/node_modules/effect'), { recursive: true });
  writeFileSync(
    join(project, 'node_modules/prisma/node_modules/effect/package.json'),
    JSON.stringify({ name: 'effect', version: '3.23.0' })
  );
  const report = structuredClone(AUDIT_0_5_16);
  report.vulnerabilities.effect.nodes = [
    'node_modules/effect',
    'node_modules/prisma/node_modules/effect',
  ];
  const graph = installedGraph(project, 'factory-factory');
  const locations = (advisoryRange: string) => {
    report.vulnerabilities.effect.via = [{ ...EFFECT_ADVISORY, range: advisoryRange }];
    return findingsFor(parseAuditReport(report), graph).map(({ location }) => location);
  };
  expect(locations('<=3.22.0')).toEqual(['node_modules/effect']);
  expect(locations('>=3.23.0 <3.24.0')).toEqual(['node_modules/prisma/node_modules/effect']);
  // Ranges it cannot read, or that match no copy, keep every copy.
  expect(locations('3.x')).toHaveLength(2);
  expect(locations('<1.0.0')).toHaveLength(2);
});

it('reads the version of a copy npm records but did not install from its lockfile', () => {
  const project = consumer();
  writeFileSync(
    join(project, 'package-lock.json'),
    JSON.stringify({
      lockfileVersion: 3,
      packages: { 'node_modules/@scope/binary-darwin': { version: '1.2.3', optional: true } },
    })
  );
  const report = structuredClone(AUDIT_0_5_16);
  report.vulnerabilities.effect.nodes = ['node_modules/@scope/binary-darwin'];
  const [finding] = findingsFor(
    parseAuditReport(report),
    installedGraph(project, 'factory-factory')
  );
  expect(finding?.version).toBe('1.2.3');
  expect(finding?.path).toBeNull();
});

describe('exception version ranges', () => {
  it('accepts only exact comparator ranges', () => {
    expect(parseRange('3.20.0')).toEqual([[{ operator: '=', version: '3.20.0' }]]);
    expect(parseRange('>=3.20.0 <3.22.1 || 4.0.0-beta.1')).toEqual([
      [
        { operator: '>=', version: '3.20.0' },
        { operator: '<', version: '3.22.1' },
      ],
      [{ operator: '=', version: '4.0.0-beta.1' }],
    ]);
    for (const loose of ['^3.20.0', '~3.20.0', '3.x', '*', '>=3.20', '', 'latest']) {
      expect(parseRange(loose), loose).toBeNull();
    }
  });

  it('orders versions by release, then prerelease identifiers', () => {
    expect(compareVersions('3.20.0', '3.22.0')).toBe(-1);
    expect(compareVersions('3.22.0', '3.22.0')).toBe(0);
    expect(compareVersions('10.0.0', '9.9.9')).toBe(1);
    expect(compareVersions('1.0.0-beta.2', '1.0.0-beta.10')).toBe(-1);
    expect(compareVersions('1.0.0-beta', '1.0.0')).toBe(-1);
    expect(compareVersions('1.0.0-alpha', '1.0.0-alpha.1')).toBe(-1);
    expect(compareVersions('not-a-version', '1.0.0')).toBeNull();
  });

  it('matches a prerelease only when the set names a prerelease of the same release', () => {
    expect(satisfies('2.0.0-rc.1', parseRange('<2.0.0') ?? [])).toBe(false);
    expect(satisfies('2.0.0-rc.1', parseRange('>=2.0.0-rc.0 <2.0.0') ?? [])).toBe(true);
    expect(satisfies('2.0.0-rc.1', parseRange('<2.0.0') ?? [], { includePrerelease: true })).toBe(
      true
    );
    // Numeric identifiers sort before alphanumeric ones.
    expect(compareVersions('1.0.0-1', '1.0.0-alpha')).toBe(-1);
    expect(compareVersions('1.0.0-Beta', '1.0.0-alpha')).toBe(-1);
  });

  it('matches a version against any comparator set', () => {
    const range = parseRange('>=3.20.0 <3.22.1 || 4.0.0') ?? [];
    expect(satisfies('3.20.0', range)).toBe(true);
    expect(satisfies('3.22.0', range)).toBe(true);
    expect(satisfies('3.22.1', range)).toBe(false);
    expect(satisfies('4.0.0', range)).toBe(true);
    expect(satisfies('unknown', range)).toBe(false);
  });
});

describe('exceptions file', () => {
  it('accepts a complete, current entry', () => {
    expect(validateExceptions([EXCEPTION], TODAY)).toEqual({
      exceptions: [EXCEPTION],
      problems: [],
    });
  });

  it('rejects incomplete, loose or unknown fields', () => {
    const { problems } = validateExceptions(
      [
        { ...EXCEPTION, advisory: 'CVE-2026-1234' },
        { ...EXCEPTION, versions: '^3.20.0' },
        { ...EXCEPTION, reason: 'Not exploitable' },
        { ...EXCEPTION, expires: '2027-02-30' },
        { ...EXCEPTION, expires: 'next month' },
        { ...EXCEPTION, owner: 'someone' },
        { advisory: EXCEPTION.advisory },
      ],
      TODAY
    );
    expect(problems).toEqual([
      'Exception 1: advisory must be a GHSA identifier',
      'Exception 2: versions must be exact versions joined by <, <=, >, >=, spaces or ||',
      'Exception 3: reason must explain the decision in more than 20 characters',
      'Exception 4: expires must be a real date',
      'Exception 5: expires must be a YYYY-MM-DD date',
      expect.stringContaining('Exception 6: entry'),
      expect.stringContaining('Exception 7: package'),
      expect.stringContaining('Exception 7: versions'),
      expect.stringContaining('Exception 7: reason'),
      expect.stringContaining('Exception 7: expires'),
    ]);
  });

  it('keeps an entry through its expiry date and fails it the day after', () => {
    expect(validateExceptions([{ ...EXCEPTION, expires: TODAY }], TODAY).problems).toEqual([]);
    expect(validateExceptions([{ ...EXCEPTION, expires: '2026-12-04' }], TODAY)).toEqual({
      exceptions: [],
      problems: ['Exception 1: GHSA-7589-6fvf-x4pw for effect expired on 2026-12-04'],
    });
  });

  it('caps an entry at 90 days so it is reviewed again', () => {
    expect(
      validateExceptions([{ ...EXCEPTION, expires: daysFrom(TODAY, 90) }], TODAY).problems
    ).toEqual([]);
    expect(
      validateExceptions([{ ...EXCEPTION, expires: daysFrom(TODAY, 91) }], TODAY).problems
    ).toEqual([
      'Exception 1: GHSA-7589-6fvf-x4pw for effect expires on 2027-03-06, more than 90 days away (latest 2027-03-05)',
    ]);
  });

  it('rejects duplicates and anything but an array', () => {
    expect(validateExceptions([EXCEPTION, EXCEPTION], TODAY).problems).toEqual([
      'Exception 2: GHSA-7589-6fvf-x4pw for effect is listed twice',
    ]);
    expect(validateExceptions({ exceptions: [] }, TODAY).problems).toEqual([
      `${EXCEPTIONS_FILE} must be a JSON array`,
    ]);
  });

  it('is committed valid, and empty until an advisory needs a reviewed exception', () => {
    const committed: unknown = JSON.parse(readFileSync(EXCEPTIONS_FILE, 'utf8'));
    expect(validateExceptions(committed, new Date().toISOString().slice(0, 10)).problems).toEqual(
      []
    );
  });
});

describe('applying exceptions', () => {
  const findings = (): Finding[] =>
    findingsFor(parseAuditReport(AUDIT_0_5_16), installedGraph(consumer(), 'factory-factory'));

  it('covers a finding only for the listed advisory, package and versions', () => {
    const covered = applyExceptions(findings(), [EXCEPTION]);
    expect(covered.failing).toEqual([]);
    expect(covered.excepted.map(({ exception }) => exception)).toEqual([EXCEPTION]);
    expect(covered.unused).toEqual([]);
    for (const narrower of [
      { ...EXCEPTION, versions: '3.22.0' },
      { ...EXCEPTION, package: 'other' },
      { ...EXCEPTION, advisory: 'GHSA-aaaa-bbbb-cccc' },
    ]) {
      const result = applyExceptions(findings(), [narrower]);
      expect(result.failing).toHaveLength(1);
      expect(result.unused).toEqual([narrower]);
    }
  });

  function outcome(
    result: AuditOutcome['result'],
    overrides: Partial<AuditOutcome> = {}
  ): AuditOutcome {
    return {
      subject: '`factory-factory@0.5.16`',
      npmVersion: '11.20.0',
      report: parseAuditReport(AUDIT_0_5_16),
      result,
      exceptionProblems: [],
      unusedFails: true,
      ...overrides,
    };
  }

  it('fails on unexcepted findings, exception problems and, at release, unused exceptions', () => {
    expect(auditPasses(outcome(applyExceptions(findings(), [])))).toBe(false);
    expect(auditPasses(outcome(applyExceptions(findings(), [EXCEPTION])))).toBe(true);
    expect(
      auditPasses(outcome(applyExceptions(findings(), [EXCEPTION]), { exceptionProblems: ['x'] }))
    ).toBe(false);
    const unused = applyExceptions([], [EXCEPTION]);
    expect(auditPasses(outcome(unused))).toBe(false);
    expect(auditPasses(outcome(unused, { unusedFails: false }))).toBe(true);
    expect(renderAudit(outcome(unused, { unusedFails: false }))).toContain(
      '### Unused exceptions (reported only)'
    );
  });

  it('reports each advisory with its path, and the guidance in the issue body', () => {
    const failing = outcome(applyExceptions(findings(), []));
    const summary = renderAudit(failing);
    expect(summary).toContain('**Failed:** 1 advisory finding(s) without an exception.');
    expect(summary).toContain(
      '- **GHSA-7589-6fvf-x4pw** (high) in `effect@3.20.0`: Effect: ReDoS in Schema.TemplateLiteral compiled regex. Vulnerable: `<=3.22.0`. https://github.com/advisories/GHSA-7589-6fvf-x4pw'
    );
    expect(summary).toContain(
      '  - Path: `factory-factory@0.5.16` → `prisma@7.10.1` → `@prisma/config@7.10.1` → `effect@3.20.0`'
    );
    const body = renderIssueBody(failing, 'https://github.com/o/r/actions/runs/1');
    expect(body).toContain('Run: https://github.com/o/r/actions/runs/1');
    expect(body).toContain('`effect@3.20.0`');
    expect(body).toContain('cut a patch release');
    expect(body).toContain('An override in `pnpm-workspace.yaml` alone fixes only the checkout.');
    expect(renderAudit(outcome(applyExceptions(findings(), [EXCEPTION])))).toContain(
      `### Covered by ${EXCEPTIONS_FILE}`
    );
  });
});

describe('audit command', () => {
  /** Runs the CLI with an `npm` that prints `report` for `npm audit`. */
  function runAudit(report: unknown, exceptions: unknown[], extra: string[] = []) {
    const project = consumer();
    const bin = temporaryDirectory('ff-fake-npm-');
    writeFileSync(join(bin, 'audit.json'), JSON.stringify(report));
    writeFileSync(
      join(bin, 'npm'),
      `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 11.20.0; exit 0; fi\nif [ "$1" = audit ]; then cat "${join(bin, 'audit.json')}"; exit 1; fi\nexit 9\n`
    );
    chmodSync(join(bin, 'npm'), 0o755);
    const exceptionsFile = join(bin, 'exceptions.json');
    writeFileSync(exceptionsFile, JSON.stringify(exceptions));
    const issueBody = join(bin, 'issue.md');
    const summary = join(bin, 'summary.md');
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        resolve('scripts/consumer-audit.ts'),
        'audit',
        '--directory',
        project,
        '--exceptions',
        exceptionsFile,
        '--summary',
        summary,
        '--issue-body',
        issueBody,
        ...extra,
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` },
        timeout: 60_000,
      }
    );
    return {
      ...result,
      summary: existsSync(summary) ? readFileSync(summary, 'utf8') : '',
      issueBody: existsSync(issueBody) ? readFileSync(issueBody, 'utf8') : null,
    };
  }
  const today = new Date().toISOString().slice(0, 10);

  it('fails and writes the issue body when an advisory has no exception', () => {
    const result = runAudit(AUDIT_0_5_16, []);
    expect(result.status, result.stderr).toBe(1);
    expect(result.summary).toContain('GHSA-7589-6fvf-x4pw');
    expect(result.issueBody).toContain('`factory-factory@0.5.16`');
  });

  it('passes a clean audit and a covered advisory, and writes no issue body', () => {
    const clean = runAudit(CLEAN_AUDIT, []);
    expect(clean.status, clean.stderr).toBe(0);
    expect(clean.summary).toContain('**Passed.**');
    expect(clean.issueBody).toBeNull();
    const covered = runAudit(AUDIT_0_5_16, [{ ...EXCEPTION, expires: daysFrom(today, 30) }]);
    expect(covered.status, covered.stderr).toBe(0);
    expect(covered.issueBody).toBeNull();
  });

  it('fails an unused exception at release and only reports it for a published version', () => {
    const exception = { ...EXCEPTION, expires: daysFrom(today, 30) };
    expect(runAudit(CLEAN_AUDIT, [exception]).status).toBe(1);
    expect(runAudit(CLEAN_AUDIT, [exception], ['--unused-exceptions', 'report']).status).toBe(0);
  });

  it('reports the advisory of an expired exception in the issue body', () => {
    const result = runAudit(AUDIT_0_5_16, [{ ...EXCEPTION, expires: daysFrom(today, -1) }]);
    expect(result.status).toBe(1);
    expect(result.summary).toContain('### Exception file problems');
    expect(result.issueBody).toContain('GHSA-7589-6fvf-x4pw');
  });

  it('fails without an issue body when npm audit does not produce a report', () => {
    const result = runAudit({ error: { code: 'EAI_AGAIN', summary: 'request failed' } }, []);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('npm audit failed: EAI_AGAIN: request failed');
    expect(result.issueBody).toBeNull();
  });
});
