import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { describeRuleFixtures, repositoryRoot } from '../testing/rule-fixtures';

describeRuleFixtures('no-raw-palette-classes', {
  rejected: [
    'const className = "flex bg-red-500";',
    'export const chip = <span className="dark:text-emerald-300" />;',
    'const className = `${base} hover:border-sky-500/40`;',
    'const progress = "[&>div]:bg-zinc-900";',
    'const glow = "text-shadow-red-500";',
    'const className = "dark:text-red-500";',
    'const className = "p-2 !bg-red-500";',
    'const glow = "inset-ring-amber-400/50";',
    // Bracketed color literals bypass the theme just as palette classes do.
    'const className = "relative rounded-md bg-[#18181b]";',
    'const className = "dark:text-[rgb(24_24_27)]";',
    'const className = "border-[oklch(0.5_0.1_200)]";',
    'const className = "hover:fill-[hsl(220,14%,71%)]";',
    'const className = "bg-[color-mix(in_srgb,red_50%,blue)]";',
    'const className = "bg-[red]";',
    'const className = "text-[RebeccaPurple]";',
  ],
  accepted: [
    'const className = "bg-success/10 text-attention border-destructive/30";',
    'const className = "bg-black/60 text-white";',
    'const className = "bg-background top-[var(--overlay-dialog-top,50%)] w-[calc(100%-2rem)]";',
    'const className = "max-h-[var(--radix-popover-content-available-height)] bg-[var(--shell)]";',
    'const hash = "#18181b";',
    // Brackets that read a theme variable, and non-color keywords.
    'const className = "bg-[hsl(var(--primary))] bg-[color-mix(in_oklab,var(--info)_20%,transparent)]";',
    'const className = "bg-[transparent] text-[currentColor] border-[inherit] bg-[white]";',
    // Bracketed words that are not colors, and custom tokens in capitals.
    'const className = "text-[small] border-[solid] decoration-[wavy] bg-RED-500";',
    'const pattern = /text-red-500/;',
    'const id = "my-text-red-500-id";',
    'const url = "/api/text-red-500";',
    'const selector = "a.text-red-500";',
  ],
});

// Whether each listed file still needs its exception is checked with the rule
// itself in ../exceptions.test.ts.
describe('raw palette class exceptions', () => {
  const exceptions = Object.entries(
    z
      .record(z.string(), z.string().min(1))
      .parse(
        JSON.parse(
          readFileSync(
            join(repositoryRoot, 'lint-rules/rules/no-raw-palette-classes.exceptions.json'),
            'utf8'
          )
        )
      )
  );

  it('keeps the allowlist small, with a reason for every file', () => {
    expect(exceptions.length).toBeGreaterThan(0);
    expect(exceptions.length).toBeLessThanOrEqual(8);
    for (const [, reason] of exceptions) {
      expect(reason.length).toBeGreaterThan(20);
    }
  });
});
