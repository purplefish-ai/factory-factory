import { describe, expect, it } from 'vitest';
import { describeRuleFixtures, readProjectConfig } from '../testing/rule-fixtures';

const RULE = 'factory/no-raw-details';
const overrides = readProjectConfig().overrides.filter(
  (override) => override.rules[RULE] !== undefined
);
const scopes = overrides.filter((override) => override.rules[RULE] === 'error');

describe('raw <details> elements', () => {
  it('are rejected in src/client, outside tests and stories', () => {
    expect(overrides.map((override) => [override.files, override.rules[RULE]])).toEqual([
      [['src/client/**/*.{ts,tsx}'], 'error'],
      [['**/*.test.ts', '**/*.test.tsx'], 'off'],
      [['**/*.stories.tsx'], 'off'],
    ]);
  });
});

const at = (file: string, source: string) => ({ file, source });

// Fixture paths mirror the repository, and `files` applies the project's scope.
describeRuleFixtures('no-raw-details', {
  files: scopes.flatMap((override) => override.files),
  rejected: [
    at(
      'src/client/features/agents/raw.tsx',
      'const x = <details><summary>Raw payload</summary>{raw}</details>;'
    ),
    at(
      'src/client/components/open.tsx',
      'const x = <details open className="text-xs">{children}</details>;'
    ),
  ],
  accepted: [
    at(
      'src/client/features/agents/disclosure.tsx',
      'const x = <Disclosure summary="Raw payload">{raw}</Disclosure>;'
    ),
    at('src/client/components/named.tsx', 'const x = <Details />;'),
    at('src/client/components/text.tsx', 'const label = "<details>";'),
    at('src/backend/report.tsx', 'const x = <details>{raw}</details>;'),
  ],
});
