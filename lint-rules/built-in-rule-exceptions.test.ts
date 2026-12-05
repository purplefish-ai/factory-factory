// Built-in Oxlint rules turned off for named files in .oxlintrc.json. Each
// exception gives its reason here and fails once the file no longer reports;
// see README.md. no-restricted-imports keeps its own test.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  oxlintBinary,
  oxlintReportSchema,
  readProjectConfig,
  repositoryRoot,
} from './testing/rule-fixtures';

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

function configuredExceptions() {
  const exceptions: Record<string, string[]> = {};
  for (const override of readProjectConfig().overrides) {
    for (const [rule, setting] of Object.entries(override.rules)) {
      if (setting !== 'off' || rule.startsWith('factory/') || rule === 'no-restricted-imports') {
        continue;
      }
      const files = override.files.filter((file) => !isPathPattern(file));
      if (files.length > 0) {
        exceptions[rule] = [...(exceptions[rule] ?? []), ...files].sort();
      }
    }
  }
  return exceptions;
}

describe('built-in rule exceptions', () => {
  it('gives every named-file exception a reason', () => {
    const listed = Object.fromEntries(
      Object.entries(reasons).map(([rule, files]) => [rule, Object.keys(files).sort()])
    );
    expect(configuredExceptions()).toEqual(listed);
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
