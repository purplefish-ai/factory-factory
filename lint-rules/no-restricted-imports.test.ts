// Oxlint's built-in no-restricted-imports keeps card header parts out of the
// settings feature (README.md) and removed or replaced packages out of the
// application (docs/shadcn.md, docs/dependency-security.md).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  oxlintBinary,
  oxlintReportSchema,
  readProjectConfig,
  repositoryRoot,
} from './testing/rule-fixtures';

const directory = realpathSync(mkdtempSync(join(tmpdir(), 'ff-oxlint-restricted-imports-')));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const restrictionSchema = z.tuple([
  z.literal('error'),
  z.object({
    paths: z.array(
      z.object({ name: z.string(), importNames: z.array(z.string()).optional() }).loose()
    ),
    patterns: z.array(z.object({ group: z.array(z.string()) }).loose()).optional(),
  }),
]);

const projectConfig = readProjectConfig();
const overridesWithRestriction = projectConfig.overrides.filter(
  (override) => override.rules['no-restricted-imports'] !== undefined
);
const pathNames = (restriction: unknown) =>
  restrictionSchema
    .parse(restriction)[1]
    .paths.map(({ name, importNames }) =>
      importNames ? `${name}:${importNames.join(',')}` : name
    );

/** Lints each fixture with only `restriction`, returning the files it reported. */
function lintWith(restriction: unknown, fixtures: Record<string, string>) {
  const ruleDirectory = mkdtempSync(join(directory, 'rule-'));
  const ruleConfig = join(ruleDirectory, '.oxlintrc.json');
  writeFileSync(
    ruleConfig,
    JSON.stringify({
      categories: { correctness: 'off' },
      plugins: [],
      rules: { 'no-restricted-imports': restriction },
    })
  );
  const files = Object.entries(fixtures).map(([name, source]) => {
    const file = join(ruleDirectory, `${name}.tsx`);
    writeFileSync(file, source);
    return file;
  });
  const result = spawnSync(oxlintBinary, ['--config', ruleConfig, '--format', 'json', ...files], {
    cwd: ruleDirectory,
    encoding: 'utf8',
  });
  return oxlintReportSchema
    .parse(JSON.parse(result.stdout))
    .diagnostics.map(({ filename, code }) => [filename, code]);
}

describe('settings section card exceptions', () => {
  const exceptedFiles = overridesWithRestriction
    .filter(
      (override) =>
        override.files.every((file) => file.startsWith('src/client/features/settings/')) &&
        !pathNames(override.rules['no-restricted-imports']).some((name) =>
          name.startsWith('@/components/ui/card')
        )
    )
    .flatMap((override) => override.files);

  it('lets only the stat tiles build card headers', () => {
    expect(exceptedFiles).toEqual(['src/client/features/settings/stat-card.tsx']);
  });

  it.each(exceptedFiles)('%s still needs its exception', (file) => {
    expect(readFileSync(join(repositoryRoot, file), 'utf8')).toMatch(
      /\b(?:CardHeader|CardTitle|CardDescription|CardAction)\b[^;]*from '@\/components\/ui\/card'/
    );
  });
});

describe('settings section card restriction', () => {
  const override = projectConfig.overrides.find((candidate) =>
    candidate.files.includes('src/client/features/settings/**/*.tsx')
  );
  const restriction = override?.rules['no-restricted-imports'];

  it('covers the cards of other features that the settings page composes', () => {
    expect(override?.files).toEqual(
      expect.arrayContaining([
        'src/client/features/codex-accounts/codex-accounts-settings.tsx',
        'src/client/features/slack/slack-settings.tsx',
      ])
    );
  });

  it('rejects card header parts and allows the card body with the project options', () => {
    expect(restriction).toBeDefined();
    expect(
      lintWith(restriction, {
        rejected: "import { CardHeader, CardTitle } from '@/components/ui/card';",
        accepted: "import { Card, CardContent } from '@/components/ui/card';",
      })
    ).toEqual([
      ['rejected.tsx', 'eslint(no-restricted-imports)'],
      ['rejected.tsx', 'eslint(no-restricted-imports)'],
    ]);
  });
});

describe('package restrictions', () => {
  const shared = restrictionSchema.parse(projectConfig.rules['no-restricted-imports'])[1];
  const toaster = 'sonner:Toaster';

  it('rejects removed and replaced packages, and sonner Toaster outside its wrapper', () => {
    expect(
      lintWith(projectConfig.rules['no-restricted-imports'], {
        umbrella: "import { Dialog } from 'radix-ui';",
        label: "import * as LabelPrimitive from '@radix-ui/react-label';",
        separator: "import * as SeparatorPrimitive from '@radix-ui/react-separator';",
        toggle: "import * as TogglePrimitive from '@radix-ui/react-toggle';",
        progress: "import * as ProgressPrimitive from '@radix-ui/react-progress';",
        slider: "import * as SliderPrimitive from '@radix-ui/react-slider';",
        markdown: "import ReactMarkdown from 'react-markdown';",
        toaster: "import { Toaster } from 'sonner';",
        dialog: "import * as DialogPrimitive from '@radix-ui/react-dialog';",
        toast: "import { toast } from 'sonner';",
        wrapper: "import { Toaster } from '@/components/ui/sonner';",
      }).toSorted()
    ).toEqual(
      ['label', 'markdown', 'progress', 'separator', 'slider', 'toaster', 'toggle', 'umbrella'].map(
        (name) => [`${name}.tsx`, 'eslint(no-restricted-imports)']
      )
    );
  });

  // An override's options replace the top-level ones, so each repeats them.
  it.each(overridesWithRestriction.map((override) => [override.files.join(', '), override]))(
    'keeps them in the override for %s',
    (_files, override) => {
      const restriction = restrictionSchema.parse(override.rules['no-restricted-imports'])[1];
      const expectedPaths = override.files.includes('src/components/ui/sonner.tsx')
        ? shared.paths.filter(({ name }) => name !== 'sonner')
        : shared.paths;
      expect(restriction.paths).toEqual(expect.arrayContaining(expectedPaths));
      expect(restriction.patterns).toEqual(shared.patterns);
    }
  );

  it('lets only the sonner wrapper import Toaster from sonner', () => {
    expect(
      overridesWithRestriction
        .filter((override) => !pathNames(override.rules['no-restricted-imports']).includes(toaster))
        .map((override) => override.files)
    ).toEqual([['src/components/ui/sonner.tsx']]);
    expect(readFileSync(join(repositoryRoot, 'src/components/ui/sonner.tsx'), 'utf8')).toMatch(
      /\bToaster as Sonner\b[^;]*from 'sonner'/
    );
  });
});
