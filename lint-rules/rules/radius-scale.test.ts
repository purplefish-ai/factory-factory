import { describe, expect, it } from 'vitest';
import { describeRuleFixtures, readProjectConfig } from '../testing/rule-fixtures';

const RULE = 'factory/radius-scale';
const overrides = readProjectConfig().overrides.filter(
  (override) => override.rules[RULE] !== undefined
);

describe('bare radius classes', () => {
  it('are rejected in client code, outside tests', () => {
    expect(overrides.map((override) => [override.files, override.rules[RULE]])).toEqual([
      [['src/client/**/*.{ts,tsx}', 'src/components/**/*.{ts,tsx}'], 'error'],
      [['**/*.test.ts', '**/*.test.tsx'], 'off'],
    ]);
  });
});

describeRuleFixtures('radius-scale', {
  rejected: [
    'const x = <div className="rounded border p-2" />;',
    'const x = <code className="bg-muted px-1 rounded">x</code>;',
    'const c = cn("flex", "rounded");',
    'const c = "hover:rounded";',
    'const c = "!rounded";',
    'const c = "rounded!";',
    'const c = "rounded-t border-b";',
    'const c = "rounded-bl";',
    'const c = `${base} rounded`;',
  ],
  accepted: [
    'const x = <div className="rounded-md border p-2" />;',
    'const c = "rounded-sm rounded-lg rounded-full rounded-none";',
    'const c = "rounded-t-md rounded-bl-lg rounded-[inherit]";',
    'const c = "md:rounded-lg";',
    // `rounded` inside a longer token is not a bare radius class.
    'const c = "roundedness";',
    'const c = "data-rounded";',
    // Quoted text inside an arbitrary value is not a class.
    'const c = "before:content-[\'rounded\']";',
  ],
});
