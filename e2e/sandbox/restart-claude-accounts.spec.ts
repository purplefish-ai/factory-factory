import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { createTRPCClient, httpLink } from '@trpc/client';
import superjson from 'superjson';
import type { AppRouter } from '../../src/backend/trpc';
import { ensureBackendRunning, killBackend, restartBackend } from '../support/backend-process';
import { sendMessage } from './conversation';
import { claudeCalls, launchWorkspace, openBoard, readSandbox, reply } from './sandbox';

async function expectUsage(page: Page, percent: number) {
  await page.getByRole('button', { name: /^Usage\b/ }).click();
  const usage = page.getByRole('dialog').filter({ hasText: 'Plan limits' });
  await expect(usage).toContainText(new RegExp(`5-hour window\\s*${percent}% used`));
  await page.keyboard.press('Escape');
}

test.afterEach(ensureBackendRunning);

test('Claude Auto chooses the profile with headroom and keeps it across restart', async ({
  page,
}) => {
  const sandbox = readSandbox();
  const client = createTRPCClient<AppRouter>({
    links: [httpLink({ url: `${sandbox.backendUrl}/api/trpc`, transformer: superjson })],
  });
  const createProfileDirectory = (name: string) => {
    const path = join(sandbox.baseDir, `ff-profile-${name}`);
    mkdirSync(path, { recursive: true });
    return realpathSync(path);
  };
  const lowProfile = createProfileDirectory('low');
  const highProfile = createProfileDirectory('high');
  // Four cold catalogs exercise the account-probe concurrency limit.
  const profilePaths = [
    lowProfile,
    highProfile,
    createProfileDirectory('high-2'),
    createProfileDirectory('high-3'),
  ];
  const registered: string[] = [];
  try {
    for (const [index, configDir] of profilePaths.entries()) {
      const { id } = await client.claudeAccounts.register.mutate({
        label: index === 0 ? 'Low Claude quota use' : `High Claude quota use ${index}`,
        configDir,
      });
      registered.push(id);
    }
    await openBoard(page, sandbox);
    const conversation = await launchWorkspace(
      page,
      'Profilesparrow chooses an account',
      /profilesparrow/i,
      { provider: 'Claude' }
    );
    await expectUsage(page, 3);

    const callsBeforeRestart = claudeCalls(sandbox);
    expect(
      callsBeforeRestart.some(
        (call) => call.configDir === highProfile && call.control === 'get_usage'
      )
    ).toBe(true);
    await killBackend('SIGKILL');
    // The other profile can no longer authenticate after this restart.
    writeFileSync(join(highProfile, 'signed-out'), '');
    await restartBackend();
    await expect(page.getByTestId('connection-banner-reconnecting')).toHaveCount(0, {
      timeout: 60_000,
    });
    await sendMessage(page, 'Profilesparrow resumes in the selected account');
    await expect(reply(conversation, 'Profilesparrow resumes in the selected account')).toBeVisible(
      {
        timeout: 60_000,
      }
    );
    await expectUsage(page, 3);
    const calls = claudeCalls(sandbox).slice(callsBeforeRestart.length);
    expect(
      calls.some(
        (call) =>
          call.configDir === highProfile && call.argv?.some((arg) => arg.startsWith('--resume'))
      )
    ).toBe(false);
    expect(
      calls.some(
        (call) =>
          call.configDir === lowProfile && call.argv?.some((arg) => arg.startsWith('--resume'))
      )
    ).toBe(true);
  } finally {
    await ensureBackendRunning();
    for (const id of registered) {
      await client.claudeAccounts.update.mutate({ id, enabled: false });
    }
  }
});
