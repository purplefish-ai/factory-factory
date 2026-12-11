// The factory plugin, its rule files and .oxlintrc.json agree: every rule file
// is registered and tested, every registered rule is enabled somewhere, and
// every factory rule the configuration names is registered.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isRuleOff, readProjectConfig, repositoryRoot, ruleNames } from './testing/rule-fixtures';

const rulesDirectory = join(repositoryRoot, 'lint-rules/rules');
const files = readdirSync(rulesDirectory);
const ruleFiles = files
  .filter((file) => file.endsWith('.mjs'))
  .map((file) => file.slice(0, -'.mjs'.length));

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
});
