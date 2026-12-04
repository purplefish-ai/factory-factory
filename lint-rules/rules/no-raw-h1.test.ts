import { describe, expect, it } from 'vitest';
import { describeRuleFixtures, readProjectConfig } from '../testing/rule-fixtures';

const RULE = 'factory/no-raw-h1';
const overrides = readProjectConfig().overrides.filter(
  (override) => override.rules[RULE] !== undefined
);
const scopes = overrides.filter((override) => override.rules[RULE] === 'error');

describe('raw <h1> elements', () => {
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
describeRuleFixtures('no-raw-h1', {
  files: scopes.flatMap((override) => override.files),
  rejected: [
    at(
      'src/client/routes/projects/list.tsx',
      'const x = <h1 className="text-2xl font-bold">Projects</h1>;'
    ),
    at('src/client/features/reviews/state.tsx', 'const x = <h1>{title}</h1>;'),
  ],
  accepted: [
    at(
      'src/client/routes/projects/page.tsx',
      'const x = <PageShell title="Projects">{children}</PageShell>;'
    ),
    at(
      'src/client/features/agents/detail.tsx',
      'const x = <PageSectionTitle>{agent.name}</PageSectionTitle>;'
    ),
    at('src/client/features/agents/section.tsx', 'const x = <h2>Instructions</h2>;'),
    at('src/client/components/page-shell.tsx', 'const x = <h1 className={style}>{title}</h1>;'),
    at('src/client/routes/workspace-tools-fixture.tsx', 'const x = <h1>Session</h1>;'),
    at('src/client/components/text.tsx', 'const label = "<h1>";'),
    at('src/backend/report.tsx', 'const x = <h1>Report</h1>;'),
  ],
});
