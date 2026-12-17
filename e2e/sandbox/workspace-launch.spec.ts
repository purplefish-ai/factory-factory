import { expect, type Locator, test } from '@playwright/test';
import { openBoard, readSandbox } from './sandbox';

async function expectFullLabel(button: Locator) {
  await expect(button).toBeVisible();
  const fits = await button.evaluate((element) => {
    const label = document.createRange();
    label.selectNodeContents(element);
    const text = label.getBoundingClientRect();
    const bounds = element.getBoundingClientRect();
    return text.width > 0 && text.left >= bounds.left && text.right <= bounds.right;
  });
  expect(fits).toBe(true);
}

test('the narrowest desktop sidebar keeps both launch modes readable', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.addInitScript(() => localStorage.setItem('sidebar_width', '240'));
  await openBoard(page, readSandbox());
  const sidebar = page.locator('[data-sidebar="content"]');
  await sidebar.getByRole('button', { name: 'New workspace' }).click();
  await expectFullLabel(sidebar.getByRole('button', { name: 'Launch', exact: true }));
  const modeButton = sidebar.getByRole('button', { name: 'Choose launch mode' });
  await modeButton.click();
  await page.getByRole('menuitem', { name: /Create automation/ }).click();
  await expectFullLabel(sidebar.getByRole('button', { name: /^Create/ }));
  // On a long board, focus can leave the button a fraction of a pixel above
  // the scrollport. Reset only vertical scroll so horizontal clipping still fails.
  await sidebar.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(modeButton).toBeInViewport({ ratio: 1 });
});
