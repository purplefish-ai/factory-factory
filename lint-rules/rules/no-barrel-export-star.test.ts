import { describe, expect, it } from 'vitest';
import { describeRuleFixtures, readProjectConfig } from '../testing/rule-fixtures';

const RULE = 'factory/no-barrel-export-star';
const overrides = readProjectConfig().overrides.filter(
  (override) => override.rules[RULE] !== undefined
);
const scopes = overrides.filter((override) => override.rules[RULE] === 'error');

describe('export * in barrels', () => {
  it('is rejected in client feature barrels only', () => {
    expect(overrides.map((override) => [override.files, override.rules[RULE]])).toEqual([
      [['src/client/features/*/index.ts', 'src/client/features/*/index.tsx'], 'error'],
    ]);
  });
});

const at = (file: string, source: string) => ({ file, source });

// Fixture paths mirror the repository, and `files` applies the project's scope.
describeRuleFixtures('no-barrel-export-star', {
  files: scopes.flatMap((override) => override.files),
  rejected: [
    at('src/client/features/workspace/index.ts', "export * from './run-script-button';"),
    at('src/client/features/subagents/index.tsx', "export * as types from './types';"),
  ],
  accepted: [
    at(
      'src/client/features/kanban/index.ts',
      "export { RunScriptButton } from './run-script-button';"
    ),
    at(
      'src/client/features/subagents/index.ts',
      "export type { SubagentSelection } from './types';"
    ),
    at('src/client/features/chat/agent-activity/index.ts', "export * from './agent-activity';"),
    at('src/client/features/workspace/internal.ts', "export * from './run-script-button';"),
    at('src/backend/services/session/index.ts', "export * from './service';"),
  ],
});
