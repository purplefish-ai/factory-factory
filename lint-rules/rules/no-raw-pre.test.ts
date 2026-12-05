import { describe, expect, it } from 'vitest';
import { describeRuleFixtures, readProjectConfig } from '../testing/rule-fixtures';

const RULE = 'factory/no-raw-pre';
const overrides = readProjectConfig().overrides.filter(
  (override) => override.rules[RULE] !== undefined
);
const scopes = overrides.filter((override) => override.rules[RULE] === 'error');

describe('raw <pre> elements', () => {
  it('are rejected in the chat activity renderers only, outside tests and stories', () => {
    expect(overrides.map((override) => [override.files, override.rules[RULE]])).toEqual([
      [['src/client/features/chat/agent-activity/**/*.{ts,tsx}'], 'error'],
      [['**/*.test.ts', '**/*.test.tsx'], 'off'],
      [['**/*.stories.tsx'], 'off'],
    ]);
  });
});

const at = (file: string, source: string) => ({ file, source });

// Fixture paths mirror the repository, and `files` applies the project's scope.
describeRuleFixtures('no-raw-pre', {
  files: scopes.flatMap((override) => override.files),
  rejected: [
    at(
      'src/client/features/chat/agent-activity/tool-renderers/raw.tsx',
      'const x = <pre className="max-h-40 overflow-y-auto rounded-md bg-muted">{raw}</pre>;'
    ),
    at(
      'src/client/features/chat/agent-activity/message-renderers/json.tsx',
      'const x = <pre>{JSON.stringify(input, null, 2)}</pre>;'
    ),
  ],
  accepted: [
    at(
      'src/client/features/chat/agent-activity/tool-renderers/block.tsx',
      'const x = <OutputBlock maxHeight="md">{raw}</OutputBlock>;'
    ),
    at('src/client/features/chat/agent-activity/tool-renderers/named.tsx', 'const x = <Pre />;'),
    // Code viewers, diff lines and log panels elsewhere keep their own <pre>.
    at('src/client/features/workspace/file-code.tsx', 'const x = <pre>{code}</pre>;'),
  ],
});
