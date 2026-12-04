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
    'const x = <div className={cn("text-sm", open && "prose-sm")} />;',
    'const className = "dark:prose-invert";',
    'const PROSE_CLASS_NAME = "max-w-none prose-headings:mt-0";',
    'const styles = { bodyClassName: `${base} prose` };',
    'const variants = cva("prose", { variants: {} });',
    'const x = <div className={cx("prose-sm", muted && "text-muted-foreground")} />;',
    'const card = tv({ base: "prose dark:prose-invert" });',
  ],
  accepted: [
    'const x = <MarkdownRenderer content={body} variant="compact" />;',
    'const x = <div className="not-prose w-96 rounded-xl">{children}</div>;',
    'const node = container.querySelector(".prose");',
    'const className = "proseless prosemirror-editor";',
    // The English word in copy and labels is not a class.
    'const message = "Keep this prose short.";',
    'const x = <p aria-label="Plain prose">{"Readable prose"}</p>;',
    'toast.info("Rewrote the prose");',
    // Known gaps: a class string under a name that does not say "class", or
    // returned from a callback rather than passed to a class helper.
    'const surface = "prose prose-sm";',
    'const styles = variants.map((variant) => `prose-${variant}`);',
  ],
});
