#!/usr/bin/env node

/**
 * Source checkout postinstall: generates the Prisma client.
 *
 * The published package runs no install scripts (prepare-runtime-metadata.mjs
 * removes them from the packed manifest), and terminals repair node-pty's
 * spawn-helper mode at runtime (src/backend/lib/node-pty.ts).
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(__dirname, '..');
const require = createRequire(import.meta.url);

// Source archives and worktrees need generated TypeScript; published installs
// consume the compiled client shipped in dist/prisma/generated instead.
const schemaPath = join(projectRoot, 'prisma', 'schema.prisma');
const isSourceCheckout = existsSync(join(projectRoot, 'src', 'cli', 'index.ts'));
if (isSourceCheckout && existsSync(schemaPath)) {
  try {
    console.log('Generating Prisma client...');
    // Nested npx can wait on the installation lock held by the outer npm exec.
    const prismaCliPath = require.resolve('prisma/build/index.js');
    execFileSync(process.execPath, [prismaCliPath, 'generate', '--schema', schemaPath], {
      stdio: 'inherit',
      cwd: projectRoot,
    });
  } catch (error) {
    console.error('Failed to generate Prisma client:', error.message);
    console.error('Run "pnpm db:generate" in the source checkout before developing or building.');
    // Keep dependency installation usable; development and builds require generation.
  }
}
