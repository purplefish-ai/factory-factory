import { expect, test } from '@playwright/test';
import { sendMessage } from './conversation';
import { launchWorkspace, openBoard, readSandbox, reply } from './sandbox';

// One user path through the real application in the sandbox: open it, find the seeded project,
// create a workspace with the scripted Codex provider (scenario `echo`), send a message and see
// the reply. Every timeout below is sized for a machine at load 100 or more.

test('a user creates a workspace and gets the scripted agent reply', async ({ page }) => {
  await openBoard(page, readSandbox());
  // The board shows a placeholder card at once and, for a moment, beside the real one, which
  // appears while the server is still setting the workspace up (adding the Git worktree, starting
  // the provider). The launch prompt is the session's first message.
  const conversation = await launchWorkspace(
    page,
    'Sandbox smoke launch prompt',
    /sandbox-smoke-launch-prompt/
  );

  const message = 'Second message from the sandbox smoke test';
  await sendMessage(page, message);
  await expect(reply(conversation, message)).toBeVisible({ timeout: 120_000 });
  // The user's message and the agent's echo of it: a reply that never came would leave one.
  await expect(conversation.getByText(message, { exact: true })).toHaveCount(2);
});

test('a completed answer stays available until marked done and can be restored', async ({
  page,
}) => {
  await openBoard(page, readSandbox());
  await launchWorkspace(page, 'Inboxlark report', /inboxlark/i);
  const row = page
    .locator('[data-sidebar="content"]')
    .getByRole('listitem')
    .filter({
      has: page.getByRole('link', { name: /inboxlark/i }),
    });
  const check = row.getByRole('button', { name: 'Mark done' });
  await expect(check).toBeVisible({ timeout: 30_000 });
  await row.getByRole('link').click();
  await expect(row.getByRole('img', { name: 'Unread request' })).toHaveCount(0);
  await check.click();
  await expect(row.getByRole('img', { name: 'Done', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(check).toBeVisible();
  await check.click();
  await expect(row.getByRole('img', { name: 'Done', exact: true })).toBeVisible();
  await page.reload();
  await expect(row.getByRole('img', { name: 'Done', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await sendMessage(page, 'A second report');
  await expect(check).toBeVisible({ timeout: 30_000 });
});
