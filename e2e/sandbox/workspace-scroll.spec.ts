import { expect, test } from '@playwright/test';
import { sendMessage } from './conversation';
import { launchWorkspace, openBoard, readSandbox, reply } from './sandbox';

test('returning through a workspace link preserves following and reading a long reply', async ({
  page,
}) => {
  await openBoard(page, readSandbox());
  await launchWorkspace(page, 'Scrollfinch notes', /Scrollfinch/i);
  await page.getByRole('link', { name: 'Board', exact: true }).click();
  const chat = await launchWorkspace(page, 'Scrollwren report', /Scrollwren/i);
  const link = page.locator('[data-sidebar="content"]').getByRole('link', { name: /Scrollwren/i });
  const other = page
    .locator('[data-sidebar="content"]')
    .getByRole('link', { name: /Scrollfinch/i });
  const jump = page.getByRole('button', { name: 'Scroll to bottom', exact: true });
  const message = 'Here is the detailed report. '.repeat(180).trim();
  await sendMessage(page, message);
  const answer = reply(chat, message);
  await expect(answer).toBeVisible({ timeout: 30_000 });
  await expect(link).toHaveAttribute('href', /&message=/, { timeout: 30_000 });
  const gap = () => chat.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop);
  await expect.poll(gap).toBeLessThanOrEqual(1);

  await chat.hover();
  await page.mouse.wheel(0, -350);
  await jump.click();
  await expect.poll(gap).toBeLessThanOrEqual(1);

  const revisit = async () => {
    await other.click();
    await expect(reply(chat, 'Scrollfinch notes')).toBeVisible({ timeout: 30_000 });
    await link.click();
    await expect(page).toHaveURL(/&message=/);
    await expect(answer).toBeVisible({ timeout: 30_000 });
  };
  await revisit();
  await expect.poll(gap).toBeLessThanOrEqual(1);
  await expect(jump).toBeHidden();

  await chat.hover();
  await page.mouse.wheel(0, -350);
  await expect(jump).toBeVisible();
  const offset = () => answer.evaluate((node) => node.getBoundingClientRect().top);
  const before = await offset();
  await revisit();
  await expect.poll(offset).toBe(before);
  await expect(jump).toBeVisible();
});
