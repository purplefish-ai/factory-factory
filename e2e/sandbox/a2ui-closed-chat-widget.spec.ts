import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { selectedChatTab, sendMessage } from './conversation';
import { launchWorkspace, openBoard, readSandbox, reply } from './sandbox';

test.skip(process.env.FF_A2UI_SPIKE !== '1', 'Enable the A2UI prototype to run this proof.');

test.use({ viewport: { width: 1280, height: 800 } });

const screenshotDirectory = resolve(import.meta.dirname, '../../.context/verify');

/** Opens the closed chat's archived transcript from the "Closed" menu. */
async function openClosedChat(page: Page, name: string) {
  await page.getByRole('button', { name: 'Closed', exact: true }).click();
  await page.getByRole('menuitem', { name: new RegExp(`^${name}\\b`) }).click();
  return page.getByRole('main');
}

// A user closes a chat in which the agent published a widget. Its archived transcript, opened from
// "Closed", shows the widget where it was published, and still does after a reload: the closed
// chat's widget sidecar is deleted with the chat, so only the archive keeps it.
for (const provider of ['Codex', 'Claude'] as const) {
  test(`${provider}: a closed chat keeps its agent widget in the archived transcript`, async ({
    page,
  }) => {
    await openBoard(page, readSandbox());
    const prefix = `widgetclosed${provider.toLowerCase()}`;
    const conversation = await launchWorkspace(
      page,
      `${prefix} chat test report`,
      new RegExp(`^${prefix}[- ]`, 'i'),
      { provider }
    );
    await sendMessage(page, 'Show the latest chat test results.');
    await expect(selectedChatTab(page, /^Idle\b/)).toBeVisible({ timeout: 120_000 });
    await expect(conversation.getByTestId('agent-widget-surface')).toHaveCount(1);

    // A second chat keeps the workspace open while the first one closes.
    await page.getByRole('button', { name: 'New session' }).click();
    const chats = page.getByRole('tablist', { name: 'Chats' }).getByRole('tab');
    await expect(chats).toHaveCount(2, { timeout: 60_000 });
    await page.getByRole('button', { name: 'Close Chat 1' }).click();
    await expect(chats).toHaveCount(1, { timeout: 60_000 });

    const expectArchivedWidget = async () => {
      const archive = await openClosedChat(page, 'Chat 1');
      const widget = archive.getByTestId('agent-widget-surface');
      await expect(widget).toHaveCount(1, { timeout: 60_000 });
      await expect(widget.getByText('Chat test run', { exact: true })).toBeVisible();
      await expect(
        widget.getByText('42 passed · 2 failed · 18 seconds', { exact: true })
      ).toBeVisible();
      // In transcript order: between the replies the agent sent before and after publishing it.
      const before = await reply(archive, 'I ran the chat suite.').boundingBox();
      const current = await widget.boundingBox();
      const after = await reply(archive, 'Two failures need attention.').boundingBox();
      expect(before?.y).toBeLessThan(current?.y ?? 0);
      expect(current?.y).toBeLessThan(after?.y ?? 0);
    };

    await expectArchivedWidget();
    await page.reload();
    await expectArchivedWidget();

    mkdirSync(screenshotDirectory, { recursive: true });
    await page.screenshot({
      path: resolve(screenshotDirectory, `a2ui-closed-chat-${provider.toLowerCase()}.png`),
      animations: 'disabled',
    });
  });
}
