import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
} from '@/backend/testing/integration-db';
import { runtimeOwnerAccessor } from './runtime-owner.accessor';

it('sees new WAL commits after a second process closes the database', async () => {
  const db = await createIntegrationDatabase();
  try {
    await db.prisma.project.create({
      data: {
        id: 'p',
        name: 'P',
        slug: 'p',
        repoPath: db.tempDir,
        worktreeBasePath: db.tempDir,
        workspaces: {
          create: {
            id: 'w',
            name: 'W',
            agentSessions: {
              create: {
                id: 's',
                workflow: 'followup',
                provider: 'CLAUDE',
              },
            },
          },
        },
      },
    });
    await db.prisma.promptAuthority.create({ data: { sessionId: 's', generation: 'before' } });
    const read = () => runtimeOwnerAccessor.readPromptGate(db.databasePath, 's')[0]?.generation;
    expect(read()).toBe('before');
    // Another process may checkpoint and unlink the WAL if the gate dropped the writer's locks.
    execFileSync(process.execPath, [
      '-e',
      `
      const db = require('better-sqlite3')(process.argv[1]);
      db.prepare('SELECT generation FROM PromptAuthority').get();
      db.close();
    `,
      db.databasePath,
    ]);
    await db.prisma.promptAuthority.update({
      where: { sessionId: 's' },
      data: { generation: 'after' },
    });
    expect(read()).toBe('after');
  } finally {
    await destroyIntegrationDatabase(db);
  }
});
