/**
 * `pnpm db:studio`: opens Prisma Studio on the database the app would use
 * (`DATABASE_PATH`, then `BASE_DIR/data.db`, then `~/factory-factory/data.db`).
 * A development command only; the published package does not ship the Prisma CLI.
 * Extra arguments such as `--port 5556` are passed to `prisma studio`.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { loadEnvFile } from '../src/backend/lib/env';
import { resolveDatabasePath } from '../src/cli/database-path';

loadEnvFile();

const databasePath = resolveDatabasePath();
const studioPath = process.platform === 'win32' ? databasePath.replaceAll('\\', '/') : databasePath;
// Prisma's filesystem resolver drops Windows network and device path roots.
if (process.platform === 'win32' && studioPath.startsWith('//')) {
  throw new Error(
    'Prisma Studio does not support Windows UNC or device database paths. Use a local drive path.'
  );
}

process.stdout.write(`Opening Prisma Studio for ${databasePath}...\n`);
const result = spawnSync(
  process.execPath,
  [
    createRequire(import.meta.url).resolve('prisma/build/index.js'),
    'studio',
    // Studio accepts only file:// SQLite URLs. It drops `file:` and resolves the
    // rest as a path, so `//C:/data.db` stays on drive C.
    '--url',
    `file://${studioPath}`,
    ...process.argv.slice(2),
  ],
  { stdio: 'inherit' }
);
if (result.error) {
  process.stderr.write(`Prisma Studio failed to start: ${result.error.message}\n`);
}
process.exitCode = result.status ?? 1;
