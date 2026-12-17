import { describe, expect, it, vi } from 'vitest';
import {
  type exportDataSchema,
  exportedUserSettingsSchema,
} from '@/shared/schemas/export-data.schema';
import { importUserSettings, portableUserSettings } from './data-backup-user-settings';
import { mockUserSettings } from './data-backup.settings.test-support';

type ExportedSettings = NonNullable<
  ReturnType<typeof exportDataSchema.parse>['data']['userSettings']
>;

function settingsWith(newProjectDirectory: string | null): ExportedSettings {
  // The schema fills every default, so only the fields under test are written.
  const minimal = {
    preferredIde: 'cursor',
    customIdeCommand: null,
    newProjectDirectory,
    playSoundOnComplete: true,
    notificationSoundPath: null,
    ratchetEnabled: false,
    defaultSessionProvider: 'CLAUDE',
  };
  return minimal as unknown as ExportedSettings;
}

function createTx(existing: unknown = null) {
  return {
    userSettings: {
      findFirst: vi.fn().mockResolvedValue(existing),
      create: vi.fn().mockResolvedValue({}),
    },
  };
}

describe('importUserSettings new project directory', () => {
  it('keeps a directory this machine accepts', async () => {
    const tx = createTx();
    const accept = vi.fn((directory: string) => directory);

    await importUserSettings(settingsWith('/work/projects'), tx as never, accept);

    expect(accept).toHaveBeenCalledWith('/work/projects');
    expect(tx.userSettings.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ newProjectDirectory: '/work/projects' }),
    });
  });

  it('drops a directory this machine would reject, so creation falls back to the default', async () => {
    const tx = createTx();

    await importUserSettings(settingsWith('/Users/other/code'), tx as never, () => null);

    expect(tx.userSettings.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ newProjectDirectory: null }),
    });
  });

  it('stores null for a backup without the setting and never validates it', async () => {
    const tx = createTx();
    const accept = vi.fn();

    await importUserSettings(settingsWith(null), tx as never, accept);

    expect(accept).not.toHaveBeenCalled();
    expect(tx.userSettings.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ newProjectDirectory: null }),
    });
  });

  it('leaves an existing local settings row alone', async () => {
    const tx = createTx({ id: 'existing' });
    const accept = vi.fn();

    await expect(importUserSettings(settingsWith('/x'), tx as never, accept)).resolves.toEqual({
      imported: false,
      skipped: true,
    });
    expect(tx.userSettings.create).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
  });
});

it('keeps obsolete permissions readable but never copies them or installation data', async () => {
  const settings = {
    ...mockUserSettings,
    ratchetPermissions: 'YOLO',
    deepgramApiKeyEncrypted: 'local-secret',
  };
  const legacy = exportedUserSettingsSchema.parse(settings);
  expect(legacy.ratchetPermissions).toBe('YOLO');
  const { ratchetPermissions: _legacy, ...preferences } = legacy;
  expect(portableUserSettings(settings)).toEqual(preferences);

  const tx = createTx();
  await importUserSettings(legacy, tx as never, (directory) => directory);
  expect(tx.userSettings.create).toHaveBeenCalledExactlyOnceWith({
    data: { userId: 'default', ...preferences },
  });
});
