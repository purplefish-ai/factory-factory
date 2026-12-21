import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import plugin from '../factory.mjs';

export const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
export const oxlintBinary = join(repositoryRoot, 'node_modules/.bin/oxlint');
export const pluginSpecifier = join(repositoryRoot, 'lint-rules/factory.mjs');
export const ruleNames = Object.keys(plugin.rules);

/**
 * Rules whose result depends on files outside the fixture. Other rules'
 * fixtures mock modules that do not exist, so these run only on their own.
 */
const fileSystemRules = new Set(['no-mock-test-subject', 'no-unresolved-mock-target']);

export const oxlintReportSchema = z.object({
  diagnostics: z.array(
    z.object({
      filename: z.string(),
      code: z.string(),
      severity: z.string(),
    })
  ),
  number_of_files: z.number().int().nonnegative(),
});

const projectConfigSchema = z.object({
  rules: z.record(z.string(), z.unknown()),
  overrides: z.array(
    z.object({ files: z.array(z.string()), rules: z.record(z.string(), z.unknown()) })
  ),
});

/** The repository's `.oxlintrc.json`. */
export function readProjectConfig() {
  return projectConfigSchema.parse(
    JSON.parse(readFileSync(join(repositoryRoot, '.oxlintrc.json'), 'utf8'))
  );
}

const severitySchema = z.union([z.string(), z.number()]);
const ruleSettingSchema = z.union([severitySchema, z.tuple([severitySchema], z.unknown())]);

/** Whether a rule setting in an Oxlint configuration, a severity or `[severity, options]`, turns the rule off. */
export function isRuleOff(setting: unknown) {
  const parsed = ruleSettingSchema.parse(setting);
  const severity = Array.isArray(parsed) ? parsed[0] : parsed;
  return severity === 'off' || severity === 'allow' || severity === 0;
}

/** A fixture source, written to its own module, or a source at a given relative path. */
type Fixture = string | { file: string; source: string; alsoReports?: string[] };

/**
 * Lints each fixture as its own module with the real Oxlint binary and every
 * factory rule enabled (except `fileSystemRules`, which only their own fixtures
 * enable). A rejected fixture must report the named rule and any explicitly
 * expected overlapping rules. Accepted fixtures must report nothing. With `files`,
 * `rule` is enabled only for fixtures matching those globs, as an override in
 * `.oxlintrc.json` scopes it.
 */
export function describeRuleFixtures(
  rule: string,
  fixtures: {
    options?: Record<string, unknown>;
    files?: string[];
    rejected: Fixture[];
    accepted: Fixture[];
  }
) {
  describe(`factory/${rule}`, () => {
    const directory = realpathSync(mkdtempSync(join(tmpdir(), `ff-oxlint-${rule}-`)));
    afterAll(() => rmSync(directory, { recursive: true, force: true }));

    const place = (kind: string) => (fixture: Fixture, index: number) =>
      typeof fixture === 'string'
        ? { source: fixture, file: join(directory, `${kind}-${index}.tsx`) }
        : { ...fixture, file: join(directory, fixture.file) };
    const rejected = fixtures.rejected.map(place('rejected'));
    const accepted = fixtures.accepted.map(place('accepted'));

    const setting = fixtures.options ? ['error', fixtures.options] : 'error';
    let report: z.infer<typeof oxlintReportSchema>;
    beforeAll(() => {
      const config = join(directory, '.oxlintrc.json');
      writeFileSync(
        config,
        JSON.stringify({
          categories: { correctness: 'off' },
          plugins: [],
          jsPlugins: [{ name: 'factory', specifier: pluginSpecifier }],
          rules: {
            ...Object.fromEntries(
              ruleNames.map((name) => [
                `factory/${name}`,
                fileSystemRules.has(name) ? 'off' : 'error',
              ])
            ),
            [`factory/${rule}`]: fixtures.files ? 'off' : setting,
          },
          overrides: fixtures.files
            ? [{ files: fixtures.files, rules: { [`factory/${rule}`]: setting } }]
            : [],
        })
      );
      // Separate modules preserve every fixture's scope while sharing one real CLI startup.
      const all = [...rejected, ...accepted];
      for (const { file, source } of all) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, source);
      }
      const result = spawnSync(
        oxlintBinary,
        ['--config', config, '--format', 'json', ...all.map(({ file }) => file)],
        { cwd: directory, encoding: 'utf8' }
      );
      expect(result.error).toBeUndefined();
      expect(result.signal).toBeNull();
      expect(result.stderr).toBe('');
      expect(result.status).toBe(1);
      report = oxlintReportSchema.parse(JSON.parse(result.stdout));
      expect(report.number_of_files).toBe(all.length);
      const filenames = all.map(({ file }) => relative(directory, file));
      for (const diagnostic of report.diagnostics) {
        expect(filenames).toContain(diagnostic.filename);
      }
    });

    it.each(rejected)('rejects $source', ({ file, alsoReports = [] }) => {
      const filename = relative(directory, file);
      const diagnostics = report.diagnostics.filter((entry) => entry.filename === filename);
      expect(diagnostics.map(({ code, severity }) => `${severity}: ${code}`).toSorted()).toEqual(
        [rule, ...alsoReports].map((name) => `error: factory(${name})`).toSorted()
      );
    });

    it.runIf(accepted.length > 0).each(accepted)('permits $source', ({ file }) => {
      expect(
        report.diagnostics.filter(({ filename }) => filename === relative(directory, file))
      ).toEqual([]);
    });
  });
}
