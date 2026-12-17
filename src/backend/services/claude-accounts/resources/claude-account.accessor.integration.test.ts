import { beforeEach, expect, it, vi } from 'vitest';
import { clearIntegrationDatabase } from '@/backend/testing/integration-db';
import { useIntegrationDatabase } from '@/backend/testing/use-integration-database';
import { claudeAccountAccessor } from './claude-account.accessor';

vi.mock('@/backend/db', () => ({
  get prisma() {
    return db.prisma;
  },
}));

const db = useIntegrationDatabase();
const identityKey = 'a'.repeat(64);
beforeEach(async () => clearIntegrationDatabase(db.prisma));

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
