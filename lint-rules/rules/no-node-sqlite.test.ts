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
    'const sqlite = process.getBuiltinModule(`node:sqlite`);',
    "import sqlite = require('node:sqlite');",
  ],
  accepted: [
    "import Database from 'better-sqlite3';",
    "const message = 'node:sqlite';",
    "const log = console.log; log('node:sqlite');",
    { file: 'src/backend/lib/data-directory-lock.ts', source: builtin },
    { file: 'src/cli/migration-policy.ts', source: builtin },
  ],
});
