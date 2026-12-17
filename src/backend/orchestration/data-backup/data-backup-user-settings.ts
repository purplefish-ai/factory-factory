import type { z } from 'zod';
import { exportedUserSettingsSchema } from '@/shared/schemas/export-data.schema';
import type { Prisma } from '@prisma-gen/client';

type ExportedUserSettings = z.infer<typeof exportedUserSettingsSchema>;

// Copy only portable preferences. The wire schema also reads obsolete permissions
// from old backups. Secrets, caches and local row identities never cross this boundary.
const portableKeys = exportedUserSettingsSchema.omit({ ratchetPermissions: true }).keyof().options;
type PortableKey = (typeof portableKeys)[number];

export function portableUserSettings<T extends Record<PortableKey, unknown>>(settings: T) {
  // Leave defaults and voice normalization to the existing whole-backup parse.
  return Object.fromEntries(portableKeys.map((key) => [key, settings[key]])) as Pick<
    T,
    PortableKey
  >;
}

/**
 * Imports the single settings row unless the local one already exists.
 * `acceptNewProjectDirectory` returns the directory to keep, or null to drop one
 * this machine would not accept in Settings (a relative path, a path from another
 * computer outside `FF_PROJECT_ROOT`, the clone folder); the setting then falls
 * back to the built-in folder instead of failing later at project creation.
 */
export async function importUserSettings(
  settings: ExportedUserSettings | null,
  tx: Pick<Prisma.TransactionClient, 'userSettings'>,
  acceptNewProjectDirectory: (directory: string) => string | null
): Promise<{ imported: boolean; skipped: boolean }> {
  if (!settings) {
    return { imported: false, skipped: false };
  }

  const existing = await tx.userSettings.findFirst({ where: { userId: 'default' } });
  if (existing) {
    return { imported: false, skipped: true };
  }

  await tx.userSettings.create({
    data: {
      userId: 'default',
      ...portableUserSettings(settings),
      newProjectDirectory:
        settings.newProjectDirectory === null
          ? null
          : acceptNewProjectDirectory(settings.newProjectDirectory),
    },
  });

  return { imported: true, skipped: false };
}
