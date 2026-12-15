import { expect, test } from '@playwright/test';
import { selectedChatTab } from './conversation';
import { escapeRegExp, launchWorkspace, openBoard, readSandbox } from './sandbox';

/** The workspace's page, with or without the chat a waiting workspace opens at. */
function workspacePage(url: string) {
  const { origin, pathname } = new URL(url);
  return new RegExp(`^${escapeRegExp(origin + pathname)}(?:\\?|$)`);
}

test('switch back and forth between workspaces with Mod+P', async ({ page }) => {
  await openBoard(page, readSandbox());
  await launchWorkspace(page, 'Quickwren first', /Quickwren/i);
  const idle = selectedChatTab(page, /^(Idle|Stopped)\b/);
  await expect(idle).toBeVisible({ timeout: 30_000 });
  const first = workspacePage(page.url());
  await page.getByRole('link', { name: 'Board', exact: true }).click();
  await launchWorkspace(page, 'Quickmoth second', /Quickmoth/i);
  await expect(idle).toBeVisible({ timeout: 30_000 });
  const second = workspacePage(page.url());
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const switcher = page.getByRole('dialog', { name: 'Switch workspace' });
  const options = switcher.getByRole('option');

  // The shortcut works while typing, and the previous workspace is preselected.
  await composer.focus();
  await page.keyboard.press('ControlOrMeta+p');
  await expect(switcher).toBeVisible();
  await expect(switcher.getByRole('combobox')).toBeFocused();
  await expect(options.first()).toContainText(/Quickwren/i);
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await expect(switcher).not.toContainText(/Quickmoth/i);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(first);
  await expect(switcher).toBeHidden();
  await expect(composer).toBeFocused();

  // Typing narrows the list; Enter opens the match.
  await page.keyboard.press('ControlOrMeta+p');
  await page.keyboard.type('moth');
  await expect(options).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(second);
  // Entering a workspace focuses its composer; wait for that before moving focus elsewhere.
  await expect(composer).toBeFocused();

  // In a focused terminal Ctrl+P stays with the shell. On macOS ⌘P opens the switcher, since xterm
  // leaves ⌘ chords to the browser, which would otherwise print.
  const terminal = page.locator('.xterm textarea').first();
  const mac = await page.evaluate(() => /mac/i.test(navigator.platform));
  if (mac) {
    await terminal.focus();
    await page.keyboard.press('Meta+p');
    await expect(switcher).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(switcher).toBeHidden();
  }
  await terminal.focus();
  await page.keyboard.press('Control+p');
  // Let a render that would open the dialog happen before asserting that none did.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  );
  await expect(switcher).toBeHidden();
  await expect(terminal).toBeFocused();

  // A second press closes it without navigating. Outside macOS Mod is Ctrl, which the terminal
  // keeps, so start from the composer.
  await composer.focus();
  await page.keyboard.press('ControlOrMeta+p');
  await expect(switcher).toBeVisible();
  await page.keyboard.press('ControlOrMeta+p');
  await expect(switcher).toBeHidden();
  await expect(page).toHaveURL(second);
});
