// Oxlint's built-in no-restricted-imports keeps card header parts out of the
// settings feature; see README.md.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  oxlintBinary,
  oxlintReportSchema,
  readProjectConfig,
  repositoryRoot,
} from './testing/rule-fixtures';

const directory = realpathSync(mkdtempSync(join(tmpdir(), 'ff-oxlint-restricted-imports-')));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe('settings section card exceptions', () => {
  const projectConfig = readProjectConfig();
  const exceptedFiles = projectConfig.overrides
    .filter(
      (override) =>
        override.rules['no-restricted-imports'] === 'off' &&
        override.files.every((file) => file.startsWith('src/client/features/settings/'))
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
  const override = readProjectConfig().overrides.find((candidate) =>
    candidate.files.includes('src/client/features/settings/**/*.tsx')
  );
  const restriction = override?.rules['no-restricted-imports'];
  const fixtures = {
    rejected: "import { CardHeader, CardTitle } from '@/components/ui/card';",
    accepted: "import { Card, CardContent } from '@/components/ui/card';",
  };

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
    const ruleDirectory = mkdtempSync(join(directory, 'card-'));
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
    const diagnostics = oxlintReportSchema.parse(JSON.parse(result.stdout)).diagnostics;
    expect(diagnostics.map(({ filename, code }) => [filename, code])).toEqual([
      ['rejected.tsx', 'eslint(no-restricted-imports)'],
      ['rejected.tsx', 'eslint(no-restricted-imports)'],
    ]);
  });
});
