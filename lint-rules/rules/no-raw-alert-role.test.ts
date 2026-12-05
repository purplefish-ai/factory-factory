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
    at(
      'src/client/features/agents/asserted.ts',
      "const x = createElement('div', { role: <string>'alert' }, message);"
    ),
    at(
      'src/client/features/agents/spread.tsx',
      "const x = <div {...{ role: 'alert' }}>{message}</div>;"
    ),
    at(
      'src/client/features/agents/compact.tsx',
      "const x = <p role=\"alert\" className={compact ? 'sr-only' : 'text-destructive'}>{message}</p>;"
    ),
    at(
      'src/client/features/agents/responsive.tsx',
      'const x = <p role="alert" className="sr-only sm:not-sr-only">{message}</p>;'
    ),
    at(
      'src/client/features/agents/dynamic.tsx',
      'const x = <p role="alert" className={cn("sr-only", visible && "not-sr-only")}>{message}</p>;'
    ),
  ],
  accepted: [
    at(
      'src/client/features/agents/spread-callout.tsx',
      'const x = <StatusCallout tone="danger" {...{ role: \'alert\' }}>{message}</StatusCallout>;'
    ),
    at(
      'src/client/features/agents/created-callout.tsx',
      "const x = createElement(StatusCallout, { role: 'alert', tone: 'danger' }, message);"
    ),
    at(
      'src/client/features/agents/hidden-element.tsx',
      "const x = createElement('span', { role: 'alert', className: 'sr-only' }, message);"
    ),
    at(
      'src/client/features/agents/hidden-asserted.ts',
      "const x = createElement('span', { role: 'alert', className: <string>'sr-only' }, message);"
    ),
    at(
      'src/client/features/agents/hidden-branches.tsx',
      "const x = <span role=\"alert\" className={busy ? 'sr-only' : 'sr-only absolute'}>{message}</span>;"
    ),
    at('src/client/features/agents/data.ts', "const members = [{ name: 'Ops', role: 'alert' }];"),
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
