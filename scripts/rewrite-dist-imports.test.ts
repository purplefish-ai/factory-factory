import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { loadPathAliases, rewriteDistImports } from './rewrite-dist-imports.mjs';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

const TSCONFIG = {
  compilerOptions: {
    outDir: './dist',
    rootDir: '.',
    paths: { '@/*': ['./src/*'], '@prisma-gen/*': ['./prisma/generated/*'] },
  },
};

// Emitted files every test can import; tests add the module under test.
const EMITTED = [
  'dist/src/lib/util.js',
  'dist/src/lib/util.d.ts',
  'dist/src/lib/data.json',
  'dist/src/services/session/index.js',
  'dist/src/services/session/index.d.ts',
  'dist/src/services/both.js',
  'dist/src/services/both/index.js',
  'dist/src/cli/run.service.js',
  'dist/src/cli/boot.mjs',
  'dist/prisma/generated/client.js',
  'dist/prisma/generated/enums.js',
];

function project(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'rewrite-dist-imports-'));
  directories.push(root);
  writeFileSync(join(root, 'tsconfig.json'), JSON.stringify(TSCONFIG));
  for (const file of EMITTED) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), '');
  }
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return {
    root,
    rewrite: () => rewriteDistImports(loadPathAliases(join(root, 'tsconfig.json'))),
    read: (file: string) => readFileSync(join(root, file), 'utf8'),
  };
}

it('turns path aliases into relative specifiers with the emitted extension', () => {
  const { rewrite, read } = project({
    'dist/src/cli/index.js': [
      "import { a } from '@/lib/util';",
      'import { b } from "@/services/session";',
      "import { c } from '@/lib/util.js';",
      "import data from '@/lib/data.json' with { type: 'json' };",
      "import { d } from '@/cli/run.service';",
      "import { e } from '@prisma-gen/client';",
      '',
    ].join('\n'),
  });

  expect(rewrite()).toEqual({ files: 11, changedFiles: 1, specifiers: 6 });
  expect(read('dist/src/cli/index.js')).toBe(
    [
      "import { a } from '../lib/util.js';",
      'import { b } from "../services/session/index.js";',
      "import { c } from '../lib/util.js';",
      "import data from '../lib/data.json' with { type: 'json' };",
      "import { d } from './run.service.js';",
      "import { e } from '../../prisma/generated/client.js';",
      '',
    ].join('\n')
  );
});

it('completes relative specifiers, preferring a file over a directory index', () => {
  const { rewrite, read } = project({
    'dist/src/services/entry.js': [
      "import './both';",
      "export * from './session';",
      "export { x } from '../lib/util';",
      "import y from '../lib/util.js';",
      "import z from '../cli/boot.mjs';",
      '',
    ].join('\n'),
    'dist/prisma/generated/models.js': 'import * as $Enums from "./enums"\n',
  });

  rewrite();

  expect(read('dist/src/services/entry.js')).toBe(
    [
      "import './both.js';",
      "export * from './session/index.js';",
      "export { x } from '../lib/util.js';",
      "import y from '../lib/util.js';",
      "import z from '../cli/boot.mjs';",
      '',
    ].join('\n')
  );
  expect(read('dist/prisma/generated/models.js')).toBe('import * as $Enums from "./enums.js"\n');
});

it('rewrites dynamic imports, require calls and declaration-only forms', () => {
  const { rewrite, read } = project({
    'dist/src/cli/lazy.mjs': [
      "const m = await import('@/lib/util');",
      "const n = await import(/* hint */ './run.service');",
      "const o = require('../lib/data');",
      '',
    ].join('\n'),
    'dist/src/cli/types.d.ts': [
      "import type { A } from '@/lib/util';",
      'export declare const x: import("@/services/session").Session;',
      "export type { B } from './run.service';",
      "declare module '../lib/util' {}",
      '',
    ].join('\n'),
  });

  rewrite();

  expect(read('dist/src/cli/lazy.mjs')).toBe(
    [
      "const m = await import('../lib/util.js');",
      "const n = await import(/* hint */ './run.service.js');",
      "const o = require('../lib/data.json');",
      '',
    ].join('\n')
  );
  expect(read('dist/src/cli/types.d.ts')).toBe(
    [
      "import type { A } from '../lib/util.js';",
      'export declare const x: import("../services/session/index.js").Session;',
      "export type { B } from './run.service.js';",
      "declare module '../lib/util.js' {}",
      '',
    ].join('\n')
  );
});

it('leaves bare packages, strings, comments and template literals alone', () => {
  const text = [
    "import fs from 'node:fs';",
    "import { z } from 'zod';",
    "import { runtime } from '@prisma/client/runtime/client';",
    'const prompt = "import x from \'@/lib/util\'";',
    "// import y from './run.service';",
    'const lazy = import(`./run.service`);',
    "const resolved = require.resolve('./run.service');",
    "const url = new URL('./run.service', import.meta.url);",
    '',
  ].join('\n');
  const { rewrite, read } = project({ 'dist/src/cli/plain.js': text });

  expect(rewrite().changedFiles).toBe(0);
  expect(read('dist/src/cli/plain.js')).toBe(text);
});

it('fails when a specifier names no emitted file', () => {
  const { rewrite } = project({
    'dist/src/cli/broken.js': "import '@/lib/missing';\nimport './gone';\nimport './gone.js';\n",
  });

  expect(rewrite).toThrow(
    /name no emitted file:\n.*broken\.js: @\/lib\/missing\n.*broken\.js: \.\/gone\n.*broken\.js: \.\/gone\.js$/
  );
});

it('leaves an unresolved require() alone, since its base may be another package', () => {
  const text = [
    "const require = createRequire(join(root, 'package.json'));",
    "const { version } = require('./package.json');",
    "const other = require('./elsewhere');",
    '',
  ].join('\n');
  const { rewrite, read } = project({ 'dist/src/cli/recovery.mjs': text });

  expect(rewrite().changedFiles).toBe(0);
  expect(read('dist/src/cli/recovery.mjs')).toBe(text);
});

it('resolves escaped specifiers and keeps unchanged ones as written', () => {
  const { rewrite, read } = project({
    'dist/src/cli/escaped.js': "import '\\u0040/lib/util';\nimport '.\\x2frun.service.js';\n",
  });

  rewrite();

  expect(read('dist/src/cli/escaped.js')).toBe(
    "import '../lib/util.js';\nimport '.\\x2frun.service.js';\n"
  );
});

it('rewrites when run as a script with a tsconfig path', () => {
  const { root, read } = project({ 'dist/src/cli/main.js': "import '@/lib/util';\n" });
  const script = resolve(import.meta.dirname, 'rewrite-dist-imports.mjs');

  const output = execFileSync(process.execPath, [script, join(root, 'tsconfig.json')], {
    encoding: 'utf8',
  });

  expect(output).toBe('rewrite-dist-imports: rewrote 1 specifiers in 1/11 files\n');
  expect(read('dist/src/cli/main.js')).toBe("import '../lib/util.js';\n");
});
