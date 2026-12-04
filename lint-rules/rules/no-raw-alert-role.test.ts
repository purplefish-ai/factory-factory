import { describe, expect, it } from 'vitest';
import { describeRuleFixtures, readProjectConfig } from '../testing/rule-fixtures';

const RULE = 'factory/no-raw-alert-role';
const overrides = readProjectConfig().overrides.filter(
  (override) => override.rules[RULE] !== undefined
);
const scopes = overrides.filter((override) => override.rules[RULE] === 'error');

describe('raw role="alert" elements', () => {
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
describeRuleFixtures('no-raw-alert-role', {
  files: scopes.flatMap((override) => override.files),
  rejected: [
    at(
      'src/client/features/workspace/tree.tsx',
      'const x = <div role="alert" className="text-destructive">{error.message}</div>;'
    ),
    at('src/client/routes/page.tsx', 'const x = <p role="alert">Not found</p>;'),
    at(
      'src/client/features/search/dialog.tsx',
      'const x = <DialogDescription role="alert">Failed</DialogDescription>;'
    ),
    at(
      'src/client/features/agents/notice.tsx',
      'const x = <div role={failed ? "alert" : "status"}>{message}</div>;'
    ),
    at(
      'src/client/features/agents/element.tsx',
      "const x = createElement('div', { role: 'alert' }, message);"
    ),
  ],
  accepted: [
    at(
      'src/client/features/workspace/folder.tsx',
      'const x = <StatusCallout role="alert" tone="danger">{error.message}</StatusCallout>;'
    ),
    at(
      'src/client/layouts/app-shell/header.tsx',
      'const x = <span role="alert" className="sr-only">{announcement}</span>;'
    ),
    at('src/client/features/agents/live.tsx', 'const x = <div role="status">Saved</div>;'),
    at('src/client/components/field-error.tsx', 'const x = <p role="alert">{children}</p>;'),
    at('src/backend/report.tsx', 'const x = <div role="alert">Report</div>;'),
  ],
});
