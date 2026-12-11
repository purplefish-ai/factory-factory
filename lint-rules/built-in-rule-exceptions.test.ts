// Every built-in Oxlint rule turned off in .oxlintrc.json gives its reason
// here: for every file, for the path patterns of an override, or for named
// files. A named-file exception also fails once the file no longer reports;
// see README.md. no-restricted-imports keeps its own test.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  isRuleOff,
  oxlintBinary,
  oxlintReportSchema,
  readProjectConfig,
  repositoryRoot,
} from './testing/rule-fixtures';

const reactCompiler =
  'the application does not use the React Compiler, and factory/no-render-ref-write and factory/no-state-sync-effect cover the render rules it relies on';

/** Built-in rules off in the top-level rules, for every file. */
const offEverywhere: Record<string, string> = {
  'jsx-a11y/label-has-associated-control':
    'labels name component controls such as Switch, and the Label primitive receives htmlFor through spread props; the rule recognises neither',
  'jsx-a11y/no-autofocus':
    'dialogs and inline forms focus their first field when the user opens them, which is the expected focus move rather than focus taken on page load',
  'jsx-a11y/prefer-tag-over-role':
    'it asks for <output> in place of role="status", but <output> is for form results and StatusCallout sets the role',
  'react/error-boundaries': reactCompiler,
  'react/globals': reactCompiler,
  'react/immutability': reactCompiler,
  'react/incompatible-library': reactCompiler,
  'react/preserve-manual-memoization': reactCompiler,
  'react/purity': reactCompiler,
  'react/refs': reactCompiler,
  'react/set-state-in-effect': reactCompiler,
  'react/set-state-in-render': reactCompiler,
  'react/static-components': reactCompiler,
  'react/use-memo': reactCompiler,
  'react/void-use-memo': reactCompiler,
  'typescript/no-base-to-string':
    'its findings stringify untyped provider payloads on purpose, as the last resort after JSON.stringify fails, and fetch inputs in tests; restrict-template-expressions still checks template literals',
  'typescript/no-meaningless-void-operator':
    'it flags void before calls typed void, such as synchronous act and refetch, which the repository writes to mark a result as deliberately ignored',
  'typescript/no-misused-spread':
    'spreading a string counts code points, as JSON Schema lengths do, and tests spread service objects into partial doubles',
  'unicorn/no-useless-spread':
    'copies such as for (const key of [...map.keys()]) snapshot collections that the loop changes',
};

/** The path patterns of overrides that turn built-in rules off, by name. */
const scopes = {
  'CLI and scripts': ['src/cli/**/*.ts', 'scripts/**/*.{ts,mjs}'],
  JavaScript: ['**/*.{js,jsx,mjs,cjs}'],
  'lint-rules and scripts tests': ['lint-rules/**/*.test.ts', 'scripts/**/*.test.ts'],
  stories: ['**/*.stories.tsx'],
  'tests and stories': ['**/*.test.ts', '**/*.test.tsx', '**/*.stories.tsx'],
  'tests and test support': [
    '**/*.test.ts',
    '**/*.test.tsx',
    '**/*.stories.tsx',
    'e2e/**',
    'src/**/{testing,test-utils}/**',
    'src/**/*.{test-helpers,test-support,test-harness}.{ts,tsx}',
    'src/**/*.{story-fixtures,fixture}.{ts,tsx}',
    'src/client/routes/*-fixture.tsx',
    'src/client/**/*-story.tsx',
  ],
} satisfies Record<string, string[]>;

const inferredLiteralTypes =
  'its findings in JavaScript come from inferred literal types, such as a field initialised to null';
const complexityLimits =
  'the limit is set at the worst case production code under src/ reaches, while a test or story groups its cases in one long callback';

/** Built-in rules off for the path patterns of a scope. */
const offInScope: Record<keyof typeof scopes, Record<string, string>> = {
  'CLI and scripts': {
    'no-console': 'the CLI and repository scripts write their output to the terminal',
  },
  JavaScript: {
    'typescript/no-unsafe-unary-minus': inferredLiteralTypes,
    'typescript/require-array-sort-compare': inferredLiteralTypes,
    'typescript/restrict-template-expressions': inferredLiteralTypes,
  },
  'lint-rules and scripts tests': {
    'no-template-curly-in-string':
      'fixtures quote source code and GitHub Actions expressions containing ${...}',
  },
  stories: {
    'jsx-a11y/control-has-associated-label':
      'story tables put components in cells, and the rule cannot see their text, so it reads those cells as unlabelled controls',
  },
  'tests and stories': {
    'typescript/no-non-null-assertion':
      'tests and stories assert on values they just set up, where a wrong assertion fails the test rather than a user',
  },
  'tests and test support': {
    complexity: complexityLimits,
    'max-depth': complexityLimits,
    'no-script-url': 'tests check that javascript: links are refused',
    'react/rules-of-hooks': 'test render callbacks call hooks',
    'typescript/await-thenable':
      'tests await synchronous act calls, which React types as returning void but which return a thenable',
    'typescript/no-invalid-void-type': 'deferred test helpers take void as a call type argument',
    'typescript/require-array-sort-compare': 'tests sort ids only to compare them as sets',
    'typescript/require-await':
      'async vi.fn mocks keep the asynchronous contract of what they replace',
    'typescript/unbound-method':
      'tests pass vi.fn members to expect; production interfaces declare callbacks as function properties',
  },
};

