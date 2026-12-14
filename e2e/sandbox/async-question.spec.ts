import { expect, test } from '@playwright/test';
import { sendMessage } from './conversation';
import { launchWorkspace, openBoard, readSandbox, reply } from './sandbox';

test.use({ hasTouch: true, isMobile: true });

test('a phone shows compact question choices and accepts a tap on the answer text', async ({
  page,
}) => {
  let answers = 0;
  page.on('websocket', (socket) => {
    socket.on('framesent', ({ payload }) => {
      if (payload.toString().includes('"type":"permission_response"')) {
        answers++;
      }
    });
  });
  await openBoard(page, readSandbox());
  const conversation = await launchWorkspace(page, 'Previewrobin review', /Previewrobin/i);
  await page.setViewportSize({ width: 390, height: 844 });
  await sendMessage(page, 'ff-scenario:async-question');

  const choice = page.getByRole('radio', { name: 'Approve wording', exact: true });
  const row = page.locator('label').filter({ has: choice });
  await expect(choice).toBeVisible({ timeout: 30_000 });
  await expect(reply(conversation, 'I am still working while you review.')).toBeVisible();
  const toggle = page.getByRole('button', { name: 'Toggle sidebar' });
  await toggle.tap();
  const drawer = page.getByRole('dialog', { name: 'Navigation' });
  await drawer.getByRole('link', { name: 'Board', exact: true }).tap();
  await expect(page).toHaveURL(/\/workspaces$/);
  await toggle.tap();
  await expect(drawer.getByText('Needs attention', { exact: true })).toBeVisible();
  const questionRow = drawer
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: /Previewrobin/i }) });
  const unread = questionRow.getByRole('img', { name: 'Unread request' });
  await expect(unread).toBeVisible();
  const activity = questionRow.getByRole('img', { name: 'Still working', exact: true });
  await expect(activity).toBeVisible();
  await expect(questionRow.locator('[data-status-tone="attention"]')).toBeVisible();
  await expect(questionRow.getByRole('button', { name: 'Mark done' })).toHaveCount(0);
  await questionRow.getByRole('link', { name: /Previewrobin/i }).tap();
  await expect(drawer).toHaveCount(0);
  await expect(page).toHaveURL(/\?session=[^&]+&request=.+/);
  const target = page.url();
  await expect(page.getByRole('form')).toBeFocused();
  await page.reload();
  await expect(page.getByRole('form')).toBeFocused();
  await expect(
    page.getByRole('status').filter({ hasText: 'Question open, still working' })
  ).toBeVisible();
  await toggle.tap();
  await expect(questionRow).toBeVisible();
  await expect(unread).toHaveCount(0);
  await expect(activity).toBeVisible();
  await drawer.getByRole('button', { name: 'Close sidebar' }).tap();
  await expect(drawer).toHaveCount(0);
  await expect(choice).toHaveCSS('width', '16px');
  await expect(choice).toHaveCSS('height', '16px');
  expect((await row.boundingBox())?.height).toBeGreaterThanOrEqual(36);
  await row.getByText('Approve wording', { exact: true }).tap();
  await expect(choice).toBeChecked();
  await page.getByRole('button', { name: 'Submit', exact: true }).tap();
  await expect(reply(conversation, 'The async answer reached Codex.')).toBeVisible({
    timeout: 30_000,
  });
  await expect(reply(conversation, 'The async answer reached Codex.')).toHaveCount(1);
  expect(answers).toBe(1);
  await expect(page).toHaveURL(target);
});
