// Built-in Oxlint rules turned off for named files in .oxlintrc.json. Each
// exception gives its reason here and fails once the file no longer reports;
// see README.md. no-restricted-imports keeps its own test.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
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
  let reported: { filename: string; code: string }[] | undefined;
  // One Oxlint run lints every excepted file with every excepted rule on.
  function reportedDiagnostics() {
    if (!reported) {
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
      const result = spawnSync(oxlintBinary, ['--config', config, '--format', 'json', ...files], {
        cwd: repositoryRoot,
        encoding: 'utf8',
      });
      reported = oxlintReportSchema.parse(JSON.parse(result.stdout)).diagnostics;
    }
    return reported;
  }

  it.each(cases)('%s: %s still reports', (rule, file) => {
    const ruleName = rule.slice(rule.indexOf('/') + 1);
    expect(
      reportedDiagnostics().some(
        ({ filename, code }) => filename === file && code.endsWith(`(${ruleName})`)
      )
    ).toBe(true);
  });
});