/** Built-in rules off for named files, by file. */
const reasons: Record<string, Record<string, string>> = {
  'jsx-a11y/control-has-associated-label': {
    'src/client/features/agent-authoring/slack-reaction-fields.tsx':
      'datalist options carry their visible text in the label attribute',
  },
  'jsx-a11y/heading-has-content': {
    'src/client/components/page-shell.tsx':
      'PageSectionTitle receives its heading text as children through spread props',
    'src/components/ui/popover.tsx':
      'PopoverTitle receives its heading text as children through spread props',
  },
  'jsx-a11y/interactive-supports-focus': {
    'src/client/components/tab-button.tsx':
      'the tablist moves focus between its tab buttons, which are the focusable elements',
  },
  'jsx-a11y/no-noninteractive-element-interactions': {
    'src/client/components/terminal-instance.tsx':
      'the terminal container forwards clicks and keys to the xterm instance it hosts',
    'src/client/features/workspace/workspace-pr-menu.tsx':
      'the fieldset only stops its menu events from reaching the clickable card around it',
  },
  'no-console': {
    'src/backend/services/logger.service.ts':
      'the backend logger is the one module that writes log lines to the console',
    'src/lib/debug.ts': 'the debug helper is the shared console writer for client debugging',
  },
  'typescript/prefer-optional-chain': {
    'src/hooks/use-websocket-transport.ts':
      'typeof navigator guards a global that is undeclared outside the browser; navigator?. would throw',
    'src/hooks/websocket-liveness.ts':
      'typeof document guards a global that is undeclared outside the browser; document?. would throw',
  },
  'typescript/no-useless-default-assignment': {
    'src/backend/services/workspace/resources/workspace.accessor.ts':
      'unit tests stub Prisma rows without the prs relation, so the accessor keeps its empty default',
  },
  'react/exhaustive-deps': {
    'src/client/features/chat/use-chat-state.ts':
      'handleDisconnected reads and rewrites stateRef.current, and the rule asks for stateRef.current.chatSettings as a dependency',
    'src/client/features/chat/use-chat-websocket.ts':
      'callbacks list the chat.dispatch and chat.handleDisconnected members they call; the rule asks for the chat object, which is new every render',
    'src/client/features/chat/use-transcript-scroll.ts':
      'layout effects read latest.current.initialIntent when the controller is created and initialPosition when it activates; listing them would redo both',
    'src/client/features/codex-accounts/codex-accounts-settings.tsx':
      'the unmount cleanup lists cancel.mutateAsync; the rule asks for the mutation result, which is new every render',
    'src/client/features/session-selection/use-session-launch-selection.ts':
      'reset reads latestState, a ref declared after the callback; listing it would read the binding before its declaration',
    'src/client/features/subagents/subagent-transcript-view.tsx':
      'the change subscription and load-older callback list query.refetch and query.fetchNextPage; the rule asks for the query result',
    'src/client/features/subagents/use-live-subagent-selection.ts':
      'refetch lists query.refetch; the rule asks for the list query result, which is new every render',
    'src/client/features/voice/use-voice-playback.ts':
      'the cleanup stops the audio sources and context that are live at unmount, so it must read the refs then',
    'src/client/features/workspace/use-diff-scroll.ts':
      'the controller restores latest.current.scrollState once when it attaches; listing it would re-attach on every scroll',
    'src/client/features/workspace/use-persistent-scroll.ts':
      'callers pass restoreDeps, which the restore effect spreads into its dependency array',
    'src/client/routes/projects/workspaces/workspace-detail-view.tsx':
      'callbacks list the header and session tab handlers they call; the rule asks for the prop objects, which are new every render',
  },
  'react/no-children-prop': {
    'src/test-utils/agent-management-ui.integration.test.ts':
      'a .ts module without JSX passes children to a provider whose props type requires them',
  },
};

