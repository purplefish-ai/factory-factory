import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { collectUsage } from './unused-code-usage';

function scan(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'ff-usage-'));
  try {
    const config = { compilerOptions: { noLib: true, types: [], paths: { '@/*': ['./src/*'] } } };
    writeFileSync(join(root, 'tsconfig.json'), JSON.stringify(config));
    for (const [file, contents] of Object.entries(files)) {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, contents);
    }
    return collectUsage(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it('groups value references by their consumers through aliases and barrels', () => {
  const findings = scan({
    'src/lib.ts': `export function testTarget() {}
      export const storyTarget = () => {};
      export function shared() {}
      export function usedLocally() {}
      usedLocally();
      export function wired() {}`,
    'src/index.ts':
      "export {testTarget as renamed, storyTarget, shared, usedLocally, wired} from './lib';",
    'src/lib.test.ts': `import { renamed as call, shared, usedLocally, wired } from '@/index';
      call(); shared(); usedLocally(); wired();`,
    'src/lib.stories.tsx': "import * as all from './index'; all.storyTarget(); all.shared();",
    'src/runtime.ts': `import { wired, type renamed } from './index';
      export const callbacks = { wired };
      type Signature = typeof renamed;`,
    'src/testing/helper.ts': 'export function fixture() {}',
    'src/helper.test.ts': "import {fixture} from './testing/helper'; fixture();",
  });
  expect(findings).toEqual([
    {
      kind: 'export',
      name: 'testTarget',
      definition: 'src/lib.ts:1',
      usage: 'test-only',
      references: ['src/lib.test.ts:2'],
    },
    {
      kind: 'export',
      name: 'storyTarget',
      definition: 'src/lib.ts:2',
      usage: 'story-only',
      references: ['src/lib.stories.tsx:1'],
    },
    {
      kind: 'export',
      name: 'shared',
      definition: 'src/lib.ts:3',
      usage: 'tests-and-stories',
      references: ['src/lib.stories.tsx:1', 'src/lib.test.ts:2'],
    },
  ]);
});

it('distinguishes export bindings from executed default exports and unwraps typed functions', () => {
  const findings = scan({
    'src/actions.ts': `function action() {}
      export default action;
      export const wrapped = ((() => {}) as () => void) satisfies () => void;
      export const other = (function () {});`,
    'src/wired.ts': `export function start() {}
      export default start();`,
    'src/actions.test.ts': `import execute, { wrapped, other } from './actions';
      import { start } from './wired';
      execute(); wrapped(); other(); start();`,
  });
  expect(findings.map(({ definition }) => definition)).toEqual([
    'src/actions.ts:1',
    'src/actions.ts:3',
    'src/actions.ts:4',
  ]);
});

it('distinguishes public service methods by owner and counts references beyond direct calls', () => {
  const findings = scan({
    'src/backend/services/feature.ts': `class Feature {
      public run() {}
      unused() {}
      static show() {}
      private hidden() {}
      protected internal() {}
      #secret() {}
      wired() {}
      local() { this.wired(); }
    }
    export const feature = new Feature();
    feature.local();
    export { Feature };
    export class Other { run() {} }`,
    'src/feature.test.ts':
      "import {feature} from './backend/services/feature'; feature.run(); feature.wired();",
    'src/feature.stories.tsx':
      "import {Feature} from './backend/services/feature'; Feature.show();",
    'src/main.ts':
      "import {Other} from './backend/services/feature'; const {run} = new Other(); run();",
  });
  expect(findings).toEqual([
    {
      kind: 'method',
      name: 'Feature.run',
      definition: 'src/backend/services/feature.ts:2',
      usage: 'test-only',
      references: ['src/feature.test.ts:1'],
    },
    {
      kind: 'method',
      name: 'Feature.unused',
      definition: 'src/backend/services/feature.ts:3',
      usage: 'unreferenced',
      references: [],
    },
    {
      kind: 'method',
      name: 'Feature.show',
      definition: 'src/backend/services/feature.ts:4',
      usage: 'story-only',
      references: ['src/feature.stories.tsx:1'],
    },
  ]);
});

it('avoids claiming lazy route defaults and methods reached through structural contracts', () => {
  const findings = scan({
    'src/backend/services/preview.ts': `export default function Page() {}
      export class Session { close() {} }`,
    'src/main.ts': `const lazy = () => import('./backend/services/preview');
      function shutdown(service: { close(): void }) { service.close(); }`,
    'src/page.stories.tsx':
      "import Page, { Session } from './backend/services/preview'; Page(); new Session().close();",
  });
  expect(findings).toEqual([]);
});
