import { describeRuleFixtures } from '../testing/rule-fixtures';

const builtin = "import { DatabaseSync } from 'node:sqlite';";

describeRuleFixtures('no-node-sqlite', {
  rejected: [
    { file: 'src/backend/services/session/resources/runtime-owner.accessor.ts', source: builtin },
    { file: 'src/cli/other.ts', source: builtin },
    "export { DatabaseSync } from 'node:sqlite';",
    {
      file: 'src/client/features/example/index.ts',
      source: "export * from 'node:sqlite';",
      alsoReports: ['no-barrel-export-star'],
    },
    "const sqlite = import('node:sqlite');",
    "const sqlite = require('node:sqlite');",
    "const sqlite = createRequire(import.meta.url)('node:sqlite');",
    "const sqlite = module.createRequire(import.meta.url)('node:sqlite');",
    "const load = module.createRequire(import.meta.url); load('node:sqlite');",
    "const load = createRequire(import.meta.url); load('node:sqlite');",
    "import { createRequire as make } from 'node:module'; const load = make(import.meta.url); load('node:sqlite');",
    "import { createRequire as make } from 'module'; make(import.meta.url)('node:sqlite');",
    "const { createRequire: make } = require('node:module'); make(import.meta.url)('node:sqlite');",
    "const { getBuiltinModule: load } = process; load('node:sqlite');",
    "import * as Module from 'node:module'; const { createRequire: make } = Module; make(import.meta.url)('node:sqlite');",
    "import nodeProcess from 'node:process'; nodeProcess.getBuiltinModule('node:sqlite');",
    "const mod = process.getBuiltinModule('module'); mod.createRequire(import.meta.url)('node:sqlite');",
    "globalThis.process.getBuiltinModule('node:sqlite');",
    "module.require('node:sqlite');",
    "import { createRequire } from 'node:module'; const make = createRequire; const load = make(import.meta.url); const read = load; read('node:sqlite');",
    'const sqlite = process.getBuiltinModule(`node:sqlite`);',
    "import sqlite = require('node:sqlite');",
  ],
  accepted: [
    "import Database from 'better-sqlite3';",
    "const message = 'node:sqlite';",
    "const log = console.log; log('node:sqlite');",
    "const { createRequire: make } = other; make(import.meta.url)('node:sqlite');",
    "const { getBuiltinModule: load } = require('./other'); load('node:sqlite');",
    "import * as other from './other'; other.createRequire(import.meta.url)('node:sqlite');",
    "const process = other; process.getBuiltinModule('node:sqlite');",
    "import { createRequire as make } from './unrelated'; make(import.meta.url)('node:sqlite');",
    "import { createRequire as make } from 'node:module'; function f(make) { make(import.meta.url)('node:sqlite'); }",
    "const one = two; const two = one; one('node:sqlite');",
    { file: 'src/backend/lib/data-directory-lock.ts', source: builtin },
    { file: 'src/cli/migration-policy.ts', source: builtin },
  ],
});
