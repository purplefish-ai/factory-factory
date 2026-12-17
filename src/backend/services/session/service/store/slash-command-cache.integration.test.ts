import { expect, it, vi } from 'vitest';
import { userSettingsService } from '@/backend/services/settings';
import { useIntegrationDatabase } from '@/backend/testing/use-integration-database';
import { slashCommandCacheService } from './slash-command-cache.service';

vi.mock('@/backend/db', () => ({
  get prisma() {
    return db.prisma;
  },
}));

const db = useIntegrationDatabase();

// The settings read leaves the cache out, so the cache keeps its own read.
it('stores and reads provider commands outside the settings read', async () => {
  await slashCommandCacheService.setCachedCommands('CLAUDE', [
    { name: '/review', description: 'Review' },
  ]);
  await slashCommandCacheService.setCachedCommands('CODEX', [
    { name: '/status', description: 'Status', argumentHint: ' [verbose] ' },
  ]);

  await expect(slashCommandCacheService.getCachedCommands('CLAUDE')).resolves.toEqual([
    { name: '/review', description: 'Review' },
  ]);
  await expect(slashCommandCacheService.getCachedCommands('CODEX')).resolves.toEqual([
    { name: '/status', description: 'Status', argumentHint: '[verbose]' },
  ]);
  expect(await userSettingsService.get()).not.toHaveProperty('cachedSlashCommands');
});
