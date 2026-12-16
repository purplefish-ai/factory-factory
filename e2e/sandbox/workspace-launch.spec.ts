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
  await sidebar.getByRole('button', { name: 'Choose launch mode' }).click();
  await page.getByRole('menuitem', { name: /Create automation/ }).click();
  await expectFullLabel(sidebar.getByRole('button', { name: /^Create/ }));
  await expect(sidebar.getByRole('button', { name: 'Choose launch mode' })).toBeInViewport({
    ratio: 1,
  });
});
