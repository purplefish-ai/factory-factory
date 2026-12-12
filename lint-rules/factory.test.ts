// The factory plugin, its rule files and .oxlintrc.json agree: every rule file
// is registered and tested, every registered rule is enabled somewhere, every
// factory rule the configuration names is registered, and no rule that exempts
// test files itself is also turned off for them.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isRuleOff, readProjectConfig, repositoryRoot, ruleNames } from './testing/rule-fixtures';

const rulesDirectory = join(repositoryRoot, 'lint-rules/rules');
const files = readdirSync(rulesDirectory);
const ruleFiles = files
  .filter((file) => file.endsWith('.mjs'))
  .map((file) => file.slice(0, -'.mjs'.length));

type ProjectConfig = ReturnType<typeof readProjectConfig>;

/** A rule module that skips tests, stories and test support through the shared helper. */
const TEST_EXEMPTION_IMPORT =
  /\bimport\s*\{[^}]*\bisTestSupportFile\b[^}]*\}\s*from\s*['"][^'"]*lib\/test-support\.mjs['"]/;

// The names `isTestSupportFile` exempts, matched against one brace-free glob.
const TEST_SUPPORT_DIRECTORY_GLOB = /(?:^|\/)(?:testing|test-utils)\//;
const TEST_SUPPORT_FILE_GLOB =
  /\.(?:test|spec|stories|test-helpers|test-support|test-harness|story-fixtures|fixture)\.[^/.]+$/;

/** Every glob a `{a,b}` brace group stands for, innermost group first. */
function expandBraces(glob: string): string[] {
  const group = /\{([^{}]*)\}/.exec(glob);
  if (group === null) {
    return [glob];
  }
  const before = glob.slice(0, group.index);
  const after = glob.slice(group.index + group[0].length);
  return (group[1] ?? '')
    .split(',')
    .flatMap((alternative) => expandBraces(`${before}${alternative}${after}`));
}

/**
 * Whether every file a glob can name is one `isTestSupportFile` exempts: each
 * brace alternative ends in a test, spec, story or test-support file name, or
 * passes through a `testing/` or `test-utils/` directory.
 */
function isTestOrStoryGlob(glob: string): boolean {
  return expandBraces(glob).every(
    (alternative) =>
      TEST_SUPPORT_DIRECTORY_GLOB.test(alternative) || TEST_SUPPORT_FILE_GLOB.test(alternative)
  );
}

/**
 * `factory/<rule>` settings that turn a rule off in an override whose every
 * glob names test or story files, for rules in `testExemptRules`: the rule
 * already skips those files, so the entry only hides that it does.
 */
function redundantTestOverrides(
  projectConfig: ProjectConfig,
  testExemptRules: ReadonlySet<string>
): string[] {
  return projectConfig.overrides.flatMap((override) =>
    override.files.length > 0 && override.files.every(isTestOrStoryGlob)
      ? Object.entries(override.rules)
          .filter(
            ([rule, setting]) =>
              rule.startsWith('factory/') &&
              testExemptRules.has(rule.slice('factory/'.length)) &&
              isRuleOff(setting)
          )
          .map(([rule]) => `${rule} in the override for ${override.files.join(', ')}`)
      : []
  );
}

const testExemptRules = new Set(
  ruleFiles.filter((rule) =>
    TEST_EXEMPTION_IMPORT.test(readFileSync(join(rulesDirectory, `${rule}.mjs`), 'utf8'))
  )
);

const config = readProjectConfig();
const settings = [config.rules, ...config.overrides.map((override) => override.rules)].flatMap(
  (rules) => Object.entries(rules)
);
const factorySettings = settings
  .filter(([rule]) => rule.startsWith('factory/'))
  .map(([rule, setting]) => [rule.slice('factory/'.length), setting] as const);
const enabled = new Set(
  factorySettings.filter(([, setting]) => !isRuleOff(setting)).map(([rule]) => rule)
);

