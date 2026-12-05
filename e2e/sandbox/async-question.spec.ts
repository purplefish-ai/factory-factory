import { expect, test } from '@playwright/test';
import { sendMessage } from './conversation';
import { launchWorkspace, openBoard, readSandbox, reply } from './sandbox';

test.use({ hasTouch: true, isMobile: true });

test('a phone shows compact question choices and accepts a tap on the answer text', async ({
  page,
}) => {
  await openBoard(page, readSandbox());
  const conversation = await launchWorkspace(page, 'Previewrobin review', /Previewrobin/i);
  await page.setViewportSize({ width: 390, height: 844 });
  await sendMessage(page, 'ff-scenario:async-question');

  const choice = page.getByRole('radio', { name: 'Approve wording', exact: true });
  const row = page.locator('label').filter({ has: choice });
  await expect(choice).toBeVisible({ timeout: 30_000 });
  await expect(choice).toHaveCSS('width', '16px');
  await expect(choice).toHaveCSS('height', '16px');
  expect((await row.boundingBox())?.height).toBeGreaterThanOrEqual(36);
  await row.getByText('Approve wording', { exact: true }).tap();
  await expect(choice).toBeChecked();
  await page.getByRole('button', { name: 'Submit', exact: true }).tap();
  await expect(reply(conversation, 'The async answer reached Codex.')).toBeVisible({
    timeout: 30_000,
  });
});
