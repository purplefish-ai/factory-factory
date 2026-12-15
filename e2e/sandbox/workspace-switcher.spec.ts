import { expect, test } from '@playwright/test';
import { selectedChatTab } from './conversation';
import { launchWorkspace, openBoard, readSandbox } from './sandbox';

test('switch back and forth between workspaces with Mod+P', async ({ page }) => {
  await openBoard(page, readSandbox());
  await launchWorkspace(page, 'Quickwren first', /Quickwren/i);
  const idle = selectedChatTab(page, /^(Idle|Stopped)\b/);
  await expect(idle).toBeVisible({ timeout: 30_000 });
  // Completed answers link to the owning chat and reply, even when the initial
  // launch opened a bare workspace URL. The switcher should follow the sidebar.
  const firstLink = page.getByRole('link', { name: /Quickwren/i });
  await expect(firstLink).toHaveAttribute('href', /\?session=.+&message=.+/);
  const first = await firstLink.evaluate((link: HTMLAnchorElement) => link.href);
  await page.getByRole('link', { name: 'Board', exact: true }).click();
  await launchWorkspace(page, 'Quickmoth second', /Quickmoth/i);
  await expect(idle).toBeVisible({ timeout: 30_000 });
  const secondLink = page.getByRole('link', { name: /Quickmoth/i });
  await expect(secondLink).toHaveAttribute('href', /\?session=.+&message=.+/);
  const second = await secondLink.evaluate((link: HTMLAnchorElement) => link.href);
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

  // A second press closes it without navigating.
  await page.keyboard.press('ControlOrMeta+p');
  await expect(switcher).toBeVisible();
  await page.keyboard.press('ControlOrMeta+p');
  await expect(switcher).toBeHidden();
  await expect(page).toHaveURL(second);
});
