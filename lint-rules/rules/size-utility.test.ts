import { describe, expect, it } from 'vitest';
import { describeRuleFixtures, readProjectConfig } from '../testing/rule-fixtures';

const RULE = 'factory/size-utility';
const overrides = readProjectConfig().overrides.filter(
  (override) => override.rules[RULE] !== undefined
);

describe('equal height and width pairs', () => {
  it('are rejected in client code, outside tests', () => {
    expect(overrides.map((override) => [override.files, override.rules[RULE]])).toEqual([
      [['src/client/**/*.{ts,tsx}', 'src/components/**/*.{ts,tsx}'], 'error'],
      [['**/*.test.ts', '**/*.test.tsx'], 'off'],
    ]);
  });
});

describeRuleFixtures('size-utility', {
  rejected: [
    'const x = <PlayIcon className="h-4 w-4 shrink-0" />;',
    'const x = <span className="w-3.5 h-3.5 rounded-full" />;',
    // Pairs need not be adjacent, and keep their variant.
    'const x = <XIcon className="h-3 shrink-0 text-muted-foreground w-3" />;',
    'const c = cn("size-3 md:h-3.5 md:w-3.5", className);',
    'const c = "[&_svg]:h-5 [&_svg]:w-5";',
    'const c = "h-px w-px";',
    'const c = "h-[18px] w-[18px]";',
    'const c = `${base} h-6 w-6`;',
    // The important modifier, leading or trailing.
    'const c = "!h-4 !w-4";',
    'const c = "md:h-4! md:w-4!";',
  ],
  accepted: [
    'const x = <PlayIcon className="size-4 shrink-0" />;',
    'const x = <div className="h-full w-full" />;',
    'const x = <div className="h-screen w-screen" />;',
    'const x = <div className="h-3 w-4" />;',
    // Different variants size different states.
    'const c = "h-4 md:w-4";',
    'const c = "!h-4 w-4";',
    'const c = "w-px h-full";',
    'const c = "[&_svg:not([class*=\'size-\'])]:size-4";',
  ],
});
