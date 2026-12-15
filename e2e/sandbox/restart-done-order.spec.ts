import { expect, type Page, test } from '@playwright/test';
import { ensureBackendRunning, killBackend, restartBackend } from '../support/backend-process';
import { hasStoredDoneEntry, setLatestActivity, workspaceIdOf } from './restart-support';
import { launchWorkspace, openBoard, readSandbox } from './sandbox';

// Done lists workspaces by when they moved into it, newest first, and keeps that order across a
// server crash. While the server is down, the workspace that moved in first gets the later
// activity, so ordering by latest activity (the fallback when no entry was stored) would swap them.

test.afterEach(async () => {
  await ensureBackendRunning();
});

const NAMES = { wren: /donewren/i, kite: /donekite/i };

async function markDone(page: Page, name: RegExp) {
  const row = page
    .locator('[data-sidebar="content"]')
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name }) });
  // The collapsed Done group lists only the open workspace, so open it first to keep its row.
  await row.getByRole('link').click();
  await row.getByRole('button', { name: 'Mark done' }).click({ timeout: 60_000 });
  await expect(row.getByRole('img', { name: 'Done', exact: true })).toBeVisible({
    timeout: 30_000,
  });
}

/** The two workspaces in board order; both are in Done, so this is their order in the column. */
async function boardOrder(page: Page) {
  const texts = await page
    .getByRole('main')
    .getByRole('link')
    .evaluateAll((links) => links.map((link) => link.textContent ?? ''));
  const order = texts.flatMap((text) =>
    Object.entries(NAMES).flatMap(([key, name]) => (name.test(text) ? [key] : []))
  );
  return order.filter((key, index) => key !== order[index - 1]);
}

test('Done keeps its newest-first entry order across a server crash and restart', async ({
  page,
}) => {
  const sandbox = readSandbox();
  await openBoard(page, sandbox);
  await launchWorkspace(page, 'Donewren report', NAMES.wren);
  const wren = workspaceIdOf(page);
  await openBoard(page, sandbox);
  await launchWorkspace(page, 'Donekite report', NAMES.kite);
  const kite = workspaceIdOf(page);

  await markDone(page, NAMES.kite);
  await markDone(page, NAMES.wren);
  await openBoard(page, sandbox);
  await expect.poll(() => boardOrder(page), { timeout: 60_000 }).toEqual(['wren', 'kite']);

  await expect
    .poll(() => [wren, kite].every((id) => hasStoredDoneEntry(sandbox, id)), { timeout: 30_000 })
    .toBe(true);
  expect(await killBackend('SIGKILL')).toMatchObject({ lastExit: { signal: 'SIGKILL' } });
  setLatestActivity(sandbox, kite, new Date(Date.now() + 60 * 60_000));
  await restartBackend();

  await page.reload();
  await expect.poll(() => boardOrder(page), { timeout: 120_000 }).toEqual(['wren', 'kite']);
});