const isPathPattern = (file: string) => /[*{]/.test(file);

const directory = realpathSync(mkdtempSync(join(tmpdir(), 'ff-oxlint-built-in-exceptions-')));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const config = readProjectConfig();

/** The built-in rules a rules object turns off. */
const builtInOff = (rules: Record<string, unknown>) =>
  Object.entries(rules)
    .filter(
      ([rule, setting]) =>
        isRuleOff(setting) && !rule.startsWith('factory/') && rule !== 'no-restricted-imports'
    )
    .map(([rule]) => rule)
    .sort();

const sortedKeys = (record: Record<string, Record<string, string>>) =>
  Object.fromEntries(
    Object.entries(record).map(([key, values]) => [key, Object.keys(values).sort()])
  );

function configuredExceptions() {
  const exceptions: Record<string, string[]> = {};
  for (const override of config.overrides) {
    for (const rule of builtInOff(override.rules)) {
      const files = override.files.filter((file) => !isPathPattern(file));
      if (files.length > 0) {
        exceptions[rule] = [...(exceptions[rule] ?? []), ...files].sort();
      }
    }
  }
  return exceptions;
}

/** Built-in rules off for path patterns, by scope name, or by the patterns when no scope lists them. */
function configuredScopes() {
  const offByScope: Record<string, string[]> = {};
  for (const override of config.overrides) {
    const patterns = override.files.filter(isPathPattern);
    const rules = builtInOff(override.rules);
    if (patterns.length === 0 || rules.length === 0) {
      continue;
    }
    const scope =
      Object.entries(scopes).find(
        ([, scopePatterns]) => JSON.stringify(scopePatterns) === JSON.stringify(patterns)
      )?.[0] ?? patterns.join(', ');
    offByScope[scope] = [...new Set([...(offByScope[scope] ?? []), ...rules])].sort();
  }
  return offByScope;
}

describe('built-in rules turned off', () => {
  it('gives every rule off for every file a reason', () => {
    expect(
      builtInOff(config.rules),
      'Each built-in rule set to "off" in the top-level rules of .oxlintrc.json needs its reason in offEverywhere in lint-rules/built-in-rule-exceptions.test.ts; remove the reason when the rule is turned back on'
    ).toEqual(Object.keys(offEverywhere).sort());
  });

  it('gives every rule off for path patterns a reason', () => {
    expect(
      configuredScopes(),
      'Each built-in rule set to "off" in an override with path patterns needs its reason under that override\'s scope in offInScope in lint-rules/built-in-rule-exceptions.test.ts (add the patterns to scopes if no scope lists them); remove the reason when the override no longer turns the rule off'
    ).toEqual(sortedKeys(offInScope));
  });

  it('gives reasons that say why', () => {
    const all = [
      ...Object.values(offEverywhere),
      ...Object.values(offInScope).flatMap((rules) => Object.values(rules)),
    ];
    for (const reason of all) {
      expect(reason.length).toBeGreaterThan(20);
    }
  });
});

describe('built-in rule exceptions', () => {
  it('gives every named-file exception a reason', () => {
    expect(
      configuredExceptions(),
      'Each built-in rule set to "off" for a named file in .oxlintrc.json needs that file and its reason in reasons in lint-rules/built-in-rule-exceptions.test.ts'
    ).toEqual(sortedKeys(reasons));
    for (const files of Object.values(reasons)) {
      for (const reason of Object.values(files)) {
        expect(reason.length).toBeGreaterThan(20);
      }
    }
  });

  const cases = Object.entries(reasons).flatMap(([rule, files]) =>
    Object.keys(files).map((file) => [rule, file] as const)
  );
  let reported: { filename: string; code: string }[] = [];
  // One type-aware Oxlint run lints every excepted file with every excepted rule
  // on. It can take longer than a test's default timeout on a loaded runner, so
  // it runs once here with its own limit.
  beforeAll(() => {
    const config = join(directory, 'excepted-rules.json');
    writeFileSync(
      config,
      JSON.stringify({
        plugins: ['typescript', 'react', 'jsx-a11y'],
        categories: { correctness: 'off' },
        rules: Object.fromEntries(Object.keys(reasons).map((rule) => [rule, 'error'])),
        options: { typeAware: true },
      })
    );
    const files = [...new Set(cases.map(([, file]) => file))];
    // spawnSync blocks Vitest's timers, so the child needs its own limit.
    const result = spawnSync(oxlintBinary, ['--config', config, '--format', 'json', ...files], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      timeout: 100_000,
    });
    if (result.error) {
      throw new Error(`Oxlint did not finish: ${result.error.message}`);
    }
    reported = oxlintReportSchema.parse(JSON.parse(result.stdout)).diagnostics;
  }, 120_000);

  it.each(cases)('%s: %s still reports', (rule, file) => {
    const ruleName = rule.slice(rule.indexOf('/') + 1);
    expect(
      reported.some(({ filename, code }) => filename === file && code.endsWith(`(${ruleName})`))
    ).toBe(true);
  });
});
