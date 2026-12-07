import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  clearIntegrationDatabase,
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';
import type { PrismaClient } from '@prisma-gen/client';
import { claudeAccountAccessor } from './claude-account.accessor';

const state = vi.hoisted(() => ({ prisma: undefined as PrismaClient | undefined }));
vi.mock('@/backend/db', () => ({
  get prisma() {
    if (!state.prisma) {
      throw new Error('Missing integration database');
    }
    return state.prisma;
  },
}));

let db: IntegrationDatabase;
const identityKey = 'a'.repeat(64);
beforeAll(async () => {
  db = await createIntegrationDatabase();
  state.prisma = db.prisma;
}, 30_000);
beforeEach(async () => clearIntegrationDatabase(db.prisma));
afterAll(async () => destroyIntegrationDatabase(db));

it('reconnects a restored profile without changing its session binding or enabled state', async () => {
  await db.prisma.claudeAccount.create({
    data: { id: 'restored', label: 'Imported profile', identityKey, enabled: false },
  });
  await expect(
    claudeAccountAccessor.register({ label: 'Work', configDir: '/profiles/work', identityKey })
  ).resolves.toMatchObject({
    id: 'restored',
    label: 'Work',
    configDir: '/profiles/work',
    enabled: false,
  });
  expect(await db.prisma.claudeAccount.count()).toBe(1);
});

it('rejects duplicate directories and verified identities', async () => {
  await claudeAccountAccessor.register({
    label: 'Work',
    configDir: '/profiles/work',
    identityKey,
  });
  await expect(
    claudeAccountAccessor.register({
      label: 'Copy',
      configDir: '/profiles/copy',
      identityKey,
    })
  ).rejects.toMatchObject({ code: 'CONFLICT' });
  await expect(
    claudeAccountAccessor.register({
      label: 'Other',
      configDir: '/profiles/work',
      identityKey: 'b'.repeat(64),
    })
  ).rejects.toMatchObject({ code: 'CONFLICT' });
  expect(await db.prisma.claudeAccount.count()).toBe(1);
});
