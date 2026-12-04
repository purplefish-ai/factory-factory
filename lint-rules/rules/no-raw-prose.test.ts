import { describe, expect, it } from 'vitest';
import { describeRuleFixtures, readProjectConfig } from '../testing/rule-fixtures';

const RULE = 'factory/no-raw-prose';
const overrides = readProjectConfig().overrides.filter(
  (override) => override.rules[RULE] !== undefined
);

describe('hand-written typography classes', () => {
  it('are rejected in client code outside the markdown feature, tests and stories', () => {
    expect(overrides.map((override) => [override.files, override.rules[RULE]])).toEqual([
      [['src/client/**/*.{ts,tsx}', 'src/components/**/*.{ts,tsx}'], 'error'],
      [['src/client/features/markdown/**'], 'off'],
      [['**/*.test.ts', '**/*.test.tsx'], 'off'],
      [['**/*.stories.tsx'], 'off'],
    ]);
  });
});

describeRuleFixtures('no-raw-prose', {
  rejected: [
    'const x = <div className="prose prose-sm dark:prose-invert max-w-none">{children}</div>;',
    'const c = cn("text-sm", "prose-sm");',
    'const c = "dark:prose-invert";',
    'const c = "max-w-none prose-headings:mt-0";',
    'const c = `${base} prose`;',
  ],
  accepted: [
    'const x = <MarkdownRenderer content={body} variant="compact" />;',
    'const x = <div className="not-prose w-96 rounded-xl">{children}</div>;',
    'const node = container.querySelector(".prose");',
    'const c = "proseless prosemirror-editor";',
  ],
});
