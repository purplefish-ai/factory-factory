import { describe, expect, it, vi } from 'vitest';
import { userSettingsRouter } from './user-settings.trpc';

function createCaller(
  update: ReturnType<typeof vi.fn>,
  normalizeDirectory = vi.fn((v: string) => v)
) {
  return {
    normalizeDirectory,
    caller: userSettingsRouter.createCaller({
      appContext: {
        services: {
          configService: { getCorsConfig: () => ({ allowedOrigins: [] }) },
          userSettingsQueryService: { update },
          newProject: { normalizeDirectory },
        },
      },
    } as never),
  };
}

describe('userSettings.update newProjectDirectory', () => {
  it('stores the normalized directory', async () => {
    const update = vi.fn().mockResolvedValue({});
    const { caller, normalizeDirectory } = createCaller(
      update,
      vi.fn(() => '/home/ada/code')
    );

    await caller.update({ newProjectDirectory: ' ~/code ' });

    expect(normalizeDirectory).toHaveBeenCalledWith('~/code');
    expect(update).toHaveBeenCalledWith({ newProjectDirectory: '/home/ada/code' });
  });

  it('null restores the built-in default without validating anything', async () => {
    const update = vi.fn().mockResolvedValue({});
    const { caller, normalizeDirectory } = createCaller(update);

    await caller.update({ newProjectDirectory: null });

    expect(normalizeDirectory).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith({ newProjectDirectory: null });
  });

  it('leaves the directory alone when it is not part of the patch', async () => {
    const update = vi.fn().mockResolvedValue({});
    const { caller } = createCaller(update);

    await caller.update({ playSoundOnComplete: false });

    expect(update).toHaveBeenCalledWith({ playSoundOnComplete: false });
  });

  it('does not save a directory the flow rejects', async () => {
    const update = vi.fn();
    const { caller } = createCaller(
      update,
      vi.fn(() => {
        throw new Error('Enter an absolute path, such as ~/code.');
      })
    );

    await expect(caller.update({ newProjectDirectory: 'code' })).rejects.toThrow('absolute path');
    expect(update).not.toHaveBeenCalled();
  });
});
