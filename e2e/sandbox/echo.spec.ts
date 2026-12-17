import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { sendMessage } from './conversation';
import { launchWorkspace, openBoard, readSandbox, reply } from './sandbox';
import { openWorkspaceId, worktreeOf } from './worktrees';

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

test('a standalone answer needs attention until marked done and a follow-up reopens it', async ({
  page,
}) => {
  await openBoard(page, readSandbox());
  await launchWorkspace(page, 'Auditwren findings', /auditwren/i);
  const row = page
    .locator('[data-sidebar="content"]')
    .getByRole('listitem')
    .filter({
      has: page.getByRole('link', { name: /auditwren/i }),
    });
  const link = row.getByRole('link');
  const check = row.getByRole('button', { name: 'Mark done' });
  await expect(link).toHaveAttribute('href', /&message=/, { timeout: 30_000 });
  const original = await link.evaluate((a: HTMLAnchorElement) => a.pathname + a.search);
  await expect(row.getByRole('img', { name: 'Needs attention', exact: true })).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/&message=/);
  await check.click();
  await expect(row.getByRole('img', { name: 'Done', exact: true })).toBeVisible();
  await expect(check).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(link).toHaveAttribute('href', original);
  await check.click();
  await expect(row.getByRole('img', { name: 'Done', exact: true })).toBeVisible();
  await sendMessage(page, 'What else did you find?');
  await expect(link).toHaveAttribute('href', /&message=/, { timeout: 30_000 });
  await expect(link).not.toHaveAttribute('href', original);
  await expect(check).toBeVisible();
});

test('new changes can be marked done and restored', async ({ page }) => {
  await openBoard(page, readSandbox());
  await launchWorkspace(page, 'Inboxlark report', /inboxlark/i);
  const row = page
    .locator('[data-sidebar="content"]')
    .getByRole('listitem')
    .filter({
      has: page.getByRole('link', { name: /inboxlark/i }),
    });
  const readme = join(worktreeOf(readSandbox(), openWorkspaceId(page)).path, 'README.md');
  async function requestChangeReview() {
    appendFileSync(readme, '\nNew change\n');
    // The idle transition refreshes Git stats without waiting for a poll.
    await sendMessage(page, 'Review the change');
    await expect(row).toContainText('Review uncommitted changes', { timeout: 30_000 });
  }
  const check = row.getByRole('button', { name: 'Mark done' });
  await expect(row.getByRole('link')).toHaveAttribute('href', /&message=/, { timeout: 30_000 });
  await requestChangeReview();
  await expect(check).toBeVisible({ timeout: 30_000 });
  await row.getByRole('link').click();
  await expect(row.getByRole('img', { name: 'Unread request' })).toHaveCount(0);
  await check.click();
  await expect(row.getByRole('img', { name: 'Done', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(check).toBeVisible();
  await check.click();
  await expect(row.getByRole('img', { name: 'Done', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await page.reload();
  await expect(row.getByRole('img', { name: 'Done', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await requestChangeReview();
  await expect(check).toBeVisible({ timeout: 30_000 });
});