describe('factory plugin', () => {
  it('registers every rule file', () => {
    expect(
      ruleFiles.filter((rule) => !ruleNames.includes(rule)),
      "Import each lint-rules/rules/<rule-name>.mjs in lint-rules/factory.mjs and add '<rule-name>' to its rules"
    ).toEqual([]);
    expect(
      ruleNames.filter((rule) => !ruleFiles.includes(rule)),
      'Name each factory.mjs rule after its file in lint-rules/rules/'
    ).toEqual([]);
  });

  it('tests every rule with its fixtures', () => {
    expect(
      ruleFiles.filter(
        (rule) =>
          !files.includes(`${rule}.test.ts`) ||
          !readFileSync(join(rulesDirectory, `${rule}.test.ts`), 'utf8').includes(
            `describeRuleFixtures('${rule}'`
          )
      ),
      "Add lint-rules/rules/<rule-name>.test.ts calling describeRuleFixtures('<rule-name>', ...)"
    ).toEqual([]);
  });

  it('enables every registered rule in .oxlintrc.json', () => {
    expect(
      ruleNames.filter((rule) => !enabled.has(rule)).map((rule) => `factory/${rule}`),
      'Enable each rule with "factory/<rule-name>": "error" in .oxlintrc.json, at the top level or in the override that scopes it'
    ).toEqual([]);
  });

  it('registers every factory rule .oxlintrc.json names', () => {
    expect(
      factorySettings
        .filter(([rule]) => !ruleNames.includes(rule))
        .map(([rule]) => `factory/${rule}`),
      'Register the rule in lint-rules/factory.mjs or fix its name in .oxlintrc.json'
    ).toEqual([]);
  });

  it('does not turn off for tests a rule that already exempts them', () => {
    expect(
      redundantTestOverrides(config, testExemptRules),
      'These rules skip test, story and test-support files themselves (isTestSupportFile from lint-rules/lib/test-support.mjs). Remove the "off" entry from the .oxlintrc.json override; enable the rule once, for the source it covers'
    ).toEqual([]);
  });

  it('finds the rules that exempt tests themselves', () => {
    expect([...testExemptRules]).toEqual(
      expect.arrayContaining([
        'no-provider-literal-branch',
        'no-service-singleton',
        'no-set-interval',
      ])
    );
  });

  it('reports an "off" entry for a test-exempt rule only in a test or story override', () => {
    const fixture: ProjectConfig = {
      rules: {},
      overrides: [
        { files: ['src/**/*.ts'], rules: { 'factory/exempt-rule': 'error' } },
        {
          files: ['**/*.test.ts', '**/*.test.tsx'],
          rules: { 'factory/exempt-rule': 'off', 'factory/plain-rule': 'off' },
        },
        { files: ['**/*.stories.tsx'], rules: { 'factory/exempt-rule': ['off'] } },
        { files: ['src/**/{testing,test-utils}/**'], rules: { 'factory/exempt-rule': 0 } },
        {
          files: ['**/*.test.ts', 'e2e/**'],
          rules: { 'factory/exempt-rule': 'off' },
        },
        { files: ['src/legacy/**'], rules: { 'factory/exempt-rule': 'off' } },
        {
          files: ['src/**/*.{test-helpers,test-support,test-harness}.{ts,tsx}'],
          rules: { 'factory/exempt-rule': 'off' },
        },
        { files: ['src/{app,test}.tsx'], rules: { 'factory/exempt-rule': 'off' } },
        { files: ['src/**/{fixture,mocks}/**'], rules: { 'factory/exempt-rule': 'off' } },
        { files: ['src/**/*.{test,ts}.tsx'], rules: { 'factory/exempt-rule': 'off' } },
        { files: ['src/routes/*-fixture.tsx'], rules: { 'factory/exempt-rule': 'off' } },
      ],
    };
    expect(redundantTestOverrides(fixture, new Set(['exempt-rule']))).toEqual([
      'factory/exempt-rule in the override for **/*.test.ts, **/*.test.tsx',
      'factory/exempt-rule in the override for **/*.stories.tsx',
      'factory/exempt-rule in the override for src/**/{testing,test-utils}/**',
      'factory/exempt-rule in the override for src/**/*.{test-helpers,test-support,test-harness}.{ts,tsx}',
    ]);
  });
});
