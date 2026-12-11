import { describe, expect, it } from 'vitest';
import { describeRuleFixtures, readProjectConfig } from '../testing/rule-fixtures';

const RULE = 'factory/no-set-interval';
const scopes = readProjectConfig().overrides.filter(
  (override) => override.rules[RULE] !== undefined
);

describe('setInterval', () => {
  it('is rejected under src/backend only', () => {
    expect(scopes.map((override) => [override.files, override.rules[RULE]])).toEqual([
      [['src/backend/**/*.ts'], 'error'],
    ]);
  });
});

const backend = (name: string, source: string) => ({
  file: `src/backend/services/example/${name}.ts`,
  source,
});

// Fixture paths mirror the repository, and `files` applies the project's scope.
describeRuleFixtures('no-set-interval', {
  files: scopes.flatMap((override) => override.files),
  rejected: [
    backend('call', 'const timer = setInterval(() => poll(), 60_000);'),
    backend('value', 'schedule(setInterval);'),
    backend('global-this', 'globalThis.setInterval(() => poll(), 1000);'),
    backend('global', 'global.setInterval(() => poll(), 1000);'),
    backend('window', 'window.setInterval(() => poll(), 1000);'),
    backend('destructured', 'const { setInterval: every } = globalThis;'),
    backend('namespace', "import * as timers from 'node:timers';\ntimers.setInterval(tick, 1000);"),
    backend('default-import', "import timers from 'timers';\ntimers.setInterval(tick, 1000);"),
    backend('computed', 'globalThis["setInterval"](() => poll(), 1000);'),
    backend('shorthand', 'install({ setInterval });'),
    backend('node-timers', "import { setInterval } from 'node:timers';"),
    backend('timers-alias', "import { setInterval as every } from 'timers';"),
    backend('timers-promises', "import { setInterval } from 'node:timers/promises';"),
    backend(
      'orchestration',
      'export class Poller {\n  start() {\n    this.timer = setInterval(() => this.poll(), 5000);\n  }\n}'
    ),
  ],
  accepted: [
    backend('timeout', 'const timer = setTimeout(() => poll(), 1000);'),
    backend('clear', 'clearInterval(timer);'),
    backend('method', 'scheduler.setInterval(() => poll(), 1000);'),
    backend('key', 'const clock = { setInterval: fakeSetInterval };'),
    backend('type', 'let timer: ReturnType<typeof setInterval> | null = null;'),
    backend(
      'local',
      'function run(setInterval: (tick: () => void) => void) { setInterval(tick); }'
    ),
    backend('local-const', 'const setInterval = fakeTimer;\nsetInterval(tick);'),
    backend('type-import', "import type { setInterval } from 'node:timers';"),
    backend('type-specifier', "import { type setInterval } from 'node:timers';"),
    backend('other-module', "import { setImmediate } from 'node:timers/promises';"),
    // The job runner owns pacing.
    {
      file: 'src/backend/services/job-runner.service.ts',
      source: 'setInterval(tick, 1000);',
    },
    // Tests and test support are exempt.
    backend('poller.test', 'vi.advanceTimersByTime(1000); setInterval(tick, 10);'),
    { file: 'src/backend/testing/clock.ts', source: 'setInterval(tick, 10);' },
    backend('poller.test-support', 'setInterval(tick, 10);'),
    // Outside src/backend.
    { file: 'src/client/lib/clock.ts', source: 'setInterval(tick, 1000);' },
  ],
});
